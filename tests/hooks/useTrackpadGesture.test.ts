// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import type React from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useTrackpadGesture } from "@/hooks/useTrackpadGesture"

function makeTouchEvent(
	touches: Array<{
		identifier: number
		pageX?: number
		pageY?: number
		clientX?: number
		clientY?: number
	}>,
	timeStamp: number,
): React.TouchEvent {
	const changedTouches = touches.map((touch) => ({
		identifier: touch.identifier,
		pageX: touch.pageX ?? 10,
		pageY: touch.pageY ?? 10,
		clientX: touch.clientX ?? touch.pageX ?? 10,
		clientY: touch.clientY ?? touch.pageY ?? 10,
	}))
	return {
		changedTouches,
		timeStamp,
	} as unknown as React.TouchEvent
}

afterEach(() => {
	cleanup()
	vi.useRealTimers()
	vi.restoreAllMocks()
})

describe("useTrackpadGesture cancelGesture", () => {
	it("releases an active touch drag and ignores stale follow-up events", () => {
		vi.useFakeTimers()
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// Tap to press left button and start the post-tap drag window
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1 }], 100),
			)
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 1 }], 150),
			)
		})
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		// Touch down again inside the 250ms window to enter drag mode
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 2 }], 200),
			)
		})
		expect(result.current.isTracking).toBe(true)

		send.mockClear()
		act(() => {
			result.current.cancelGesture()
		})

		expect(result.current.isTracking).toBe(false)
		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})

		// Stale move/end from the unmounted touch surface must not emit anything
		send.mockClear()
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent([{ identifier: 2, pageX: 60, pageY: 60 }], 240),
			)
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 2, pageX: 60, pageY: 60 }], 260),
			)
		})
		expect(send).not.toHaveBeenCalled()
	})

	it("releases a pending post-tap drag timeout once on cancelGesture", () => {
		vi.useFakeTimers()
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1 }], 100),
			)
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 1 }], 140),
			)
		})

		send.mockClear()
		act(() => {
			result.current.cancelGesture()
			vi.advanceTimersByTime(500)
		})

		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("releases a pending post-tap drag timeout on touchcancel", () => {
		vi.useFakeTimers()
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1 }], 100),
			)
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 1 }], 140),
			)
		})

		send.mockClear()
		act(() => {
			result.current.handlers.onTouchCancel(
				makeTouchEvent([{ identifier: 1 }], 160),
			)
			vi.advanceTimersByTime(500)
		})

		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("clears tracking when the active touch is cancelled", () => {
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1 }], 100),
			)
		})
		expect(result.current.isTracking).toBe(true)

		act(() => {
			result.current.handlers.onTouchCancel(
				makeTouchEvent([{ identifier: 1 }], 120),
			)
		})

		expect(result.current.isTracking).toBe(false)
		expect(send).not.toHaveBeenCalled()
	})

	it("releases an active drag on unmount", () => {
		vi.useFakeTimers()
		const send = vi.fn()
		const { result, unmount } = renderHook(() =>
			useTrackpadGesture(send, false),
		)

		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1 }], 100),
			)
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 1 }], 150),
			)
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 2 }], 200),
			)
		})

		send.mockClear()
		unmount()

		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("is a no-op when no touch or drag is active", () => {
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.cancelGesture()
		})

		expect(send).not.toHaveBeenCalled()
		expect(result.current.isTracking).toBe(false)
	})
})
