import {
	INPUT_KEYBOARD,
	KEYEVENTF_EXTENDEDKEY,
	KEYEVENTF_KEYUP,
	KEYEVENTF_SCANCODE,
	type WindowsInput,
} from "@imxade/inject/windows"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mockSendInput = vi.fn((events: WindowsInput[]) => events.length)

vi.mock("@imxade/inject/windows", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@imxade/inject/windows")>()
	return {
		...actual,
		sendInput: (events: WindowsInput[]) => mockSendInput(events),
	}
})

import {
	EXTENDED_KEY_VKS,
	LINUX_KEY_MAP,
	VK_MAP,
	VK_TO_SCANCODE,
} from "@/server/drivers/keyMap"
import { WindowsKeyboard } from "@/server/drivers/windows/keyboard.ts"

// Key names the client sends for the Menu key: ExtraKeys.tsx sends "menu" and
// a physical keyboard's e.key "ContextMenu" is lowercased to "contextmenu".
const MENU_KEYS = ["menu", "contextmenu"]

describe("Menu key mapping", () => {
	it.each(MENU_KEYS)("Windows maps %s to VK_APPS", (key) => {
		expect(VK_MAP[key]).toBe(0x5d)
	})

	it.each(MENU_KEYS)("Linux maps %s to KEY_COMPOSE", (key) => {
		expect(LINUX_KEY_MAP[key]).toBe(127)
	})

	it("gives VK_APPS a scancode and the extended-key flag", () => {
		expect(VK_TO_SCANCODE[0x5d]).toBe(0x5d)
		expect(EXTENDED_KEY_VKS.has(0x5d)).toBe(true)
	})
})

describe("WindowsKeyboard Menu key", () => {
	let keyboard: WindowsKeyboard

	beforeEach(() => {
		mockSendInput.mockClear()
		keyboard = new WindowsKeyboard()
	})

	it.each(MENU_KEYS)(
		"presses and releases %s as an extended scancode",
		(key) => {
			keyboard.injectKey(key)

			expect(mockSendInput).toHaveBeenCalledTimes(1)
			const [events] = mockSendInput.mock.calls[0]
			expect(events).toEqual([
				{
					type: INPUT_KEYBOARD,
					u: {
						ki: {
							wVk: 0,
							wScan: 0x5d,
							dwFlags: KEYEVENTF_SCANCODE | KEYEVENTF_EXTENDEDKEY,
						},
					},
				},
				{
					type: INPUT_KEYBOARD,
					u: {
						ki: {
							wVk: 0,
							wScan: 0x5d,
							dwFlags:
								KEYEVENTF_SCANCODE | KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
						},
					},
				},
			])
		},
	)
})
