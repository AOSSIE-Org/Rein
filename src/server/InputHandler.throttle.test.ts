import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InputHandler } from "./InputHandler.ts"
import { DEFAULT_CONFIG } from "./constants.ts"
import type { InputConfig, PlatformInjector } from "./types.ts"

// Force the stub injector so these tests never touch real input devices.
vi.mock("node:os", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:os")>()
	return { ...real, default: { ...real, platform: () => "other" } }
})

function setup(configOverrides: Partial<InputConfig> = {}, throttleMs = 8) {
	const config: InputConfig = {
		...DEFAULT_CONFIG,
		acceleration: false,
		sensitivity: 1.0,
		...configOverrides,
	}
	const handler = new InputHandler(config, throttleMs)
	const moves: Array<[number, number]> = []
	const scrolls: Array<[number, number]> = []
	const osScrolls: Array<[number, number]> = []

	const injector: PlatformInjector = {
		updateConfig: (c: Partial<InputConfig>) => {
			Object.assign(config, c)
		},
		injectMouseMove: (dx: number, dy: number) => {
			moves.push([dx, dy])
		},
		injectMouseAbsolute: () => {},
		injectMouseButton: () => {},
		injectMouseWheel: (dx: number, dy: number) => {
			scrolls.push([dx, dy])
			const invert = config.invertScroll ? -1 : 1
			osScrolls.push([dx * invert || 0, dy * invert || 0])
		},
		injectKey: () => {},
		injectCombo: () => {},
		injectText: () => {},
		injectTouch: () => {},
		injectGamepadButton: () => {},
		injectGamepadAxis: () => {},
		destroy: () => {},
	}
	Object.defineProperty(handler, "injector", { value: injector })

	return { handler, moves, scrolls, osScrolls }
}

