import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InputHandler } from "../src/server/InputHandler.ts"
import type {
	InputConfig,
	InputMessage,
	PlatformInjector,
} from "../src/server/types.ts"

// Force the stub injector so these tests never touch real input devices.
vi.mock("node:os", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:os")>()
	return { ...real, default: { ...real, platform: () => "other" } }
})

const THROTTLE_MS = 8

function setup(config: Partial<InputConfig> = { acceleration: false }) {
	const handler = new InputHandler(config, THROTTLE_MS)
	const moves: [number, number][] = []
	const wheels: [number, number][] = []
	const injector: PlatformInjector = {
		updateConfig: () => {},
		injectMouseMove: (dx, dy) => {
			moves.push([dx, dy])
		},
		injectMouseAbsolute: () => {},
		injectMouseButton: () => {},
		injectMouseWheel: (dx, dy) => {
			wheels.push([dx, dy])
		},
		injectKey: () => {},
		injectCombo: () => {},
		injectText: () => {},
		injectTouch: () => {},
		injectGamepadButton: () => {},
		injectGamepadAxis: () => {},
		destroy: () => {},
	}
	;(handler as unknown as { injector: PlatformInjector }).injector = injector

	// Sends each message at the given time (ms since the start of the test).
	const sendAt = async (at: number, msg: InputMessage) => {
		await vi.advanceTimersByTimeAsync(at - Date.now())
		await handler.handleMessage(msg)
	}
	const sum = (list: [number, number][]) =>
		list.reduce(([x, y], [dx, dy]) => [x + dx, y + dy], [0, 0])
	return { handler, moves, wheels, sendAt, sum }
}

describe("InputHandler move and scroll throttle", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1000)
		vi.spyOn(console, "log").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("keeps the full distance of rapid relative moves", async () => {
		const { moves, sendAt, sum } = setup()

		await sendAt(1000, { type: "move", dx: 2, dy: 0 })
		await sendAt(1002, { type: "move", dx: 2, dy: 0 })
		await sendAt(1004, { type: "move", dx: 2, dy: 0 })
		await vi.runAllTimersAsync()

		expect(sum(moves)).toEqual([6, 0])
	})

	it("keeps the full distance of rapid scrolls", async () => {
		const { wheels, sendAt, sum } = setup()

		await sendAt(1000, { type: "scroll", dx: 0, dy: 3 })
		await sendAt(1002, { type: "scroll", dx: 0, dy: 3 })
		await sendAt(1004, { type: "scroll", dx: 1, dy: 3 })
		await vi.runAllTimersAsync()

		expect(sum(wheels)).toEqual([1, 9])
	})

	it("nets out opposite-direction deltas in one window", async () => {
		const { moves, wheels, sendAt, sum } = setup()

		await sendAt(1000, { type: "move", dx: 4, dy: 4 })
		await sendAt(1002, { type: "move", dx: -3, dy: 2 })
		await sendAt(1004, { type: "move", dx: -3, dy: -2 })
		await sendAt(1006, { type: "move", dx: 1, dy: 0 })
		await vi.runAllTimersAsync()
		expect(moves).toEqual([
			[4, 4],
			[-5, 0],
		])

		await sendAt(1100, { type: "scroll", dx: 0, dy: 5 })
		await sendAt(1102, { type: "scroll", dx: 0, dy: 2 })
		await sendAt(1104, { type: "scroll", dx: 0, dy: -2 })
		await vi.runAllTimersAsync()
		// The held-back deltas cancel, so nothing is injected after the first.
		expect(wheels).toEqual([[0, 5]])
		expect(sum(moves)).toEqual([-1, 4])
	})

	it("accumulates moves and scrolls separately", async () => {
		const { moves, wheels, sendAt } = setup()

		await sendAt(1000, { type: "move", dx: 1, dy: 0 })
		await sendAt(1000, { type: "scroll", dx: 0, dy: 1 })
		await sendAt(1001, { type: "move", dx: 1, dy: 0 })
		await sendAt(1002, { type: "scroll", dx: 0, dy: 1 })
		await sendAt(1003, { type: "move", dx: 1, dy: 0 })
		await sendAt(1004, { type: "scroll", dx: 0, dy: 1 })
		await vi.runAllTimersAsync()

		expect(moves).toEqual([
			[1, 0],
			[2, 0],
		])
		expect(wheels).toEqual([
			[0, 1],
			[0, 2],
		])
	})

	it("flushes once when the window ends, without throttling the flush again", async () => {
		const { handler, moves, sendAt } = setup()

		await sendAt(1000, { type: "move", dx: 1, dy: 0 })
		await sendAt(1007, { type: "move", dx: 1, dy: 0 })
		// Past the window, but before the scheduled flush has had a chance to run.
		vi.setSystemTime(1009)
		await handler.handleMessage({ type: "move", dx: 1, dy: 0 })
		expect(moves).toEqual([[1, 0]])
		// setSystemTime moves Date.now only; the flush timer is still 1 ms away.
		await vi.advanceTimersByTimeAsync(1)

		expect(moves).toEqual([
			[1, 0],
			[2, 0],
		])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("applies acceleration per message, so batching does not change the result", async () => {
		const config = { acceleration: true, sensitivity: 1.5 }
		const batched = setup(config)
		const spaced = setup(config)

		for (const [i, dx] of [3, 2, 4].entries()) {
			await batched.sendAt(1000 + i * 2, { type: "move", dx, dy: 1 })
		}
		await vi.runAllTimersAsync()
		const start = Date.now()
		for (const [i, dx] of [3, 2, 4].entries()) {
			await spaced.sendAt(start + i * 20, { type: "move", dx, dy: 1 })
		}
		await vi.runAllTimersAsync()

		expect(batched.moves).toHaveLength(2)
		expect(spaced.moves).toHaveLength(3)
		const [bx, by] = batched.sum(batched.moves)
		const [sx, sy] = spaced.sum(spaced.moves)
		expect(bx).toBeCloseTo(sx, 9)
		expect(by).toBeCloseTo(sy, 9)
	})

	it("clears pending deltas and timers on destroy", async () => {
		const { handler, moves, wheels, sendAt } = setup()

		await sendAt(1000, { type: "move", dx: 1, dy: 0 })
		await sendAt(1000, { type: "scroll", dx: 0, dy: 1 })
		await sendAt(1002, { type: "move", dx: 1, dy: 0 })
		await sendAt(1002, { type: "scroll", dx: 0, dy: 1 })
		handler.destroy()
		await vi.advanceTimersByTimeAsync(100)

		expect(moves).toEqual([[1, 0]])
		expect(wheels).toEqual([[0, 1]])
		expect(vi.getTimerCount()).toBe(0)
		const state = handler as unknown as {
			pendingMove: unknown
			pendingScroll: unknown
		}
		expect(state.pendingMove).toBeNull()
		expect(state.pendingScroll).toBeNull()
	})
})
