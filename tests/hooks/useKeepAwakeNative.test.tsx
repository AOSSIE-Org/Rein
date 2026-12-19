// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	renderHook,
	waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useKeepAwake } from "@/hooks/useKeepAwake"

class ScreenLock extends EventTarget implements WakeLockSentinel {
	readonly type = "screen"
	released = false
	onrelease: ((this: WakeLockSentinel, ev: Event) => unknown) | null = null
	release = vi.fn(async () => {
		this.released = true
		this.dispatchEvent(new Event("release"))
	})
}

const request = vi.fn<() => Promise<WakeLockSentinel>>()
const original = Object.getOwnPropertyDescriptor(navigator, "wakeLock")

beforeEach(() => {
	Object.defineProperty(navigator, "wakeLock", {
		configurable: true,
		value: { request },
	})
})

afterEach(() => {
	cleanup()
	vi.resetAllMocks()
	if (original) Object.defineProperty(navigator, "wakeLock", original)
	else Reflect.deleteProperty(navigator, "wakeLock")
})

it("reports a rejected visibility reacquisition and recovers on a tap", async () => {
	const first = new ScreenLock()
	request.mockResolvedValueOnce(first)
	request.mockRejectedValueOnce(new Error("blocked"))
	request.mockResolvedValue(new ScreenLock())
	const onError = vi.fn()
	const { result } = renderHook(() => useKeepAwake(true, { onError }))
	await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
	await act(() => first.release())
	fireEvent(document, new Event("visibilitychange"))
	await waitFor(() => expect(result.current).toBe(true))
	expect(onError).toHaveBeenCalledTimes(1)
	fireEvent.pointerDown(window)
	await waitFor(() => expect(result.current).toBe(false))
})

it.each(["disable", "unmount"])(
	"releases a visibility request that completes after %s",
	async (cleanupMode) => {
		const first = new ScreenLock()
		const late = new ScreenLock()
		let grant = (_lock: WakeLockSentinel) => {}
		request.mockResolvedValueOnce(first)
		request.mockReturnValueOnce(
			new Promise((resolve) => {
				grant = resolve
			}),
		)
		const { rerender, unmount } = renderHook(useKeepAwake, {
			initialProps: true,
		})
		await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
		await act(() => first.release())
		fireEvent(document, new Event("visibilitychange"))
		expect(request).toHaveBeenCalledTimes(2)
		if (cleanupMode === "disable") rerender(false)
		else unmount()
		await act(async () => grant(late))
		expect(late.release).toHaveBeenCalledTimes(1)
	},
)

it("does not duplicate a held or pending lock on fullscreen changes", async () => {
	const lock = new ScreenLock()
	let grant = (_lock: WakeLockSentinel) => {}
	request.mockReturnValue(
		new Promise((resolve) => {
			grant = resolve
		}),
	)
	const { unmount } = renderHook(() => useKeepAwake())
	fireEvent(document, new Event("fullscreenchange"))
	expect(request).toHaveBeenCalledTimes(1)
	await act(async () => grant(lock))
	fireEvent(document, new Event("fullscreenchange"))
	fireEvent(document, new Event("visibilitychange"))
	expect(request).toHaveBeenCalledTimes(1)
	unmount()
	expect(lock.release).toHaveBeenCalledTimes(1)
})
