import type { UinputDevice } from "@imxade/inject/linux"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LinuxKeyboard } from "./linux/keyboard.ts"
import { MacKeyboard } from "./mac/keyboard.ts"

vi.mock("@imxade/inject/mac", () => ({
	postKeyEvent: vi.fn(),
}))

// Shared trackable function returned for every lib.func() call.
// postMediaKeyEvent calls _CGEventCreate (the first event fn), so any
// invocation of cgEventFn means postMediaKeyEvent was entered.
const { cgEventFn } = vi.hoisted(() => ({
	cgEventFn: vi.fn(),
}))

vi.mock("koffi", () => ({
	default: {
		load: () => ({
			func: () => cgEventFn,
		}),
	},
}))

describe("Keyboard unmapped key fallback", () => {
	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	describe("LinuxKeyboard", () => {
		const mockDevice = {
			emit: vi.fn(),
			sync: vi.fn(),
		} as unknown as UinputDevice

		it("calls injectText for unmapped single character only when pos is empty", () => {
			const keyboard = new LinuxKeyboard(mockDevice)
			const injectTextSpy = vi
				.spyOn(keyboard, "injectText")
				.mockImplementation(() => {})

			// Unmapped single character (e.g. Greek letter 'Ω' or '€' not in LINUX_KEY_MAP)
			const unmappedChar = "§"

			keyboard.injectKey(unmappedChar, "HOLD")
			keyboard.injectKey(unmappedChar, "RELEASE")
			expect(injectTextSpy).not.toHaveBeenCalled()

			keyboard.injectKey(unmappedChar, "")
			expect(injectTextSpy).toHaveBeenCalledTimes(1)
			expect(injectTextSpy).toHaveBeenCalledWith(unmappedChar)
		})
	})

	describe("MacKeyboard", () => {
		it("calls injectText for unmapped single character only when pos is empty", () => {
			const keyboard = new MacKeyboard()
			const injectTextSpy = vi
				.spyOn(keyboard, "injectText")
				.mockImplementation(() => {})

			// Unmapped single character not in MAC_KEY_MAP
			const unmappedChar = "§"

			keyboard.injectKey(unmappedChar, "HOLD")
			keyboard.injectKey(unmappedChar, "RELEASE")
			expect(injectTextSpy).not.toHaveBeenCalled()

			keyboard.injectKey(unmappedChar, "")
			expect(injectTextSpy).toHaveBeenCalledTimes(1)
			expect(injectTextSpy).toHaveBeenCalledWith(unmappedChar)
		})

		it("skips postMediaKeyEvent on RELEASE while triggering on HOLD and empty pos", () => {
			const keyboard = new MacKeyboard()
			// Clear any calls accumulated by earlier tests in this file
			cgEventFn.mockClear()

			// RELEASE must not fire any CoreGraphics event calls
			keyboard.injectKey("audioplay", "RELEASE")
			expect(cgEventFn).not.toHaveBeenCalled()

			// HOLD must enter postMediaKeyEvent which calls _CGEventCreate
			keyboard.injectKey("audioplay", "HOLD")
			expect(cgEventFn).toHaveBeenCalled()
			cgEventFn.mockClear()

			// Empty pos (tap) must also enter postMediaKeyEvent
			keyboard.injectKey("audioplay", "")
			expect(cgEventFn).toHaveBeenCalled()
		})
	})
})
