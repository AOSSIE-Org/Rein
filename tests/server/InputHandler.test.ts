import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InputHandler } from "@/server/InputHandler.ts"
import { DEFAULT_CONFIG, MAX_COORD } from "@/server/constants.ts"
import type { InputConfig, PlatformInjector } from "@/server/types.ts"

const { mockedPlatform } = vi.hoisted(() => ({
	mockedPlatform: { value: "other" },
}))

// Default to an unsupported platform so InputHandler uses its stub injector and
// never touches real input devices. A test can set mockedPlatform.value to reach
// a real driver branch.
vi.mock("node:os", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:os")>()
	return {
		...real,
		default: { ...real, platform: () => mockedPlatform.value },
	}
})

function setup(
	options: {
		invertScroll?: boolean
		failKeyRelease?: string
		failClickDown?: boolean
		failWheel?: boolean
	} = {},
) {
	const invertScroll = options.invertScroll ?? false
	const handler = new InputHandler({ invertScroll }, 0)
	const config: InputConfig = { ...DEFAULT_CONFIG, invertScroll }
	const calls: string[] = []
	const wheelCalls: string[] = []
	const osWheel: number[] = []
	const touchPayloads: Array<
		Array<{ id: number; x: number; y: number; state: string }>
	> = []
	let clickDownFailed = false

	const injector: PlatformInjector = {
		updateConfig: (c: Partial<InputConfig>) => {
			Object.assign(config, c)
		},
		injectMouseMove: () => {},
		injectMouseAbsolute: () => calls.push("absolute"),
		injectMouseButton: (button, isDown) => {
			calls.push(`mouse:${button}:${isDown}`)
			if (options.failClickDown && isDown && !clickDownFailed) {
				clickDownFailed = true
				throw new Error("mouse press failed")
			}
		},
		injectMouseWheel: (dx: number, dy: number) => {
			calls.push("wheel")
			wheelCalls.push(`wheel:${dx},${dy}`)
			osWheel.push(config.invertScroll ? -dy : dy)
			if (options.failWheel) {
				throw new Error("wheel failed")
			}
		},
		injectKey: (key: string, pos = "") => {
			calls.push(`key:${key}:${pos}`)
			wheelCalls.push(`${key}:${pos}`)
			if (key === options.failKeyRelease && pos === "RELEASE") {
				throw new Error("key release failed")
			}
		},
		injectCombo: () => {},
		injectText: () => {},
		injectTouch: (contacts) => {
			touchPayloads.push(contacts)
		},
		injectGamepadButton: (button, isDown) =>
			calls.push(`gamepad:${button}:${isDown}`),
		injectGamepadAxis: () => {},
		destroy: () => calls.push("destroy"),
	}
	Object.defineProperty(handler, "injector", { value: injector })

	const zoom = (delta: number) => handler.handleMessage({ type: "zoom", delta })
	const total = () => osWheel.reduce((a, b) => a + b, 0)
	return { handler, calls, wheelCalls, osWheel, touchPayloads, zoom, total }
}

