import { describe, expect, it } from "vitest"
import {
	LINUX_KEY_MAP,
	MAC_KEY_MAP,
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

// The extra key next to left Shift on ISO keyboards (<>| on German, French and
// Spanish layouts, \| on UK). The client sends it as "intlbackslash".
describe("ISO 102nd key mapping", () => {
	it("Windows maps it to VK_OEM_102 with its scancode", () => {
		expect(VK_MAP.intlbackslash).toBe(0xe2) // VK_OEM_102
		expect(VK_TO_SCANCODE[0xe2]).toBe(0x56)
	})

	it("Linux maps it to KEY_102ND", () => {
		expect(LINUX_KEY_MAP.intlbackslash).toBe(86) // KEY_102ND
	})

	it("macOS maps it to kVK_ISO_Section", () => {
		expect(MAC_KEY_MAP.intlbackslash).toBe(0x0a)
	})
})
