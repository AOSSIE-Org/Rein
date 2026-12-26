// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { GamepadLayoutSettings } from "@/components/Gamepad/GamepadLayoutSettings"
import {
	DEFAULT_GAMEPAD_LAYOUT,
	GamepadOverlay,
} from "@/components/Gamepad/GamepadOverlay"

let bounds: DOMRect

beforeEach(() => {
	bounds = new DOMRect(0, 0, 400, 200)
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
		() => bounds,
	)
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
		callback(0),
	)
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(
				private callback: (entries: { contentRect: DOMRect }[]) => void,
			) {}
			observe() {
				this.callback([{ contentRect: new DOMRect(0, 0, 80, 40) }])
			}
			disconnect() {}
		},
	)
})

afterEach(() => {
	cleanup()
	localStorage.clear()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

function faceButtons() {
	const group =
		document.getElementById("gamepad-btn-a")?.parentElement?.parentElement
	if (!group) throw new Error("Face buttons missing")
	return group
}

it("keeps the scaled selection ring inside the preview at both slider extremes and after reload", () => {
	const view = render(<GamepadLayoutSettings />)
	function slide(id: string, value: number) {
		const slider = document.getElementById(`gamepad-${id}-slider`)
		if (!slider) throw new Error("Slider missing")
		fireEvent.change(slider, {
			target: { value: String(value) },
		})
	}
	slide("offset-x", 0)
	slide("offset-y", 0)
	// The 80 × 40 group and its 6px outline on each side occupy 92 × 52.
	expect(faceButtons().style.left).toBe("11.5%")
	expect(faceButtons().style.top).toBe("13%")
	slide("scale", 2)
	expect(faceButtons().style.left).toBe("23%")
	slide("offset-x", 100)
	slide("offset-y", 100)
	view.unmount()
	render(<GamepadLayoutSettings />)
	expect(faceButtons().style.left).toBe("77%")
	expect(faceButtons().style.top).toBe("74%")
})

it("fits oversized groups in the live overlay and restores the requested layout on resize", () => {
	const layout = {
		...DEFAULT_GAMEPAD_LAYOUT,
		faceButtons: { x: 40, y: 60, scale: 2 },
	}
	bounds = new DOMRect(0, 0, 100, 100)
	render(<GamepadOverlay layout={layout} />)
	expect(faceButtons().style.left).toBe("50%")
	expect(faceButtons().style.top).toBe("60%")
	expect(faceButtons().style.transform).toContain("scale(1.25)")
	bounds = new DOMRect(0, 0, 400, 200)
	act(() => {
		window.dispatchEvent(new Event("resize"))
	})
	expect(faceButtons().style.left).toBe("40%")
	expect(faceButtons().style.top).toBe("60%")
	expect(faceButtons().style.transform).toContain("scale(2)")
})

it("keeps the full group visible when dragged beyond the preview", () => {
	render(<GamepadLayoutSettings />)
	const group = faceButtons()
	group.setPointerCapture = vi.fn()
	fireEvent.pointerDown(group, { pointerId: 1 })
	fireEvent.pointerMove(group, { pointerId: 1, clientX: -10, clientY: 220 })
	fireEvent.pointerUp(group, { pointerId: 1 })
	expect(group.style.left).toBe("11.5%")
	expect(group.style.top).toBe("87%")
})
