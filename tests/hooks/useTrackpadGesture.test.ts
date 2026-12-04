// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { createElement } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useTrackpadGesture } from "@/hooks/useTrackpadGesture.ts"

function TrackpadHarness({
	send,
	scrollMode,
	onTrackingChange,
}: {
	send: (msg: unknown) => void
	scrollMode: boolean
	onTrackingChange?: (isTracking: boolean) => void
}) {
	const { isTracking, handlers } = useTrackpadGesture(send, scrollMode)
	onTrackingChange?.(isTracking)
	return createElement("div", {
		"data-testid": "trackpad",
		...handlers,
	})
}

function makeTouches(
	points: Array<{ identifier: number; pageX: number; pageY: number }>,
) {
	return points.map((p) => ({
		identifier: p.identifier,
		pageX: p.pageX,
		pageY: p.pageY,
		clientX: p.pageX,
		clientY: p.pageY,
	}))
}

describe("useTrackpadGesture hook", () => {
	let mockSend: ReturnType<typeof vi.fn<(msg: unknown) => void>>

	beforeEach(() => {
		mockSend = vi.fn<(msg: unknown) => void>()
		vi.useFakeTimers()
	})

	afterEach(() => {
		cleanup()
		vi.useRealTimers()
	})

	it("initializes with isTracking false and tracks active touches", () => {
		const trackingStates: boolean[] = []
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: false,
				onTrackingChange: (v) => trackingStates.push(v),
			}),
		)

		expect(trackingStates[0]).toBe(false)

		const pad = screen.getByTestId("trackpad")
		const point = makeTouches([{ identifier: 0, pageX: 100, pageY: 100 }])
		fireEvent.touchStart(pad, { touches: point, changedTouches: point })

		expect(trackingStates[trackingStates.length - 1]).toBe(true)
	})

	it("dispatches left-click on a single-finger tap and releases only after full 250ms timeout", () => {
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: false,
			}),
		)
		const pad = screen.getByTestId("trackpad")
		const point = makeTouches([{ identifier: 0, pageX: 100, pageY: 100 }])

		fireEvent.touchStart(pad, { touches: point, changedTouches: point })
		vi.advanceTimersByTime(50)
		fireEvent.touchEnd(pad, { touches: [], changedTouches: point })

		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		// Verify no release occurs before the 250ms timeout finishes
		vi.advanceTimersByTime(249)
		expect(mockSend).not.toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})

		// Verify release occurs after the final millisecond
		vi.advanceTimersByTime(1)
		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("cancels pending release timeout and enters dragging when another touch starts before timeout", () => {
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: false,
			}),
		)
		const pad = screen.getByTestId("trackpad")
		const tapPoint = makeTouches([{ identifier: 0, pageX: 100, pageY: 100 }])

		fireEvent.touchStart(pad, { touches: tapPoint, changedTouches: tapPoint })
		vi.advanceTimersByTime(50)
		fireEvent.touchEnd(pad, { touches: [], changedTouches: tapPoint })

		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		// Start a second touch before the 250ms release timeout fires
		vi.advanceTimersByTime(100)
		mockSend.mockClear()

		const dragStart = makeTouches([{ identifier: 1, pageX: 100, pageY: 100 }])
		fireEvent.touchStart(pad, { touches: dragStart, changedTouches: dragStart })

		// Advancing past the original 250ms timeout must NOT emit a delayed release
		vi.advanceTimersByTime(250)
		expect(mockSend).not.toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})

		// Moving while dragging sends cursor move, and ending the drag releases left click
		const dragMove = makeTouches([{ identifier: 1, pageX: 120, pageY: 115 }])
		fireEvent.touchMove(pad, { touches: dragMove, changedTouches: dragMove })
		expect(mockSend).toHaveBeenCalledWith({
			type: "move",
			dx: 20,
			dy: 15,
		})

		fireEvent.touchEnd(pad, { touches: [], changedTouches: dragMove })
		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("dispatches right-click on a two-finger tap", () => {
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: false,
			}),
		)
		const pad = screen.getByTestId("trackpad")
		const points = makeTouches([
			{ identifier: 0, pageX: 100, pageY: 100 },
			{ identifier: 1, pageX: 130, pageY: 100 },
		])

		fireEvent.touchStart(pad, { touches: points, changedTouches: points })
		vi.advanceTimersByTime(50)
		fireEvent.touchEnd(pad, { touches: [], changedTouches: points })

		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "right",
			press: true,
		})
		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "right",
			press: false,
		})
	})

	it("dispatches middle-click on a three-finger tap", () => {
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: false,
			}),
		)
		const pad = screen.getByTestId("trackpad")
		const points = makeTouches([
			{ identifier: 0, pageX: 100, pageY: 100 },
			{ identifier: 1, pageX: 130, pageY: 100 },
			{ identifier: 2, pageX: 160, pageY: 100 },
		])

		fireEvent.touchStart(pad, { touches: points, changedTouches: points })
		vi.advanceTimersByTime(50)
		fireEvent.touchEnd(pad, { touches: [], changedTouches: points })

		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "middle",
			press: true,
		})
		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "middle",
			press: false,
		})
	})

	it("dispatches move messages with exact delta when dragging a single finger past threshold", () => {
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: false,
			}),
		)
		const pad = screen.getByTestId("trackpad")
		const start = makeTouches([{ identifier: 0, pageX: 100, pageY: 100 }])
		const move = makeTouches([{ identifier: 0, pageX: 125, pageY: 110 }])

		fireEvent.touchStart(pad, { touches: start, changedTouches: start })
		vi.advanceTimersByTime(50)
		fireEvent.touchMove(pad, { touches: move, changedTouches: move })

		expect(mockSend).toHaveBeenCalledWith({
			type: "move",
			dx: 25,
			dy: 10,
		})
	})

	it("dispatches scroll messages with exact negated deltas when scrollMode is enabled", () => {
		render(
			createElement(TrackpadHarness, {
				send: mockSend,
				scrollMode: true,
			}),
		)
		const pad = screen.getByTestId("trackpad")
		const start = makeTouches([{ identifier: 0, pageX: 100, pageY: 100 }])
		const move = makeTouches([{ identifier: 0, pageX: 120, pageY: 130 }])

		fireEvent.touchStart(pad, { touches: start, changedTouches: start })
		vi.advanceTimersByTime(50)
		fireEvent.touchMove(pad, { touches: move, changedTouches: move })

		expect(mockSend).toHaveBeenCalledWith({
			type: "scroll",
			dx: -20,
			dy: -30,
		})
	})
})