describe("InputHandler throttle delta accumulation", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1000)
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "log").mockImplementation(() => {})
		vi.spyOn(console, "error").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("accumulates multiple cursor movements within one 8 ms window", async () => {
		const { handler, moves } = setup()

		// First event dispatches immediately at t=1000
		await handler.handleMessage({ type: "move", dx: 2, dy: 1 })
		expect(moves).toEqual([[2, 1]])

		// Subsequent events within 8 ms accumulate into one pending batch
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 3, dy: -1 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 1, dy: 4 })
		expect(moves).toEqual([[2, 1]])

		// Remaining window is 4 ms (t=1004 -> t=1008)
		vi.advanceTimersByTime(4)
		expect(moves).toEqual([
			[2, 1],
			[4, 3],
		])

		const totalDx = moves.reduce((sum, [dx]) => sum + dx, 0)
		const totalDy = moves.reduce((sum, [, dy]) => sum + dy, 0)
		expect(totalDx).toBe(6)
		expect(totalDy).toBe(4)

		handler.destroy()
	})

	it("accumulates multiple scroll events within one 8 ms window", async () => {
		const { handler, scrolls } = setup()

		await handler.handleMessage({ type: "scroll", dx: 0, dy: 2 })
		expect(scrolls).toEqual([[0, 2]])

		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "scroll", dx: 1, dy: 3 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "scroll", dx: -1, dy: 5 })
		expect(scrolls).toEqual([[0, 2]])

		vi.advanceTimersByTime(4)
		expect(scrolls).toEqual([
			[0, 2],
			[0, 8],
		])

		handler.destroy()
	})

	it("accumulates positive and negative movements algebraically", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		vi.advanceTimersByTime(1)
		await handler.handleMessage({ type: "move", dx: 5, dy: -6 })
		vi.advanceTimersByTime(1)
		await handler.handleMessage({ type: "move", dx: -2, dy: 2 })
		vi.advanceTimersByTime(6)

		expect(moves).toEqual([
			[1, 0],
			[3, -4],
		])

		handler.destroy()
	})

	it("cancels opposite-direction cursor movements to zero", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 1 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 5, dy: -3 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: -5, dy: 3 })

		vi.advanceTimersByTime(4)
		expect(moves).toEqual([[1, 1]])

		handler.destroy()
	})

	it("cancels opposite-direction scroll events to zero", async () => {
		const { handler, scrolls } = setup()

		await handler.handleMessage({ type: "scroll", dx: 0, dy: 2 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "scroll", dx: 4, dy: -6 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "scroll", dx: -4, dy: 6 })

		vi.advanceTimersByTime(4)
		expect(scrolls).toEqual([[0, 2]])

		handler.destroy()
	})

	it("dispatches events arriving immediately after a throttle window without extra delay", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 2, dy: 0 })
		vi.advanceTimersByTime(8)
		await handler.handleMessage({ type: "move", dx: 3, dy: 0 })

		expect(moves).toEqual([
			[2, 0],
			[3, 0],
		])

		handler.destroy()
	})

	it("schedules only the remaining throttle window and does not duplicate dispatches", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		// Suppressed at t=1006 -> remaining window is 2 ms (flushes at t=1008)
		vi.advanceTimersByTime(6)
		await handler.handleMessage({ type: "move", dx: 4, dy: 0 })

		vi.advanceTimersByTime(1)
		expect(moves).toEqual([[1, 0]])

		vi.advanceTimersByTime(1)
		expect(moves).toEqual([
			[1, 0],
			[4, 0],
		])

		// Advancing further must not emit duplicate dispatches
		vi.advanceTimersByTime(50)
		expect(moves).toHaveLength(2)

		handler.destroy()
	})

	it("does not dispatch pending events after destroy() and clears pending state", async () => {
		const { handler, moves, scrolls } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		await handler.handleMessage({ type: "scroll", dx: 0, dy: 1 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 5, dy: 5 })
		await handler.handleMessage({ type: "scroll", dx: 0, dy: 5 })

		handler.destroy()
		vi.advanceTimersByTime(100)

		expect(moves).toEqual([[1, 0]])
		expect(scrolls).toEqual([[0, 1]])

		const internal = handler as unknown as {
			pendingMove: unknown
			pendingScroll: unknown
			moveTimer: unknown
			scrollTimer: unknown
		}
		expect(internal.pendingMove).toBeNull()
		expect(internal.pendingScroll).toBeNull()
		expect(internal.moveTimer).toBeNull()
		expect(internal.scrollTimer).toBeNull()

		// Subsequent messages after destroy() are also ignored
		await handler.handleMessage({ type: "move", dx: 10, dy: 10 })
		expect(moves).toEqual([[1, 0]])
	})

	it("preserves immediate dispatch when throttleMs is 0", async () => {
		const { handler, moves, scrolls } = setup({}, 0)

		await handler.handleMessage({ type: "move", dx: 2, dy: 0 })
		await handler.handleMessage({ type: "move", dx: 3, dy: 0 })
		await handler.handleMessage({ type: "scroll", dx: 0, dy: 4 })
		await handler.handleMessage({ type: "scroll", dx: 0, dy: -1 })

		expect(moves).toEqual([
			[2, 0],
			[3, 0],
		])
		expect(scrolls).toEqual([
			[0, 4],
			[0, -1],
		])

		handler.destroy()
	})

	it("preserves sensitivity and acceleration semantics on flushed moves", async () => {
		const { handler, moves } = setup({
			sensitivity: 2.0,
			acceleration: true,
		})

		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 2, dy: 0 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 3, dy: 0 })
		vi.advanceTimersByTime(4)

		expect(moves).toHaveLength(2)
		// First move: dx=1, sdx=2, acc = 2^1.2 * 0.8
		expect(moves[0][0]).toBeCloseTo(2 ** 1.2 * 0.8, 6)
		// Flushed move: accumulated dx=5, sdx=10, acc = 10^1.2 * 0.8
		expect(moves[1][0]).toBeCloseTo(10 ** 1.2 * 0.8, 6)

		handler.destroy()
	})

	it("preserves scroll inversion on throttled and flushed scroll events", async () => {
		const { handler, scrolls, osScrolls } = setup({ invertScroll: true })

		await handler.handleMessage({ type: "scroll", dx: 0, dy: 2 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "scroll", dx: 0, dy: 3 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "scroll", dx: 0, dy: 4 })
		vi.advanceTimersByTime(4)

		expect(scrolls).toEqual([
			[0, 2],
			[0, 7],
		])
		expect(osScrolls).toEqual([
			[0, -2],
			[0, -7],
		])

		handler.destroy()
	})

	it("treats missing dx and dy deltas as zero during accumulation", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 1 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move" })
		await handler.handleMessage({ type: "move", dx: 3 })
		await handler.handleMessage({ type: "move", dy: 4 })
		vi.advanceTimersByTime(6)

		expect(moves).toEqual([
			[1, 1],
			[3, 4],
		])

		handler.destroy()
	})

	it("preserves net accumulated deltas without intermediate coordinate-cap saturation", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 1500, dy: 0 })
		await handler.handleMessage({ type: "move", dx: 1000, dy: 0 })
		await handler.handleMessage({ type: "move", dx: -1000, dy: 0 })
		vi.advanceTimersByTime(6)

		expect(moves).toEqual([
			[1, 0],
			[1500, 0],
		])

		handler.destroy()
	})

	it("merges pending delta and cancels timer if a new event arrives after window expiry before timer fires", async () => {
		const { handler, moves } = setup()

		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		vi.advanceTimersByTime(2)
		await handler.handleMessage({ type: "move", dx: 3, dy: 2 })

		// Simulate system clock advancing past 8 ms before the timer callback executes
		vi.setSystemTime(1010)
		await handler.handleMessage({ type: "move", dx: 4, dy: -1 })

		expect(moves).toEqual([
			[1, 0],
			[7, 1],
		])

		// Stale timer must have been cancelled with no duplicate dispatch
		vi.advanceTimersByTime(50)
		expect(moves).toHaveLength(2)

		handler.destroy()
	})
})
