// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useMouseInput } from "@/hooks/useMouseInput"

afterEach(() => {
	cleanup()
	Object.defineProperty(document, "pointerLockElement", {
		configurable: true,
		value: null,
	})
	vi.restoreAllMocks()
})

describe("useMouseInput pointer lock lifecycle", () => {
	it("does not treat null pointerLockElement === null containerRef as locked", () => {
		const send = vi.fn()
		const { result } = renderHook(() => useMouseInput(send, true))

		expect(result.current.containerRef.current).toBeNull()
		Object.defineProperty(document, "pointerLockElement", {
			configurable: true,
			value: null,
		})

		act(() => {
			document.dispatchEvent(new Event("pointerlockchange"))
		})

		expect(result.current.isLocked).toBe(false)

		act(() => {
			document.dispatchEvent(
				new MouseEvent("mousemove", { movementX: 10, movementY: 5 }),
			)
		})
		expect(send).not.toHaveBeenCalled()
	})

	it("exits pointer lock and stops forwarding when disabled", () => {
		const send = vi.fn()
		const exitPointerLock = vi.fn()
		Object.defineProperty(document, "exitPointerLock", {
			configurable: true,
			value: exitPointerLock,
		})

		const { result, rerender } = renderHook(
			({ enabled }) => useMouseInput(send, enabled),
			{ initialProps: { enabled: true } },
		)

		const div = document.createElement("div")
		result.current.containerRef.current = div
		Object.defineProperty(document, "pointerLockElement", {
			configurable: true,
			value: div,
		})

		act(() => {
			document.dispatchEvent(new Event("pointerlockchange"))
		})
		expect(result.current.isLocked).toBe(true)

		rerender({ enabled: false })
		expect(exitPointerLock).toHaveBeenCalledTimes(1)

		act(() => {
			document.dispatchEvent(
				new MouseEvent("mousemove", { movementX: 10, movementY: 5 }),
			)
		})
		expect(send).not.toHaveBeenCalled()
	})
})
