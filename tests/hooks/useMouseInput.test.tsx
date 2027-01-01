// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useMouseInput } from "@/hooks/useMouseInput"

let mockPointerLockElement: Element | null = null

beforeEach(() => {
	mockPointerLockElement = null
	Object.defineProperty(document, "pointerLockElement", {
		configurable: true,
		get: () => mockPointerLockElement,
	})
})

afterEach(() => {
	cleanup()
	vi.restoreAllMocks()
})

function renderLockedMouseInput(send = vi.fn()) {
	const utils = renderHook(() => useMouseInput(send))
	const el = document.createElement("div")
	utils.result.current.containerRef.current = el
	return { ...utils, el, send }
}

function setPointerLock(el: Element | null) {
	mockPointerLockElement = el
	act(() => {
		document.dispatchEvent(new Event("pointerlockchange"))
	})
}

function fireMouseEvent(type: string, button: number) {
	act(() => {
		document.dispatchEvent(new MouseEvent(type, { button }))
	})
}

function countReleases(send: ReturnType<typeof vi.fn>, button: string) {
	return send.mock.calls.filter(
		([msg]) =>
			msg &&
			typeof msg === "object" &&
			(msg as { type?: string }).type === "click" &&
			(msg as { button?: string }).button === button &&
			(msg as { press?: boolean }).press === false,
	).length
}

describe("useMouseInput held mouse button release", () => {
	it("releases a held button when pointer lock is lost without mouseup", () => {
		const send = vi.fn()
		const { el } = renderLockedMouseInput(send)

		setPointerLock(el)
		fireMouseEvent("mousedown", 0)
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: true,
		})

		setPointerLock(null)
		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "left",
			press: false,
		})
		expect(countReleases(send, "left")).toBe(1)
	})

	it("does not send a duplicate release when mouseup already released the button", () => {
		const send = vi.fn()
		const { el } = renderLockedMouseInput(send)

		setPointerLock(el)
		fireMouseEvent("mousedown", 0)
		fireMouseEvent("mouseup", 0)
		expect(countReleases(send, "left")).toBe(1)

		setPointerLock(null)
		expect(countReleases(send, "left")).toBe(1)
	})

	it("releases all held buttons when the window blurs", () => {
		const send = vi.fn()
		const { el } = renderLockedMouseInput(send)

		setPointerLock(el)
		fireMouseEvent("mousedown", 0)
		fireMouseEvent("mousedown", 2)

		act(() => {
			window.dispatchEvent(new Event("blur"))
		})

		expect(countReleases(send, "left")).toBe(1)
		expect(countReleases(send, "right")).toBe(1)

		setPointerLock(null)
		expect(countReleases(send, "left")).toBe(1)
		expect(countReleases(send, "right")).toBe(1)
	})

	it("releases a held button on window blur even while still locked", () => {
		const send = vi.fn()
		const { el } = renderLockedMouseInput(send)

		setPointerLock(el)
		fireMouseEvent("mousedown", 1)

		act(() => {
			window.dispatchEvent(new Event("blur"))
		})

		expect(send).toHaveBeenCalledWith({
			type: "click",
			button: "middle",
			press: false,
		})
		expect(countReleases(send, "middle")).toBe(1)
	})
})