describe("InputHandler held input cleanup", () => {
	let errorSpy: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "log").mockImplementation(() => {})
		errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("releases held keys, mouse buttons, and gamepad buttons before destroying", async () => {
		const { handler, calls } = setup()

		await handler.handleMessage({ type: "key", key: " ", pos: "HOLD" })
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await handler.handleMessage({
			type: "absoluteClick",
			button: "right",
			press: true,
			x: 0.5,
			y: 0.5,
		})
		await handler.handleMessage({ type: "gamepad", button: "a", press: true })

		handler.destroy()

		expect(calls).toEqual([
			"key:space:HOLD",
			"mouse:left:true",
			"absolute",
			"mouse:right:true",
			"gamepad:a:true",
			"key:space:RELEASE",
			"mouse:left:false",
			"mouse:right:false",
			"gamepad:a:false",
			"destroy",
		])
	})

	it("does not release inputs again after their release messages", async () => {
		const { handler, calls } = setup()

		await handler.handleMessage({ type: "key", key: "space", pos: "HOLD" })
		await handler.handleMessage({ type: "key", key: "space", pos: "RELEASE" })
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await handler.handleMessage({ type: "click", button: "left", press: false })
		await handler.handleMessage({
			type: "absoluteClick",
			button: "right",
			press: true,
			x: 0.5,
			y: 0.5,
		})
		await handler.handleMessage({
			type: "absoluteClick",
			button: "right",
			press: false,
			x: 0.5,
			y: 0.5,
		})
		await handler.handleMessage({ type: "gamepad", button: "a", press: true })
		await handler.handleMessage({ type: "gamepad", button: "a", press: false })

		handler.destroy()

		expect(calls.filter((call) => call === "key:space:RELEASE")).toHaveLength(1)
		expect(calls.filter((call) => call === "mouse:left:false")).toHaveLength(1)
		expect(calls.filter((call) => call === "mouse:right:false")).toHaveLength(1)
		expect(calls.filter((call) => call === "gamepad:a:false")).toHaveLength(1)
		expect(calls.at(-1)).toBe("destroy")
	})

	it("continues releasing remaining inputs if a release throws", async () => {
		const { handler, calls } = setup({ failKeyRelease: "first" })

		await handler.handleMessage({ type: "key", key: "first", pos: "HOLD" })
		await handler.handleMessage({ type: "key", key: "second", pos: "HOLD" })
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await handler.handleMessage({ type: "gamepad", button: "a", press: true })

		expect(() => handler.destroy()).not.toThrow()
		expect(calls.slice(-5)).toEqual([
			"key:first:RELEASE",
			"key:second:RELEASE",
			"mouse:left:false",
			"gamepad:a:false",
			"destroy",
		])
	})

	it("does not retry a click-down that was released during error recovery", async () => {
		const { handler, calls } = setup({ failClickDown: true })

		await handler.handleMessage({ type: "click", button: "left", press: true })
		handler.destroy()

		expect(calls).toEqual(["mouse:left:true", "mouse:left:false", "destroy"])
	})

	it("releases control key after zoom even if injectMouseWheel throws", async () => {
		const { handler, calls } = setup({ failWheel: true })

		await expect(
			handler.handleMessage({ type: "zoom", delta: 10 }),
		).resolves.toBeUndefined()

		expect(calls).toEqual(["key:control:HOLD", "wheel", "key:control:RELEASE"])
	})

	it("handles control release failure gracefully when zoom wheel throws", async () => {
		const { handler, calls } = setup({
			failWheel: true,
			failKeyRelease: "control",
		})

		await expect(
			handler.handleMessage({ type: "zoom", delta: 10 }),
		).resolves.toBeUndefined()

		expect(calls).toEqual(["key:control:HOLD", "wheel", "key:control:RELEASE"])
		expect(errorSpy).toHaveBeenCalledWith(
			"[InputHandler] Failed to release control key after zoom:",
			expect.objectContaining({ message: "key release failed" }),
		)
		expect(errorSpy).toHaveBeenCalledWith(
			"[InputHandler] Error handling zoom event:",
			"wheel failed",
		)
	})

	it("filters non-finite or invalid touch contacts and clamps finite coordinates", async () => {
		const { handler, touchPayloads } = setup()

		await handler.handleMessage({
			type: "touch",
			contacts: [
				{ id: 0, x: Number.NaN, y: 0.5, state: "down" },
				{ id: 1, x: 0.5, y: Number.POSITIVE_INFINITY, state: "move" },
				{ id: -1, x: 0.5, y: 0.5, state: "down" },
				{ id: 1.5, x: 0.5, y: 0.5, state: "down" },
				{ id: 2, x: -50, y: 999_999, state: "move" },
			],
		})

		expect(touchPayloads).toHaveLength(1)
		expect(touchPayloads[0]).toEqual([
			{ id: 2, x: 0, y: MAX_COORD, state: "move" },
		])
	})
})

