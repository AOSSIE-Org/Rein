import { describe, expect, it } from "vitest"
import {
	EXTENDED_KEY_VKS,
	LINUX_KEY_MAP,
	VK_MAP,
	VK_TO_SCANCODE,
} from "@/server/drivers/keyMap"

// Key names the desktop client sends for numpad keys (DOM_CODE_MAP in
// src/hooks/useMouseInput.ts).
const NUMPAD_KEYS = [
	"numpad0",
	"numpad1",
	"numpad2",
	"numpad3",
	"numpad4",
	"numpad5",
	"numpad6",
	"numpad7",
	"numpad8",
	"numpad9",
	"numpadadd",
	"numpadsubtract",
	"numpadmultiply",
	"numpaddivide",
	"numpaddecimal",
]

// Key names the client sends for the Menu key: ExtraKeys.tsx sends "menu" and
// a physical keyboard's e.key "ContextMenu" is lowercased to "contextmenu".
const MENU_KEYS = ["menu", "contextmenu"]

describe("numpad key mapping", () => {
	it.each(NUMPAD_KEYS)("Windows maps %s", (key) => {
		expect(VK_MAP[key]).toBeDefined()
	})

	it.each(NUMPAD_KEYS)("Linux maps %s", (key) => {
		expect(LINUX_KEY_MAP[key]).toBeDefined()
	})

	it("uses the Linux keypad codes", () => {
		expect(LINUX_KEY_MAP.numpad0).toBe(82) // KEY_KP0
		expect(LINUX_KEY_MAP.numpad5).toBe(76) // KEY_KP5
		expect(LINUX_KEY_MAP.numpad9).toBe(73) // KEY_KP9
		expect(LINUX_KEY_MAP.numpadmultiply).toBe(55) // KEY_KPASTERISK
		expect(LINUX_KEY_MAP.numpaddivide).toBe(98) // KEY_KPSLASH
	})
})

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
