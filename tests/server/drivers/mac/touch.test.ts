import { beforeEach, describe, expect, it, vi } from "vitest"

const { postMouseEvent } = vi.hoisted(() => ({
	postMouseEvent: vi.fn(),
}))

vi.mock("@imxade/inject/mac", () => ({
	postMouseEvent,
	postScrollEvent: vi.fn(),
	postKeyEvent: vi.fn(),
}))

import { MacTouch } from "../../../../src/server/drivers/mac/touch.ts"
import {
	kCGEventLeftMouseDown,
	kCGEventLeftMouseUp,
} from "../../../../src/server/drivers/mac/constants.ts"

describe("MacTouch", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers()
		vi.setSystemTime(0)
	})

	it("releases stale contacts before processing a new gesture", () => {
		const touch = new MacTouch()

		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "down" }])
		vi.advanceTimersByTime(1001)
		touch.injectTouch([{ id: 2, x: 30, y: 40, state: "down" }])

		expect(postMouseEvent).toHaveBeenCalledTimes(3)
		expect(postMouseEvent.mock.calls[1][1]).toBe(kCGEventLeftMouseUp)
		expect(postMouseEvent.mock.calls[2][1]).toBe(kCGEventLeftMouseDown)
	})

	it("keeps an active contact alive when it receives a move", () => {
		const touch = new MacTouch()

		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "down" }])
		vi.advanceTimersByTime(900)
		touch.injectTouch([{ id: 1, x: 15, y: 25, state: "move" }])
		vi.advanceTimersByTime(900)
		touch.injectTouch([{ id: 1, x: 20, y: 30, state: "move" }])

		expect(postMouseEvent).toHaveBeenCalledTimes(3)
	})

	it("releases held input when the driver is cleaned up", () => {
		const touch = new MacTouch()

		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "down" }])
		touch.releaseAll()

		expect(postMouseEvent).toHaveBeenCalledTimes(2)
		expect(postMouseEvent.mock.calls[1][1]).toBe(kCGEventLeftMouseUp)
	})
})