describe("InputHandler pinch zoom", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("wraps each wheel step in a Ctrl hold and release", async () => {
		const { wheelCalls, zoom } = setup({ invertScroll: false })

		await zoom(8)

		expect(wheelCalls).toEqual([
			"control:HOLD",
			"wheel:0,-4",
			"control:RELEASE",
		])
	})

	it("zooms in the same direction whether or not scrolling is inverted", async () => {
		const normal = setup({ invertScroll: false })
		const inverted = setup({ invertScroll: true })

		await normal.zoom(8)
		await inverted.zoom(8)
		await normal.zoom(-8)
		await inverted.zoom(-8)

		expect(normal.osWheel).toEqual([-4, 4])
		expect(inverted.osWheel).toEqual(normal.osWheel)
	})

	it("follows invertScroll changes made at runtime", async () => {
		const { handler, osWheel, zoom } = setup({ invertScroll: false })

		handler.updateConfig({ invertScroll: true })
		await zoom(8)

		expect(osWheel).toEqual([-4])
	})

	it("accumulates small deltas so a slow pinch still zooms", async () => {
		const { osWheel, zoom, total } = setup({ invertScroll: false })

		// 30 touchmove events of 0.8 px each, 16 ms apart: 30 * 0.8 * 0.5 = 12 steps.
		for (let i = 0; i < 30; i++) {
			vi.advanceTimersByTime(16)
			await zoom(0.8)
		}

		expect(total()).toBe(-12)
		expect(osWheel.every((step) => step === -1)).toBe(true)
	})

	it("caps a single event at the maximum zoom step", async () => {
		const { osWheel, zoom } = setup({ invertScroll: false })

		await zoom(1000)

		expect(osWheel).toEqual([-5])
	})

	it("drops the leftover fraction when the pinch changes direction", async () => {
		const { total, zoom } = setup({ invertScroll: false })

		await zoom(1.6) // 0.8 step, below one wheel tick
		await zoom(-1.6) // reverses: must not cancel out against the old remainder

		expect(total()).toBe(0)
		await zoom(-0.8) // -0.8 - 0.4 = -1.2 in the new direction
		expect(total()).toBe(1)
	})

	it("drops the leftover fraction after a pause", async () => {
		const { total, zoom } = setup({ invertScroll: false })

		await zoom(1.6) // 0.8 step pending
		vi.advanceTimersByTime(1000)
		await zoom(0.8) // a new pinch: 0.4, not 1.2

		expect(total()).toBe(0)
	})

	it("ignores zero and non-finite deltas", async () => {
		const { wheelCalls, zoom } = setup({ invertScroll: false })

		await zoom(0)
		await zoom(Number.NaN)
		await zoom(Number.POSITIVE_INFINITY)

		expect(wheelCalls).toEqual([])
	})
})

describe("InputHandler driver start-up failure", () => {
	afterEach(() => {
		mockedPlatform.value = "other"
		vi.restoreAllMocks()
	})

	it("reports a driver that fails to load as an Input Driver Error", () => {
		// Under Vitest, require("./drivers/windows") cannot load the .ts driver, so
		// the driver fails to load before any of its code runs and no real device
		// is made. The "Cannot find module" check below fails if that ever changes.
		mockedPlatform.value = "win32"
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "log").mockImplementation(() => {})
		const onError = vi.fn()

		const handler = new InputHandler({}, 0, onError)
		// Release whatever the constructor made, in case a real driver ever loads.
		handler.destroy()

		expect(onError).toHaveBeenCalledTimes(1)
		expect(onError).toHaveBeenCalledWith(
			"Input Driver Error",
			expect.stringContaining("Input injector initialization failed"),
		)
		expect(onError).toHaveBeenCalledWith(
			"Input Driver Error",
			expect.stringContaining("Cannot find module"),
		)
	})
})
