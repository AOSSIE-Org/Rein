// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ControlBar } from "@/components/Trackpad/ControlBar"
import { t } from "@/utils/i18n"

afterEach(cleanup)

it.each(["horizontal", "vertical"] as const)(
	"activates the %s toolbar with keyboard clicks and pointer presses",
	(orientation) => {
		const onToggleScroll = vi.fn()
		const onLeftClick = vi.fn()
		const onRightClick = vi.fn()
		const onCopy = vi.fn()
		const onPaste = vi.fn()
		const onKeyboardToggle = vi.fn()
		const onModifierToggle = vi.fn()

		render(
			<ControlBar
				orientation={orientation}
				scrollMode={false}
				modifier="Release"
				buffer=""
				keyboardOpen={false}
				extraKeysVisible={false}
				onToggleScroll={onToggleScroll}
				onLeftClick={onLeftClick}
				onRightClick={onRightClick}
				onCopy={onCopy}
				onPaste={onPaste}
				onKeyboardToggle={onKeyboardToggle}
				onModifierToggle={onModifierToggle}
				onExtraKeysToggle={vi.fn()}
			/>,
		)

		const cases = [
			["scrollMode", onToggleScroll],
			["leftClick", onLeftClick],
			["rightClick", onRightClick],
			["copy", onCopy],
			["paste", onPaste],
			["keyboard", onKeyboardToggle],
			["modifier", onModifierToggle],
		] as const

		for (const [label, action] of cases) {
			const button = screen.getByRole("button", {
				name: t("controlBar", label),
			})
			fireEvent.click(button, { detail: 0 })
			expect(action).toHaveBeenCalledTimes(1)

			// Pointer presses keep focus on the mobile text input. The ensuing
			// click must not repeat the action.
			expect(fireEvent.pointerDown(button)).toBe(false)
			expect(action).toHaveBeenCalledTimes(2)
			fireEvent.click(button, { detail: 1 })
			expect(action).toHaveBeenCalledTimes(2)
		}
	},
)
