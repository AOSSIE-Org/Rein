// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ExtraKeys } from "@/components/Trackpad/ExtraKeys"
import {
	KEY_REPEAT_DELAY_MS,
	KEY_REPEAT_INTERVAL_MS,
} from "@/components/Trackpad/activationHandlers"
import { t } from "@/utils/i18n"

afterEach(() => {
	cleanup()
	vi.useRealTimers()
})

it.each(["horizontal", "vertical"] as const)(
	"activates %s ExtraKeys modifier and key buttons with keyboard clicks and pointer presses",
	(orientation) => {
		const sendKey = vi.fn()

		render(
			<ExtraKeys
				orientation={orientation}
				sendKey={sendKey}
				onInputFocus={vi.fn()}
			/>,
		)

		const modifierCases = [
			[t("extraKeys", "meta"), "meta"],
			[t("extraKeys", "ctrl"), "control"],
			[t("extraKeys", "alt"), "alt"],
			[t("extraKeys", "shift"), "shift"],
			[t("extraKeys", "esc"), "escape"],
		] as const

		for (const [label, key] of modifierCases) {
			sendKey.mockClear()
			const button = screen.getByRole("button", { name: label })

			fireEvent.click(button, { detail: 0 })
			expect(sendKey).toHaveBeenCalledTimes(1)
			expect(sendKey).toHaveBeenLastCalledWith(key)

			expect(fireEvent.pointerDown(button)).toBe(false)
			expect(sendKey).toHaveBeenCalledTimes(2)
			expect(sendKey).toHaveBeenLastCalledWith(key)
			fireEvent.click(button, { detail: 1 })
			expect(sendKey).toHaveBeenCalledTimes(2)
		}
	},
)

// jsdom lacks the Pointer Capture API; stub it so hold handlers can call it.
if (!HTMLElement.prototype.setPointerCapture) {
	HTMLElement.prototype.setPointerCapture = () => {}
}

it.each(["horizontal", "vertical"] as const)(
	"holds and releases an arrow key on pointer down/up (%s)",
	(orientation) => {
		const sendKey = vi.fn()
		render(
			<ExtraKeys
				orientation={orientation}
				sendKey={sendKey}
				onInputFocus={vi.fn()}
			/>,
		)

		const up = screen.getByRole("button", { name: t("extraKeys", "up") })

		fireEvent.pointerDown(up, { pointerId: 1 })
		expect(sendKey).toHaveBeenCalledWith("arrowup", "HOLD")

		sendKey.mockClear()
		fireEvent.pointerUp(up, { pointerId: 1 })
		expect(sendKey).toHaveBeenCalledWith("arrowup", "RELEASE")
	},
)

it("releases an arrow key on pointer cancel", () => {
	const sendKey = vi.fn()
	render(<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />)

	const left = screen.getByRole("button", { name: t("extraKeys", "left") })
	fireEvent.pointerDown(left, { pointerId: 1 })
	sendKey.mockClear()

	fireEvent.pointerCancel(left, { pointerId: 1 })
	expect(sendKey).toHaveBeenCalledWith("arrowleft", "RELEASE")
})

it("releases an arrow key only after the last pointer lifts", () => {
	const sendKey = vi.fn()
	render(<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />)

	const down = screen.getByRole("button", { name: t("extraKeys", "down") })

	fireEvent.pointerDown(down, { pointerId: 1 })
	fireEvent.pointerDown(down, { pointerId: 2 })
	expect(sendKey.mock.calls.filter((c) => c[1] === "HOLD")).toHaveLength(1)

	sendKey.mockClear()
	fireEvent.pointerUp(down, { pointerId: 1 })
	expect(sendKey).not.toHaveBeenCalledWith("arrowdown", "RELEASE")

	fireEvent.pointerUp(down, { pointerId: 2 })
	expect(sendKey).toHaveBeenCalledWith("arrowdown", "RELEASE")
})

it("taps a non-arrow key once with no position", () => {
	const sendKey = vi.fn()
	render(<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />)

	const esc = screen.getByRole("button", { name: t("extraKeys", "esc") })
	fireEvent.pointerDown(esc, { pointerId: 1 })
	fireEvent.click(esc, { detail: 1 })

	expect(sendKey).toHaveBeenCalledTimes(1)
	expect(sendKey).toHaveBeenCalledWith("escape")
})

it("auto-repeats a repeatable key with the 400 ms delay and 50 ms interval", () => {
	vi.useFakeTimers()
	const sendKey = vi.fn()
	render(<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />)

	const del = screen.getByRole("button", { name: t("extraKeys", "del") })
	fireEvent.pointerDown(del, { pointerId: 1 })

	expect(sendKey.mock.calls).toEqual([["delete", "HOLD"]])

	vi.advanceTimersByTime(KEY_REPEAT_DELAY_MS - 1)
	expect(sendKey.mock.calls).toEqual([["delete", "HOLD"]])

	vi.advanceTimersByTime(1)
	vi.advanceTimersByTime(KEY_REPEAT_INTERVAL_MS)
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		2,
	)

	vi.advanceTimersByTime(KEY_REPEAT_INTERVAL_MS)
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		3,
	)

	fireEvent.pointerUp(del, { pointerId: 1 })
	expect(
		sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
	).toHaveLength(1)

	vi.advanceTimersByTime(KEY_REPEAT_INTERVAL_MS * 4)
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		3,
	)
})

