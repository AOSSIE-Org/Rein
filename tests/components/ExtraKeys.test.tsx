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
