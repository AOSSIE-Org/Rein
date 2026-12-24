// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	PresentationOverlay,
	type PresentationSlotMap,
} from "../../../src/components/Presentation/PresentationOverlay"

function makeSlots() {
	const prevTrigger = vi.fn()
	const nextTrigger = vi.fn()
	const slots: PresentationSlotMap = {
		west: { id: "prev", label: "Prev", trigger: prevTrigger },
		east: { id: "next", label: "Next", trigger: nextTrigger },
	}
	return { slots, prevTrigger, nextTrigger }
}

afterEach(() => {
	cleanup()
})

describe("PresentationOverlay", () => {
	it("renders west/east arcs and circular center pad forwarding touch handlers", () => {
		const { slots } = makeSlots()
		const onTouchStart = vi.fn()
		const onTouchMove = vi.fn()
		const onTouchEnd = vi.fn()
		const onTouchCancel = vi.fn()

		render(
			<PresentationOverlay
				slots={slots}
				centerHandlers={{
					onTouchStart,
					onTouchMove,
					onTouchEnd,
					onTouchCancel,
				}}
			/>,
		)

		const root = screen.getByTestId("presentation-radial-controller")
		expect(root.querySelector('[data-slot="west"]')).toBeTruthy()
		expect(root.querySelector('[data-slot="east"]')).toBeTruthy()
		expect(root.querySelector('[data-slot="north"]')).toBeNull()
		expect(root.querySelector('[data-slot="south"]')).toBeNull()

		const centerPad = screen.getByTestId("presentation-center-pad")
		fireEvent.touchStart(centerPad)
		fireEvent.touchMove(centerPad)
		fireEvent.touchEnd(centerPad)
		fireEvent.touchCancel(centerPad)

		expect(onTouchStart).toHaveBeenCalledTimes(1)
		expect(onTouchMove).toHaveBeenCalledTimes(1)
		expect(onTouchEnd).toHaveBeenCalledTimes(1)
		expect(onTouchCancel).toHaveBeenCalledTimes(1)
	})

	it("captures pointer on arc press, triggers action, and cleans up on unmount", () => {
		const { slots, nextTrigger } = makeSlots()
		const { unmount } = render(
			<PresentationOverlay slots={slots} centerHandlers={{}} />,
		)

		const root = screen.getByTestId("presentation-radial-controller")
		vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
			left: 0,
			top: 0,
			right: 320,
			bottom: 320,
			width: 320,
			height: 320,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		})

		const setCapture = vi.fn()
		Object.defineProperty(root, "setPointerCapture", { value: setCapture })

		fireEvent.pointerDown(root, { pointerId: 3, clientX: 280, clientY: 160 })

		expect(nextTrigger).toHaveBeenCalledTimes(1)
		expect(setCapture).toHaveBeenCalledWith(3)
		expect(root.getAttribute("data-fsm-state")).toBe("ARC_PRESSED")

		unmount()
	})
})
