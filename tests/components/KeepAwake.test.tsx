// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { KeepAwake } from "@/components/KeepAwake"

const { enable, disable } = vi.hoisted(() => ({
	enable: vi.fn<() => Promise<void>>(),
	disable: vi.fn(),
}))

vi.mock("nosleep.js", () => ({
	default: class {
		isEnabled = false
		async enable() {
			await enable()
			this.isEnabled = true
		}
		disable() {
			this.isEnabled = false
			disable()
		}
	},
}))

afterEach(() => {
	cleanup()
	localStorage.clear()
	vi.resetAllMocks()
})

it("shows a warning on failure and removes it after interaction succeeds", async () => {
	enable.mockRejectedValueOnce(new Error("blocked"))
	enable.mockResolvedValue(undefined)
	const { findByRole, queryByRole } = render(<KeepAwake active />)
	expect(await findByRole("status")).toBeTruthy()
	fireEvent.pointerDown(window)
	await waitFor(() => expect(queryByRole("status")).toBeNull())
})

it("honors the saved setting and releases on a storage update", async () => {
	localStorage.setItem("rein_keep_awake", "false")
	enable.mockResolvedValue(undefined)
	render(<KeepAwake active />)
	expect(enable).not.toHaveBeenCalled()
	localStorage.setItem("rein_keep_awake", "true")
	fireEvent(window, new StorageEvent("storage", { key: "rein_keep_awake" }))
	await waitFor(() => expect(enable).toHaveBeenCalledTimes(1))
	localStorage.setItem("rein_keep_awake", "false")
	fireEvent(window, new StorageEvent("storage", { key: "rein_keep_awake" }))
	expect(disable).toHaveBeenCalledTimes(1)
})

it("retains the acquired lock on route rerenders during connection retries", async () => {
	enable.mockResolvedValue(undefined)
	const { rerender, unmount } = render(<KeepAwake active />)
	await waitFor(() => expect(enable).toHaveBeenCalledTimes(1))
	rerender(<KeepAwake active />)
	expect(disable).not.toHaveBeenCalled()
	unmount()
	expect(disable).toHaveBeenCalledTimes(1)
})

it("releases the lock on a terminal error and reacquires on retry", async () => {
	enable.mockResolvedValue(undefined)
	const { rerender } = render(<KeepAwake active />)
	await waitFor(() => expect(enable).toHaveBeenCalledTimes(1))
	rerender(<KeepAwake active={false} />)
	expect(disable).toHaveBeenCalledTimes(1)
	rerender(<KeepAwake active />)
	await waitFor(() => expect(enable).toHaveBeenCalledTimes(2))
})

it("moves the warning into and out of WebKit fullscreen", async () => {
	enable.mockRejectedValue(new Error("blocked"))
	const target = document.createElement("section")
	document.body.appendChild(target)
	const original = Object.getOwnPropertyDescriptor(
		document,
		"webkitFullscreenElement",
	)
	try {
		const { findByRole, getByRole } = render(<KeepAwake active />)
		await findByRole("status")
		Object.defineProperty(document, "webkitFullscreenElement", {
			configurable: true,
			value: target,
		})
		fireEvent(document, new Event("webkitfullscreenchange"))
		expect(target.contains(getByRole("status"))).toBe(true)
		Object.defineProperty(document, "webkitFullscreenElement", {
			configurable: true,
			value: null,
		})
		fireEvent(document, new Event("webkitfullscreenchange"))
		expect(target.contains(getByRole("status"))).toBe(false)
	} finally {
		if (original)
			Object.defineProperty(document, "webkitFullscreenElement", original)
		else Reflect.deleteProperty(document, "webkitFullscreenElement")
		target.remove()
	}
})

it("keeps the warning inside the fullscreen target and moves it back on exit", async () => {
	enable.mockRejectedValue(new Error("blocked"))
	const target = document.createElement("section")
	document.body.appendChild(target)
	const original = Object.getOwnPropertyDescriptor(
		document,
		"fullscreenElement",
	)
	try {
		const { findByRole, getByRole } = render(<KeepAwake active />)
		const warning = await findByRole("status")
		expect(target.contains(warning)).toBe(false)
		Object.defineProperty(document, "fullscreenElement", {
			configurable: true,
			value: target,
		})
		fireEvent(document, new Event("fullscreenchange"))
		expect(target.contains(getByRole("status"))).toBe(true)
		Object.defineProperty(document, "fullscreenElement", {
			configurable: true,
			value: null,
		})
		fireEvent(document, new Event("fullscreenchange"))
		expect(target.contains(getByRole("status"))).toBe(false)
	} finally {
		if (original) Object.defineProperty(document, "fullscreenElement", original)
		else Reflect.deleteProperty(document, "fullscreenElement")
		target.remove()
	}
})
