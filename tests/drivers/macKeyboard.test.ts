import { afterEach, describe, expect, it, vi } from "vitest"

const mockPostKeyEvent = vi.hoisted(() => vi.fn())

vi.mock("@imxade/inject/mac", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@imxade/inject/mac")>()
	return { ...actual, postKeyEvent: mockPostKeyEvent }
})

import { kCGHIDEventTap } from "../../src/server/drivers/mac/constants.ts"
import { MacKeyboard } from "../../src/server/drivers/mac/keyboard.ts"
import { MAC_KEY_MAP } from "../../src/server/drivers/keyMap.ts"

// kVK_ANSI_0..kVK_ANSI_9 from HIToolbox/Events.h
const MAC_DIGIT_KEY_CODES: Record<string, number> = {
	"0": 0x1d,
	"1": 0x12,
	"2": 0x13,
	"3": 0x14,
	"4": 0x15,
	"5": 0x17,
	"6": 0x16,
	"7": 0x1a,
	"8": 0x1c,
	"9": 0x19,
}

describe("MacKeyboard", () => {
	afterEach(() => {
		mockPostKeyEvent.mockClear()
	})

	it("maps every digit to its ANSI virtual key code", () => {
		for (const [digit, code] of Object.entries(MAC_DIGIT_KEY_CODES)) {
			expect(MAC_KEY_MAP[digit]).toBe(code)
		}
	})

	it("posts a key code for 0 instead of injecting text twice", () => {
		const keyboard = new MacKeyboard()
		const injectTextSpy = vi
			.spyOn(keyboard, "injectText")
			.mockImplementation(() => {})

		keyboard.injectKey("0", "HOLD")
		keyboard.injectKey("0", "RELEASE")

		expect(injectTextSpy).not.toHaveBeenCalled()
		expect(mockPostKeyEvent.mock.calls).toEqual([
			[kCGHIDEventTap, 0x1d, true],
			[kCGHIDEventTap, 0x1d, false],
		])
	})

	it("includes 0 in combos so Cmd+0 runs as a shortcut", () => {
		const keyboard = new MacKeyboard()

		keyboard.injectCombo(["meta", "0"])

		expect(mockPostKeyEvent.mock.calls).toEqual([
			[kCGHIDEventTap, 0x37, true],
			[kCGHIDEventTap, 0x1d, true],
			[kCGHIDEventTap, 0x1d, false],
			[kCGHIDEventTap, 0x37, false],
		])
	})
})
