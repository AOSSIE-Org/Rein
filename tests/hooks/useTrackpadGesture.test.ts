// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import type React from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useTrackpadGesture } from "@/hooks/useTrackpadGesture"

interface SentMessage {
	type: string
	delta?: number
	button?: string
	press?: boolean
	dx?: number
	dy?: number
}

function isSentMessage(value: unknown): value is SentMessage {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	)
}

function getSentMessages(
	send: ReturnType<typeof vi.fn<(msg: unknown) => void>>,
): SentMessage[] {
	return send.mock.calls.map(([msg]) => msg).filter(isSentMessage)
}

function makeTouchEvent(
	changedTouches: Array<{
		identifier: number
		pageX: number
		pageY: number
		clientX?: number
		clientY?: number
	}>,
	timeStamp: number,
): React.TouchEvent {
	return {
		changedTouches: changedTouches.map((t) => ({
			...t,
			clientX: t.clientX ?? t.pageX,
			clientY: t.clientY ?? t.pageY,
		})),
		timeStamp,
	} as unknown as React.TouchEvent
}

describe("useTrackpadGesture", () => {
	afterEach(cleanup)

	it("triggers zoom on a slow pinch once cumulative distance exceeds 10px", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// 1. Place two fingers 100px apart
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 200, pageY: 100 },
					],
					0,
				),
			)
		})

		// 2. Move both down 20px together so moved.current crosses TOUCH_MOVE_THRESHOLD[1] (15px)
		//    while finger distance stays at 100px.
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 120 },
						{ identifier: 1, pageX: 200, pageY: 120 },
					],
					16,
				),
			)
		})

		// 3. Slowly spread finger 1 by +4px/frame (total +40px, every frame delta <= 10px)
		for (let i = 1; i <= 10; i++) {
			act(() => {
				result.current.handlers.onTouchMove(
					makeTouchEvent(
						[{ identifier: 1, pageX: 200 + i * 4, pageY: 120 }],
						16 + i * 16,
					),
				)
			})
		}

		// Initial move + first 2 spreads (cumulative 4px, 8px) scroll; 3rd spread (12px > 10px) zooms
		const messages = getSentMessages(send)
		const scrollCalls = messages.filter((msg) => msg.type === "scroll")
		const zoomCalls = messages.filter((msg) => msg.type === "zoom")
		expect(scrollCalls).toHaveLength(3)
		expect(zoomCalls).toEqual(
			Array.from({ length: 8 }, () => ({ type: "zoom", delta: 4 })),
		)
	})

	it("triggers zoom on a slow pinch inward once cumulative distance exceeds 10px", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 200, pageY: 100 },
					],
					0,
				),
			)
		})
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 120 },
						{ identifier: 1, pageX: 200, pageY: 120 },
					],
					16,
				),
			)
		})
		for (let i = 1; i <= 4; i++) {
			act(() => {
				result.current.handlers.onTouchMove(
					makeTouchEvent(
						[{ identifier: 1, pageX: 200 - i * 4, pageY: 120 }],
						16 + i * 16,
					),
				)
			})
		}

		const zoomCalls = getSentMessages(send).filter((msg) => msg.type === "zoom")
		expect(zoomCalls).toEqual(
			Array.from({ length: 2 }, () => ({ type: "zoom", delta: -4 })),
		)
	})

	it("resets pinchStartDist when touches drop below two or are cancelled", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// First gesture: start at 100px, cancel
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 200, pageY: 100 },
					],
					0,
				),
			)
		})
		act(() => {
			result.current.handlers.onTouchCancel(
				makeTouchEvent([{ identifier: 1, pageX: 200, pageY: 100 }], 16),
			)
		})

		// Second gesture: start at 140px (would exceed 10px if compared to old 100px)
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1, pageX: 240, pageY: 100 }], 32),
			)
		})
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 120 },
						{ identifier: 1, pageX: 244, pageY: 120 },
					],
					48,
				),
			)
		})

		const messages = getSentMessages(send)
		expect(messages.filter((msg) => msg.type === "zoom")).toEqual([])
		expect(messages.filter((msg) => msg.type === "scroll")).toHaveLength(1)
	})

	it("does not fire a phantom right-click when a 2nd finger lands after moving", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// 1. First finger down
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 0, pageX: 100, pageY: 100 }], 0),
			)
		})

		// 2. Move 20px (> TOUCH_MOVE_THRESHOLD[0] = 10px) -> moved.current becomes true
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent([{ identifier: 0, pageX: 120, pageY: 100 }], 50),
			)
		})

		// 3. Second finger briefly lands within TOUCH_TIMEOUT (250ms)
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 1, pageX: 200, pageY: 100 }], 100),
			)
		})

		// 4. Both fingers lift before 250ms elapses
		act(() => {
			result.current.handlers.onTouchEnd(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 120, pageY: 100 },
						{ identifier: 1, pageX: 200, pageY: 100 },
					],
					150,
				),
			)
		})

		const clickCalls = getSentMessages(send).filter(
			(msg) => msg.type === "click",
		)
		expect(clickCalls).toEqual([])
	})

	it("still allows a two-finger right-click tap on a new gesture after a moved gesture", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// Previous gesture moves and ends
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent([{ identifier: 0, pageX: 100, pageY: 100 }], 0),
			)
		})
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent([{ identifier: 0, pageX: 130, pageY: 100 }], 40),
			)
		})
		act(() => {
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 0, pageX: 130, pageY: 100 }], 80),
			)
		})

		send.mockClear()

		// New gesture starts from 0 fingers: quick two-finger tap
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent(
					[
						{ identifier: 2, pageX: 100, pageY: 100 },
						{ identifier: 3, pageX: 180, pageY: 100 },
					],
					300,
				),
			)
		})
		act(() => {
			result.current.handlers.onTouchEnd(
				makeTouchEvent(
					[
						{ identifier: 2, pageX: 100, pageY: 100 },
						{ identifier: 3, pageX: 180, pageY: 100 },
					],
					380,
				),
			)
		})

		expect(getSentMessages(send)).toEqual([
			{ type: "click", button: "right", press: true },
			{ type: "click", button: "right", press: false },
		])
	})

	it.each(["onTouchEnd", "onTouchCancel"] as const)(
		"resets pinch baseline on 3-to-2 transition via %s so moving the remaining pair scrolls",
		(removeHandler) => {
			const send = vi.fn<(msg: unknown) => void>()
			const { result } = renderHook(() => useTrackpadGesture(send, false))

			// 1. Place two fingers 100px apart (baseline = 100)
			act(() => {
				result.current.handlers.onTouchStart(
					makeTouchEvent(
						[
							{ identifier: 0, pageX: 100, pageY: 100 },
							{ identifier: 1, pageX: 200, pageY: 100 },
						],
						0,
					),
				)
			})

			// 2. Add a 3rd finger 111px from finger 0
			act(() => {
				result.current.handlers.onTouchStart(
					makeTouchEvent([{ identifier: 2, pageX: 211, pageY: 100 }], 16),
				)
			})

			// 3. Remove finger 1 -> remaining pair (0 & 2) is 111px apart (11px from old 100px baseline)
			act(() => {
				result.current.handlers[removeHandler](
					makeTouchEvent([{ identifier: 1, pageX: 200, pageY: 100 }], 32),
				)
			})

			// 4. Move the remaining pair down together keeping 111px spacing
			act(() => {
				result.current.handlers.onTouchMove(
					makeTouchEvent(
						[
							{ identifier: 0, pageX: 100, pageY: 120 },
							{ identifier: 2, pageX: 211, pageY: 120 },
						],
						48,
					),
				)
			})

			const messages = getSentMessages(send)
			expect(messages.filter((msg) => msg.type === "zoom")).toEqual([])
			expect(messages.filter((msg) => msg.type === "scroll")).toHaveLength(1)
		},
	)

	it("does not fire a click when a remaining finger lifts after a partial touchcancel", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// 1. Place two stationary fingers
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 200, pageY: 100 },
					],
					0,
				),
			)
		})

		// 2. Platform cancels one finger
		act(() => {
			result.current.handlers.onTouchCancel(
				makeTouchEvent([{ identifier: 1, pageX: 200, pageY: 100 }], 50),
			)
		})

		// 3. Remaining finger lifts within 250ms
		act(() => {
			result.current.handlers.onTouchEnd(
				makeTouchEvent([{ identifier: 0, pageX: 100, pageY: 100 }], 100),
			)
		})

		expect(getSentMessages(send).filter((msg) => msg.type === "click")).toEqual(
			[],
		)
	})

	it("triggers zoom and suppresses right-click when two fingers spread past 10px before 15px per finger", () => {
		const send = vi.fn<(msg: unknown) => void>()
		const { result } = renderHook(() => useTrackpadGesture(send, false))

		// 1. Place two fingers 100px apart
		act(() => {
			result.current.handlers.onTouchStart(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 100, pageY: 100 },
						{ identifier: 1, pageX: 200, pageY: 100 },
					],
					0,
				),
			)
		})

		// 2. Move each finger 6px outward within 250ms (12px spread > PINCH_THRESHOLD 10px,
		//    but each finger < TOUCH_MOVE_THRESHOLD[1] 15px)
		act(() => {
			result.current.handlers.onTouchMove(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 94, pageY: 100 },
						{ identifier: 1, pageX: 206, pageY: 100 },
					],
					50,
				),
			)
		})

		// 3. Lift both fingers before 250ms elapses
		act(() => {
			result.current.handlers.onTouchEnd(
				makeTouchEvent(
					[
						{ identifier: 0, pageX: 94, pageY: 100 },
						{ identifier: 1, pageX: 206, pageY: 100 },
					],
					100,
				),
			)
		})

		const messages = getSentMessages(send)
		expect(messages.filter((msg) => msg.type === "zoom")).toEqual([
			{ type: "zoom", delta: 12 },
		])
		expect(messages.filter((msg) => msg.type === "click")).toEqual([])
	})
})
