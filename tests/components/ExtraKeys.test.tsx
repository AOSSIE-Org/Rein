// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ExtraKeys } from "@/components/Trackpad/ExtraKeys"
import { t } from "@/utils/i18n"

afterEach(cleanup)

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
