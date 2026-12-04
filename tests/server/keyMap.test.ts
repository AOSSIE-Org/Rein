import { describe, expect, it } from "vitest"
import {
	EXTENDED_KEY_VKS,
	LINUX_KEY_MAP,
	MAC_KEY_MAP,
	SHIFTED_CHARS,
	VK_MAP,
	VK_TO_SCANCODE,
} from "@/server/drivers/keyMap.ts"

describe("keyMap driver definitions", () => {
	describe("VK_MAP (Windows Virtual Key codes)", () => {
		it("maps control and whitespace keys correctly", () => {
			expect(VK_MAP.backspace).toBe(0x08)
			expect(VK_MAP.tab).toBe(0x09)
			expect(VK_MAP.enter).toBe(0x0d)
			expect(VK_MAP.escape).toBe(0x1b)
			expect(VK_MAP.esc).toBe(0x1b)
			expect(VK_MAP.space).toBe(0x20)
		})

		it("maps modifiers to proper virtual key codes", () => {
			expect(VK_MAP.shift).toBe(0x10)
			expect(VK_MAP.control).toBe(0x11)
			expect(VK_MAP.ctrl).toBe(0x11)
			expect(VK_MAP.alt).toBe(0x12)
			expect(VK_MAP.meta).toBe(0x5b)
			expect(VK_MAP.win).toBe(0x5b)
		})

		it("maps arrow navigation keys", () => {
			expect(VK_MAP.arrowleft).toBe(0x25)
			expect(VK_MAP.arrowup).toBe(0x26)
			expect(VK_MAP.arrowright).toBe(0x27)
			expect(VK_MAP.arrowdown).toBe(0x28)
		})

		it("maps letters A-Z sequentially from 0x41 to 0x5a", () => {
			expect(VK_MAP.a).toBe(0x41)
			expect(VK_MAP.m).toBe(0x4d)
			expect(VK_MAP.z).toBe(0x5a)
		})

		it("maps digits 0-9 sequentially from 0x30 to 0x39", () => {
			expect(VK_MAP["0"]).toBe(0x30)
			expect(VK_MAP["5"]).toBe(0x35)
			expect(VK_MAP["9"]).toBe(0x39)
		})

		it("maps function keys F1-F12 sequentially from 0x70 to 0x7b", () => {
			expect(VK_MAP.f1).toBe(0x70)
			expect(VK_MAP.f6).toBe(0x75)
			expect(VK_MAP.f12).toBe(0x7b)
		})
	})

	describe("LINUX_KEY_MAP (Linux evdev keycodes)", () => {
		it("maps standard control keys to Linux evdev scancodes", () => {
			expect(LINUX_KEY_MAP.enter).toBe(28)
			expect(LINUX_KEY_MAP.space).toBe(57)
			expect(LINUX_KEY_MAP.backspace).toBe(14)
			expect(LINUX_KEY_MAP.tab).toBe(15)
			expect(LINUX_KEY_MAP.esc).toBe(1)
		})

		it("maps arrow keys to Linux extended evdev scancodes", () => {
			expect(LINUX_KEY_MAP.arrowup).toBe(103)
			expect(LINUX_KEY_MAP.arrowleft).toBe(105)
			expect(LINUX_KEY_MAP.arrowright).toBe(106)
			expect(LINUX_KEY_MAP.arrowdown).toBe(108)
		})

		it("maps alphanumeric keys", () => {
			expect(LINUX_KEY_MAP.a).toBe(30)
			expect(LINUX_KEY_MAP["1"]).toBe(2)
		})
	})

	describe("MAC_KEY_MAP (macOS virtual keycodes)", () => {
		it("maps return, space, and delete to macOS keycodes", () => {
			expect(MAC_KEY_MAP.enter).toBe(0x24)
			expect(MAC_KEY_MAP.space).toBe(0x31)
			expect(MAC_KEY_MAP.backspace).toBe(0x33)
			expect(MAC_KEY_MAP.tab).toBe(0x30)
			expect(MAC_KEY_MAP.escape).toBe(0x35)
		})

		it("maps arrow keys to macOS directional keycodes", () => {
			expect(MAC_KEY_MAP.arrowleft).toBe(0x7b)
			expect(MAC_KEY_MAP.arrowright).toBe(0x7c)
			expect(MAC_KEY_MAP.arrowdown).toBe(0x7d)
			expect(MAC_KEY_MAP.arrowup).toBe(0x7e)
		})

		it("maps modifier keys", () => {
			expect(MAC_KEY_MAP.shift).toBe(0x38)
			expect(MAC_KEY_MAP.control).toBe(0x3b)
			expect(MAC_KEY_MAP.alt).toBe(0x3a)
			expect(MAC_KEY_MAP.meta).toBe(0x37)
		})
	})

	describe("SHIFTED_CHARS", () => {
		it("maps symbols to their base unshifted keys", () => {
			expect(SHIFTED_CHARS["!"]).toBe("1")
			expect(SHIFTED_CHARS["@"]).toBe("2")
			expect(SHIFTED_CHARS["#"]).toBe("3")
			expect(SHIFTED_CHARS.$).toBe("4")
			expect(SHIFTED_CHARS["%"]).toBe("5")
			expect(SHIFTED_CHARS["^"]).toBe("6")
			expect(SHIFTED_CHARS["&"]).toBe("7")
			expect(SHIFTED_CHARS["*"]).toBe("8")
			expect(SHIFTED_CHARS["("]).toBe("9")
			expect(SHIFTED_CHARS[")"]).toBe("0")
		})

		it("maps punctuation shifted symbols", () => {
			expect(SHIFTED_CHARS["?"]).toBe("/")
			expect(SHIFTED_CHARS[":"]).toBe(";")
			expect(SHIFTED_CHARS['"']).toBe("'")
			expect(SHIFTED_CHARS["<"]).toBe(",")
			expect(SHIFTED_CHARS[">"]).toBe(".")
		})
	})

	describe("VK_TO_SCANCODE", () => {
		it("maps common virtual keycodes to hardware scancodes", () => {
			expect(VK_TO_SCANCODE[0x0d]).toBe(0x1c) // Enter
			expect(VK_TO_SCANCODE[0x20]).toBe(0x39) // Space
			expect(VK_TO_SCANCODE[0x41]).toBe(0x1e) // A
			expect(VK_TO_SCANCODE[0x1b]).toBe(0x01) // Esc
		})
	})

	describe("EXTENDED_KEY_VKS", () => {
		it("contains navigation and editing keys", () => {
			expect(EXTENDED_KEY_VKS.has(0x25)).toBe(true) // ArrowLeft
			expect(EXTENDED_KEY_VKS.has(0x26)).toBe(true) // ArrowUp
			expect(EXTENDED_KEY_VKS.has(0x27)).toBe(true) // ArrowRight
			expect(EXTENDED_KEY_VKS.has(0x28)).toBe(true) // ArrowDown
			expect(EXTENDED_KEY_VKS.has(0x2d)).toBe(true) // Insert
			expect(EXTENDED_KEY_VKS.has(0x2e)).toBe(true) // Delete
			expect(EXTENDED_KEY_VKS.has(0x24)).toBe(true) // Home
			expect(EXTENDED_KEY_VKS.has(0x23)).toBe(true) // End
			expect(EXTENDED_KEY_VKS.has(0x21)).toBe(true) // PageUp
			expect(EXTENDED_KEY_VKS.has(0x22)).toBe(true) // PageDown
		})

		it("contains right modifier keys and meta key", () => {
			expect(EXTENDED_KEY_VKS.has(0x5b)).toBe(true) // Meta / Win
			expect(EXTENDED_KEY_VKS.has(0xa3)).toBe(true) // Right Control
			expect(EXTENDED_KEY_VKS.has(0xa5)).toBe(true) // Right Alt
		})

		it("does not classify standard alphanumeric keys as extended", () => {
			expect(EXTENDED_KEY_VKS.has(0x41)).toBe(false) // 'A'
			expect(EXTENDED_KEY_VKS.has(0x20)).toBe(false) // Space
			expect(EXTENDED_KEY_VKS.has(0x0d)).toBe(false) // Enter
		})
	})
})
