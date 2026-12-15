// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react"
import type React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useTrackpadGesture } from "./useTrackpadGesture"

interface MockTouchPoint {
	identifier: number
	pageX: number
	pageY: number
	clientX?: number
	clientY?: number
}

const createTouchEvent = (
	changedTouches: MockTouchPoint[],
	timeStamp: number,
): React.TouchEvent =>
	({
		timeStamp,
		changedTouches: changedTouches.map((t) => ({
			identifier: t.identifier,
			pageX: t.pageX,
			pageY: t.pageY,
			clientX: t.clientX ?? t.pageX,
			clientY: t.clientY ?? t.pageY,
		})),
	}) as unknown as React.TouchEvent

describe("useTrackpadGesture", () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("sends left click press on quick tap and releases after TOUCH_TIMEOUT", () => {
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 1, pageX: 100, pageY: 100 }], 1000),
			)
		})
		expect(result.current.isTracking).toBe(true)

		act(() => {
			result.current.handlers.onTouchEnd(
				createTouchEvent([{ identifier: 1, pageX: 102, pageY: 102 }], 1100),
			)
		})

		expect(result.current.isTracking).toBe(false)
		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenLastCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		act(() => {
			vi.advanceTimersByTime(250)
		})

		expect(send).toHaveBeenCalledTimes(2)
		expect(send).toHaveBeenLastCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("releases left click immediately when touchcancel fires during draggingTimeout", () => {
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 1, pageX: 50, pageY: 50 }], 1000),
			)
			result.current.handlers.onTouchEnd(
				createTouchEvent([{ identifier: 1, pageX: 50, pageY: 50 }], 1080),
			)
		})

		expect(send).toHaveBeenLastCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		act(() => {
			vi.advanceTimersByTime(100)
			result.current.handlers.onTouchCancel(createTouchEvent([], 1180))
		})

		expect(send).toHaveBeenCalledTimes(2)
		expect(send).toHaveBeenLastCalledWith({
			type: "click",
			button: "left",
			press: false,
		})

		act(() => {
			vi.advanceTimersByTime(250)
		})
		expect(send).toHaveBeenCalledTimes(2)
	})

	it("releases pending left click on unmount during draggingTimeout", () => {
		const send = vi.fn()
		const { result, unmount } = renderHook(() =>
			useTrackpadGesture(send, false),
		)

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 1, pageX: 50, pageY: 50 }], 1000),
			)
			result.current.handlers.onTouchEnd(
				createTouchEvent([{ identifier: 1, pageX: 50, pageY: 50 }], 1080),
			)
		})

		unmount()

		expect(send).toHaveBeenCalledTimes(2)
		expect(send).toHaveBeenLastCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("releases active drag on unmount", () => {
		const send = vi.fn()
		const { result, unmount } = renderHook(() =>
			useTrackpadGesture(send, false),
		)

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 1, pageX: 50, pageY: 50 }], 1000),
			)
			result.current.handlers.onTouchEnd(
				createTouchEvent([{ identifier: 1, pageX: 50, pageY: 50 }], 1050),
			)
		})

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 2, pageX: 50, pageY: 50 }], 1120),
			)
		})

		unmount()

		expect(send).toHaveBeenLastCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("does not trigger an unintended right-click when a second finger touches mid-move", () => {
		const send = vi.fn()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 1, pageX: 100, pageY: 100 }], 1000),
			)
			result.current.handlers.onTouchMove(
				createTouchEvent([{ identifier: 1, pageX: 130, pageY: 100 }], 1040),
			)
		})

		expect(send).toHaveBeenCalledWith({ type: "move", dx: 30, dy: 0 })

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent([{ identifier: 2, pageX: 150, pageY: 100 }], 1080),
			)
			result.current.handlers.onTouchEnd(
				createTouchEvent(
					[
						{ identifier: 1, pageX: 130, pageY: 100 },
						{ identifier: 2, pageX: 150, pageY: 100 },
					],
					1120,
				),
			)
		})

		const clickCalls = send.mock.calls.filter(
			([msg]) => (msg as { type?: string }).type === "click",
		)
		expect(clickCalls).toHaveLength(0)
	})
})
