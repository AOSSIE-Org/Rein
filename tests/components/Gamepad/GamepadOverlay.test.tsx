// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { GamepadLayoutSettings } from "@/components/Gamepad/GamepadLayoutSettings"
import {
	DEFAULT_GAMEPAD_LAYOUT,
	GamepadOverlay,
} from "@/components/Gamepad/GamepadOverlay"

let bounds: DOMRect
type ResizeCallback = (entries: { contentRect: DOMRect }[]) => void
const observers = new Map<Element, ResizeCallback>()

async function measure(target: Element, width: number, height: number) {
	// Deliver after observe() returns, as a browser would.
	await Promise.resolve()
	const notify = observers.get(target)
	if (!notify) throw new Error("Expected an active ResizeObserver")
	act(() => notify([{ contentRect: new DOMRect(0, 0, width, height) }]))
}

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
			constructor(private callback: ResizeCallback) {}
			observe(element: Element) {
				observers.set(element, this.callback)
			}
			disconnect() {
				for (const [target, callback] of observers) {
					if (callback === this.callback) observers.delete(target)
				}
			}
		},
	)
})

afterEach(() => {
	cleanup()
	observers.clear()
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

it("reveals the measured group and updates its position when its size changes", async () => {
	const frame = vi.fn<typeof requestAnimationFrame>()
	vi.stubGlobal("requestAnimationFrame", frame)
	const layout = {
		...DEFAULT_GAMEPAD_LAYOUT,
		faceButtons: { x: 0, y: 0, scale: 1 },
	}
	render(<GamepadOverlay layout={layout} preview editable />)
	const group = faceButtons()
	expect(group.parentElement?.style.display).toBe("none")
	act(() => frame.mock.calls[0][0](0))
	expect(group.parentElement?.style.display).not.toBe("none")
	expect(group.style.visibility).toBe("hidden")
	await measure(group, 80, 40)
	expect(group.style.visibility).toBe("visible")
	expect(group.style.left).toBe("11.5%")
	expect(group.style.top).toBe("13%")

	await measure(group, 120, 60)
	expect(group.style.left).toBe("16.5%")
	expect(group.style.top).toBe("18%")
})

it("keeps the scaled selection ring inside the preview at both slider extremes and after reload", async () => {
	const view = render(<GamepadLayoutSettings />)
	await measure(faceButtons(), 80, 40)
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
	await measure(faceButtons(), 80, 40)
	expect(faceButtons().style.left).toBe("77%")
	expect(faceButtons().style.top).toBe("74%")
})

it("fits oversized groups in the live overlay and restores the requested layout on resize", async () => {
	const layout = {
		...DEFAULT_GAMEPAD_LAYOUT,
		faceButtons: { x: 40, y: 60, scale: 2 },
	}
	bounds = new DOMRect(0, 0, 100, 100)
	render(<GamepadOverlay layout={layout} />)
	await measure(faceButtons(), 80, 40)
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

it("keeps the full group visible when dragged beyond the preview", async () => {
	render(<GamepadLayoutSettings />)
	await measure(faceButtons(), 80, 40)
	const group = faceButtons()
	group.setPointerCapture = vi.fn()
	fireEvent.pointerDown(group, { pointerId: 1 })
	fireEvent.pointerMove(group, { pointerId: 1, clientX: -10, clientY: 220 })
	fireEvent.pointerUp(group, { pointerId: 1 })
	expect(group.style.left).toBe("11.5%")
	expect(group.style.top).toBe("87%")
})

function stickSocket(id: string) {
	const stick = document.getElementById(`gamepad-btn-${id}`)?.parentElement
		?.parentElement
	if (!stick) throw new Error("Stick missing")
	return stick
}

it("keeps the full travel of each live stick inside opposite corners", async () => {
	const layout = {
		...DEFAULT_GAMEPAD_LAYOUT,
		leftStick: { x: 0, y: 0, scale: 1 },
		rightStick: { x: 100, y: 100, scale: 2 },
	}
	render(<GamepadOverlay layout={layout} />)
	const left = stickSocket("ls").parentElement
	const right = stickSocket("rs").parentElement
	if (!left || !right) throw new Error("Stick groups missing")
	await measure(left, 60, 60)
	await measure(right, 60, 60)
	// Each 60px socket needs 19.2px of travel plus a 15.6px nub radius.
	expect(Number.parseFloat(left.style.left)).toBeCloseTo(8.7)
	expect(Number.parseFloat(left.style.top)).toBeCloseTo(17.4)
	expect(Number.parseFloat(right.style.left)).toBeCloseTo(82.6)
	expect(Number.parseFloat(right.style.top)).toBeCloseTo(65.2)
})

it.each([
	{ id: "ls", scale: 0.5, offset: 9, pressed: false },
	{ id: "rs", scale: 2, offset: 24, pressed: true },
])(
	"uses rendered $id dimensions for movement and presses",
	async ({ id, scale, offset, pressed }) => {
		// At half scale the full range of the nub spans 34.8px.
		if (scale === 0.5) bounds = new DOMRect(0, 0, 34.8, 200)
		const layout = {
			...DEFAULT_GAMEPAD_LAYOUT,
			rightStick: { ...DEFAULT_GAMEPAD_LAYOUT.rightStick, scale: 2 },
		}
		const onButtonChange = vi.fn()
		const onAxisChange = vi.fn()
		render(
			<GamepadOverlay
				layout={layout}
				onButtonChange={onButtonChange}
				onAxisChange={onAxisChange}
			/>,
		)
		const stick = stickSocket(id)
		const group = stick.parentElement
		if (!group) throw new Error("Stick group missing")
		await measure(group, 60, 60)
		const renderedScale = group.style.transform.match(/scale\(([^)]+)\)/)
		expect(Number(renderedScale?.[1])).toBeCloseTo(scale)
		const size = 60 * scale
		stick.getBoundingClientRect = () => new DOMRect(10, 20, size, size)
		stick.setPointerCapture = vi.fn()
		const clientX = 10 + size / 2
		const clientY = 20 + size / 2
		fireEvent.pointerDown(stick, {
			pointerId: 1,
			clientX: clientX + offset,
			clientY,
		})
		expect(onButtonChange.mock.calls).toEqual(pressed ? [[id, true]] : [])
		expect(onAxisChange).toHaveBeenLastCalledWith(
			id,
			expect.closeTo(offset / (size * 0.32)),
			0,
		)
		fireEvent.pointerMove(stick, {
			pointerId: 1,
			clientX,
			clientY: clientY - size / 4,
		})
		expect(onAxisChange).toHaveBeenLastCalledWith(
			id,
			0,
			expect.closeTo(-0.25 / 0.32),
		)
	},
)
