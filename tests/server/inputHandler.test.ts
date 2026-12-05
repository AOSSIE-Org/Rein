import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InputHandler } from "@/server/InputHandler.ts"
import { MAX_COORD, MAX_TEXT_LENGTH } from "@/server/constants.ts"
import type { InputMessage, PlatformInjector } from "@/server/types.ts"

vi.mock("node:os", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:os")>()
	return { ...real, default: { ...real, platform: () => "other" } }
})

describe("InputHandler unit tests", () => {
	let handler: InputHandler
	let calls: string[]
	let mockInjector: PlatformInjector

	beforeEach(() => {
		calls = []
		mockInjector = {
			updateConfig: vi.fn(),
			injectMouseMove: vi.fn((x: number, y: number) => {
				calls.push(`move:${x},${y}`)
			}),
			injectMouseAbsolute: vi.fn((x: number, y: number) => {
				calls.push(`abs:${x},${y}`)
			}),
			injectMouseButton: vi.fn((button: string, press: boolean) => {
				calls.push(`button:${button},${press}`)
			}),
			injectMouseWheel: vi.fn((dx: number, dy: number) => {
				calls.push(`wheel:${dx},${dy}`)
			}),
			injectKey: vi.fn((key: string, pos?: string) => {
				calls.push(`key:${key},${pos ?? ""}`)
			}),
			injectCombo: vi.fn((keys: string[]) => {
				calls.push(`combo:${keys.join("+")}`)
			}),
			injectText: vi.fn((text: string) => {
				calls.push(`text:${text}`)
			}),
			injectTouch: vi.fn(),
			injectGamepadButton: vi.fn(),
			injectGamepadAxis: vi.fn(),
			destroy: vi.fn(() => {
				calls.push("destroy")
			}),
		}

		handler = new InputHandler({}, 8)
		;(handler as unknown as { injector: PlatformInjector }).injector =
			mockInjector
	})

	afterEach(() => {
		handler.destroy()
		vi.useRealTimers()
	})

	describe("Message sanitization", () => {
		it("truncates text inputs exceeding MAX_TEXT_LENGTH", async () => {
			const longText = "a".repeat(MAX_TEXT_LENGTH + 100)
			await handler.handleMessage({ type: "text", text: longText })

			expect(mockInjector.injectText).toHaveBeenCalledWith(
				"a".repeat(MAX_TEXT_LENGTH),
			)
		})

		it("clamps coordinates exceeding MAX_COORD bounds", async () => {
			const msg: InputMessage = {
				type: "move",
				dx: MAX_COORD + 5000,
				dy: -(MAX_COORD + 5000),
			}
			await handler.handleMessage(msg)

			expect(msg.dx).toBe(MAX_COORD)
			expect(msg.dy).toBe(-MAX_COORD)
		})

		it("clamps absolute coordinates between 0 and 1", async () => {
			const msg: InputMessage = {
				type: "absoluteClick",
				x: 1.5,
				y: -0.5,
				button: "left",
				press: true,
			}
			await handler.handleMessage(msg)

			expect(msg.x).toBe(1)
			expect(msg.y).toBe(0)
		})
	})

	describe("Mouse Button & Click handling", () => {
		it("dispatches absoluteClick scaled to configured screen dimensions", async () => {
			await handler.handleMessage({
				type: "absoluteClick",
				x: 1,
				y: 0,
				button: "left",
				press: true,
			})

			expect(mockInjector.injectMouseAbsolute).toHaveBeenCalledWith(1920, 0)
			expect(mockInjector.injectMouseButton).toHaveBeenCalledWith("left", true)
		})
		it("dispatches valid mouse clicks for left, right, and middle buttons", async () => {
			await handler.handleMessage({
				type: "click",
				button: "left",
				press: true,
			})
			await handler.handleMessage({
				type: "click",
				button: "right",
				press: false,
			})
			await handler.handleMessage({
				type: "click",
				button: "middle",
				press: true,
			})

			expect(calls).toContain("button:left,true")
			expect(calls).toContain("button:right,false")
			expect(calls).toContain("button:middle,true")
		})

		it("drops invalid mouse button types", async () => {
			await handler.handleMessage({
				type: "click",
				// @ts-expect-error testing invalid button type
				button: "invalid",
				press: true,
			})
			expect(mockInjector.injectMouseButton).not.toHaveBeenCalled()
		})

		it("attempts cleanup button release if press throws an error", async () => {
			const errorInjector = {
				...mockInjector,
				injectMouseButton: vi
					.fn()
					.mockImplementationOnce(() => {
						throw new Error("Injection failed")
					})
					.mockImplementationOnce(() => {
						calls.push("cleanup:released")
					}),
			}
			;(handler as unknown as { injector: PlatformInjector }).injector =
				errorInjector

			await handler.handleMessage({
				type: "click",
				button: "left",
				press: true,
			})
			expect(errorInjector.injectMouseButton).toHaveBeenCalledTimes(2)
			expect(errorInjector.injectMouseButton).toHaveBeenLastCalledWith(
				"left",
				false,
			)
		})
	})

	describe("Keyboard & Combo handling", () => {
		it("dispatches key press and release events", async () => {
			await handler.handleMessage({ type: "key", key: "Enter", pos: "HOLD" })
			await handler.handleMessage({
				type: "key",
				key: "Enter",
				pos: "RELEASE",
			})

			expect(calls).toContain("key:Enter,HOLD")
			expect(calls).toContain("key:Enter,RELEASE")
		})

		it("dispatches combo keys when within MAX_COMBO_KEYS limit", async () => {
			await handler.handleMessage({
				type: "combo",
				keys: ["Control", "Shift", "Escape"],
			})

			expect(mockInjector.injectCombo).toHaveBeenCalledWith([
				"Control",
				"Shift",
				"Escape",
			])
		})

		it("drops combos with more than MAX_COMBO_KEYS", async () => {
			await handler.handleMessage({
				type: "combo",
				keys: Array(11).fill("a"), // 11 keys > MAX_COMBO_KEYS (10)
			})

			expect(mockInjector.injectCombo).not.toHaveBeenCalled()
		})
	})

	describe("8ms Event Throttling", () => {
		it("throttles rapid consecutive move events within the throttle window", async () => {
			vi.useFakeTimers()
			handler.setThrottleMs(8)

			// First move fires immediately
			await handler.handleMessage({ type: "move", dx: 10, dy: 10 })
			expect(mockInjector.injectMouseMove).toHaveBeenCalledTimes(1)

			// Immediate second move is throttled
			await handler.handleMessage({ type: "move", dx: 20, dy: 20 })
			expect(mockInjector.injectMouseMove).toHaveBeenCalledTimes(1)

			// Advance timers by 8ms to flush pending move
			vi.advanceTimersByTime(8)
			expect(mockInjector.injectMouseMove).toHaveBeenCalledTimes(2)
		})

		it("throttles rapid scroll events within the throttle window", async () => {
			vi.useFakeTimers()
			handler.setThrottleMs(8)

			await handler.handleMessage({ type: "scroll", dx: 0, dy: -5 })
			expect(mockInjector.injectMouseWheel).toHaveBeenCalledTimes(1)

			await handler.handleMessage({ type: "scroll", dx: 0, dy: -10 })
			expect(mockInjector.injectMouseWheel).toHaveBeenCalledTimes(1)

			vi.advanceTimersByTime(8)
			expect(mockInjector.injectMouseWheel).toHaveBeenCalledTimes(2)
		})
	})
})
