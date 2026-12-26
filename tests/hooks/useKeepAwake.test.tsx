// @vitest-environment jsdom
import {
	act,
	cleanup,
	renderHook,
	waitFor,
	fireEvent,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useKeepAwake } from "@/hooks/useKeepAwake"
import { StrictMode } from "react"

const { acquire, release } = vi.hoisted(() => ({
	acquire: vi.fn<() => Promise<void>>(),
	release: vi.fn(),
}))

vi.mock("nosleep.js", () => ({
	default: class {
		isEnabled = false

		async enable() {
			await acquire()
			this.isEnabled = true
		}

		disable() {
			this.isEnabled = false
			release()
		}
	},
}))

afterEach(() => {
	cleanup()
	vi.resetAllMocks()
})

it("an old completion releases only its own lock after a new owner acquires", async () => {
	let grant = () => {}
	acquire.mockReturnValueOnce(
		new Promise<void>((resolve) => {
			grant = resolve
		}),
	)
	acquire.mockResolvedValue(undefined)
	const { rerender } = renderHook(useKeepAwake, { initialProps: true })

	rerender(false)
	rerender(true)
	await act(async () => {})
	await act(async () => grant())

	expect(release).toHaveBeenCalledTimes(1)
	expect(acquire).toHaveBeenCalledTimes(2)
	fireEvent.pointerDown(window)
	expect(acquire).toHaveBeenCalledTimes(2)
})

it("reports failure once per request and clears it after a successful gesture retry", async () => {
	acquire.mockRejectedValueOnce(new Error("permission denied"))
	acquire.mockResolvedValue(undefined)
	const onError = vi.fn()
	const { result } = renderHook(() => useKeepAwake(true, { onError }))
	await waitFor(() => expect(result.current).toBe(true))
	expect(onError).toHaveBeenCalledTimes(1)
	fireEvent.pointerDown(window)
	await waitFor(() => expect(result.current).toBe(false))
})

it("ignores an obsolete rejection after disabling", async () => {
	let reject = (_error: Error) => {}
	acquire.mockReturnValue(
		new Promise<void>((_resolve, fail) => {
			reject = fail
		}),
	)
	const onError = vi.fn()
	const { result, rerender } = renderHook(
		(enabled: boolean) => useKeepAwake(enabled, { onError }),
		{ initialProps: true },
	)
	rerender(false)
	await act(async () => reject(new Error("obsolete")))
	expect(result.current).toBe(false)
	expect(onError).not.toHaveBeenCalled()
})

it("releases a pending wake lock when the trackpad unmounts", async () => {
	let grant = () => {}
	acquire.mockReturnValue(
		new Promise<void>((resolve) => {
			grant = resolve
		}),
	)
	const { unmount } = renderHook(useKeepAwake, { initialProps: true })

	unmount()
	await act(async () => grant())

	expect(release).toHaveBeenCalledTimes(1)
})

it("avoids duplicate requests from repeated gestures while acquiring", async () => {
	let grant = () => {}
	acquire.mockReturnValue(
		new Promise<void>((resolve) => {
			grant = resolve
		}),
	)
	renderHook(() => useKeepAwake())
	fireEvent.pointerDown(window)
	fireEvent.touchStart(window)
	expect(acquire).toHaveBeenCalledTimes(1)
	await act(async () => grant())
})

it("keeps StrictMode's current lock when its obsolete request resolves", async () => {
	let grantOld = () => {}
	acquire.mockReturnValueOnce(
		new Promise<void>((resolve) => {
			grantOld = resolve
		}),
	)
	acquire.mockResolvedValue(undefined)
	const { unmount } = renderHook(() => useKeepAwake(), { wrapper: StrictMode })
	await act(async () => {})
	await act(async () => grantOld())
	expect(release).toHaveBeenCalledTimes(1)
	fireEvent.pointerDown(window)
	expect(acquire).toHaveBeenCalledTimes(2)
	unmount()
	expect(release).toHaveBeenCalledTimes(2)
})
