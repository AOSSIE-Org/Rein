// @vitest-environment jsdom
import type React from "react"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useTrackpadGesture } from "@/hooks/useTrackpadGesture.ts"

function createTouchEvent(
	touches: Array<{ identifier: number; pageX: number; pageY: number }>,
	changedTouches?: Array<{ identifier: number; pageX: number; pageY: number }>,
	timeStamp = 1000,
): React.TouchEvent<HTMLDivElement> {
	return {
		timeStamp,
		touches: touches.map((t) => ({ clientX: t.pageX, clientY: t.pageY, ...t })),
		changedTouches: (changedTouches ?? touches).map((t) => ({
			clientX: t.pageX,
			clientY: t.pageY,
			...t,
		})),
		preventDefault: vi.fn(),
		stopPropagation: vi.fn(),
	} as unknown as React.TouchEvent<HTMLDivElement>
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

	it("initializes with isTracking false and provides touch handlers", () => {
		const { result } = renderHook(() => useTrackpadGesture(mockSend, false))

		expect(result.current.isTracking).toBe(false)
		expect(result.current.handlers.onTouchStart).toBeDefined()
		expect(result.current.handlers.onTouchMove).toBeDefined()
		expect(result.current.handlers.onTouchEnd).toBeDefined()
		expect(result.current.handlers.onTouchCancel).toBeDefined()
	})

	it("dispatches left-click on a single-finger tap within threshold", () => {
		const { result } = renderHook(() => useTrackpadGesture(mockSend, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent(
					[{ identifier: 0, pageX: 100, pageY: 100 }],
					undefined,
					1000,
				),
			)
		})

		act(() => {
			result.current.handlers.onTouchEnd(
				createTouchEvent([], [{ identifier: 0, pageX: 100, pageY: 100 }], 1050),
			)
		})

		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		// Single finger click releases after dragging timeout
		act(() => {
			vi.advanceTimersByTime(250)
		})

		expect(mockSend).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
	})

	it("dispatches right-click on a two-finger tap", () => {
		const { result } = renderHook(() => useTrackpadGesture(mockSend, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 130, pageY: 100 },
					],
					undefined,
					1000,
				),
			)
		})

		act(() => {
			result.current.handlers.onTouchEnd(
				createTouchEvent(
					[],
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 130, pageY: 100 },
					],
					1050,
				),
			)
		})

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
		const { result } = renderHook(() => useTrackpadGesture(mockSend, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 130, pageY: 100 },
						{ identifier: 2, pageX: 160, pageY: 100 },
					],
					undefined,
					1000,
				),
			)
		})

		act(() => {
			result.current.handlers.onTouchEnd(
				createTouchEvent(
					[],
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 130, pageY: 100 },
						{ identifier: 2, pageX: 160, pageY: 100 },
					],
					1050,
				),
			)
		})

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

	it("dispatches move messages when dragging a single finger past movement threshold", () => {
		const { result } = renderHook(() => useTrackpadGesture(mockSend, false))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent(
					[{ identifier: 0, pageX: 100, pageY: 100 }],
					undefined,
					1000,
				),
			)
		})

		act(() => {
			result.current.handlers.onTouchMove(
				createTouchEvent(
					[{ identifier: 0, pageX: 125, pageY: 110 }],
					undefined,
					1050,
				),
			)
		})

		expect(mockSend).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "move",
				dx: expect.any(Number),
				dy: expect.any(Number),
			}),
		)
	})

	it("dispatches scroll messages when scrollMode is enabled", () => {
		const { result } = renderHook(() => useTrackpadGesture(mockSend, true))

		act(() => {
			result.current.handlers.onTouchStart(
				createTouchEvent(
					[{ identifier: 0, pageX: 100, pageY: 100 }],
					undefined,
					1000,
				),
			)
		})

		act(() => {
			result.current.handlers.onTouchMove(
				createTouchEvent(
					[{ identifier: 0, pageX: 100, pageY: 130 }],
					undefined,
					1050,
				),
			)
		})

		expect(mockSend).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "scroll",
				dx: expect.any(Number),
				dy: expect.any(Number),
			}),
		)
	})
})
