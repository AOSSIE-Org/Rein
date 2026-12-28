// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	PresentationOverlay,
	type PresentationSlotMap,
} from "../../../src/components/Presentation/PresentationOverlay"

afterEach(() => {
	cleanup()
})

describe("PresentationOverlay", () => {
	it("renders west/east arcs, forwards center touch handlers, and triggers arc press", () => {
		const prevTrigger = vi.fn()
		const nextTrigger = vi.fn()
		const onTouchStart = vi.fn()
		const slots: PresentationSlotMap = {
			west: { id: "prev", label: "Prev", trigger: prevTrigger },
			east: { id: "next", label: "Next", trigger: nextTrigger },
		}

		const { unmount } = render(
			<PresentationOverlay slots={slots} centerHandlers={{ onTouchStart }} />,
		)

		const root = screen.getByTestId("presentation-radial-controller")
		expect(root.querySelector('[data-slot="west"]')).toBeTruthy()
		expect(root.querySelector('[data-slot="east"]')).toBeTruthy()

		const prevButton = screen.getByRole("button", { name: "Prev" })
		const nextButton = screen.getByRole("button", { name: "Next" })
		fireEvent.click(prevButton, { detail: 0 })
		expect(prevTrigger).toHaveBeenCalledTimes(1)
		fireEvent.click(nextButton, { detail: 1 })
		expect(nextTrigger).not.toHaveBeenCalled()

		fireEvent.touchStart(screen.getByTestId("presentation-center-pad"))
		expect(onTouchStart).toHaveBeenCalledTimes(1)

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

		unmount()
	})

	it("ends an active hold on document pointerup when setPointerCapture fails", () => {
		vi.useFakeTimers()
		const nextTrigger = vi.fn()
		const slots: PresentationSlotMap = {
			west: null,
			east: { id: "next", label: "Next", trigger: nextTrigger },
		}

		render(
			<PresentationOverlay
				slots={slots}
				centerHandlers={{}}
				holdDelayMs={100}
				repeatIntervalMs={50}
			/>,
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
		Object.defineProperty(root, "setPointerCapture", {
			value: () => {
				throw new Error("capture failed")
			},
		})

		fireEvent.pointerDown(root, { pointerId: 7, clientX: 280, clientY: 160 })
		expect(nextTrigger).toHaveBeenCalledTimes(1)
		expect(root.getAttribute("data-fsm-state")).toBe("ARC_PRESSED")

		fireEvent.pointerUp(document, { pointerId: 7, clientX: 10, clientY: 10 })
		expect(root.getAttribute("data-fsm-state")).toBe("IDLE")

		vi.advanceTimersByTime(500)
		expect(nextTrigger).toHaveBeenCalledTimes(1)
		vi.useRealTimers()
	})
})