it("uses one repeat sequence for two fingers and releases once", () => {
	vi.useFakeTimers()
	const sendKey = vi.fn()
	render(<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />)

	const del = screen.getByRole("button", { name: t("extraKeys", "del") })
	fireEvent.pointerDown(del, { pointerId: 1 })
	fireEvent.pointerDown(del, { pointerId: 2 })
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		1,
	)

	vi.advanceTimersByTime(KEY_REPEAT_DELAY_MS)
	vi.advanceTimersByTime(KEY_REPEAT_INTERVAL_MS)
	fireEvent.pointerUp(del, { pointerId: 1 })
	expect(
		sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
	).toHaveLength(0)

	fireEvent.pointerUp(del, { pointerId: 2 })
	expect(
		sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
	).toHaveLength(1)
})

it("releases a repeatable key on lost pointer capture", () => {
	vi.useFakeTimers()
	const sendKey = vi.fn()
	render(<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />)

	const del = screen.getByRole("button", { name: t("extraKeys", "del") })
	fireEvent.pointerDown(del, { pointerId: 1 })
	fireEvent.lostPointerCapture(del, { pointerId: 1 })

	expect(
		sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
	).toHaveLength(1)
	vi.advanceTimersByTime(KEY_REPEAT_DELAY_MS * 2)
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		1,
	)
})

it("stops repeats on unmount", () => {
	vi.useFakeTimers()
	const sendKey = vi.fn()
	const { unmount } = render(
		<ExtraKeys sendKey={sendKey} onInputFocus={vi.fn()} />,
	)

	const del = screen.getByRole("button", { name: t("extraKeys", "del") })
	fireEvent.pointerDown(del, { pointerId: 1 })
	unmount()

	expect(
		sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
	).toHaveLength(1)
	vi.advanceTimersByTime(KEY_REPEAT_DELAY_MS * 2)
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		1,
	)
})

it("stops repeats on disconnect", () => {
	vi.useFakeTimers()
	const sendKey = vi.fn()
	const { rerender } = render(
		<ExtraKeys connected sendKey={sendKey} onInputFocus={vi.fn()} />,
	)

	const del = screen.getByRole("button", { name: t("extraKeys", "del") })
	fireEvent.pointerDown(del, { pointerId: 1 })
	rerender(
		<ExtraKeys connected={false} sendKey={sendKey} onInputFocus={vi.fn()} />,
	)

	expect(
		sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
	).toHaveLength(1)
	vi.advanceTimersByTime(KEY_REPEAT_DELAY_MS * 2)
	expect(sendKey.mock.calls.filter((call) => call[1] === "HOLD")).toHaveLength(
		1,
	)
})

it.each(["horizontal", "vertical"] as const)(
	"provides a Repeat On/Off toggle in the %s dock",
	(orientation) => {
		vi.useFakeTimers()
		const sendKey = vi.fn()
		const onToggleRepeat = vi.fn()
		const { rerender } = render(
			<ExtraKeys
				orientation={orientation}
				repeatEnabled
				onToggleRepeat={onToggleRepeat}
				sendKey={sendKey}
				onInputFocus={vi.fn()}
			/>,
		)

		const toggleOn = screen.getByRole("button", {
			name: t("extraKeys", "repeatOn"),
		})
		expect(toggleOn.getAttribute("aria-pressed")).toBe("true")
		fireEvent.click(toggleOn)
		expect(onToggleRepeat).toHaveBeenCalledTimes(1)

		rerender(
			<ExtraKeys
				orientation={orientation}
				repeatEnabled={false}
				onToggleRepeat={onToggleRepeat}
				sendKey={sendKey}
				onInputFocus={vi.fn()}
			/>,
		)

		const toggleOff = screen.getByRole("button", {
			name: t("extraKeys", "repeatOff"),
		})
		expect(toggleOff.getAttribute("aria-pressed")).toBe("false")

		const del = screen.getByRole("button", { name: t("extraKeys", "del") })
		fireEvent.pointerDown(del, { pointerId: 1 })
		vi.advanceTimersByTime(KEY_REPEAT_DELAY_MS + KEY_REPEAT_INTERVAL_MS * 2)
		expect(
			sendKey.mock.calls.filter((call) => call[1] === "HOLD"),
		).toHaveLength(1)

		fireEvent.pointerUp(del, { pointerId: 1 })
		expect(
			sendKey.mock.calls.filter((call) => call[1] === "RELEASE"),
		).toHaveLength(1)
	},
)
