import type { UinputDevice } from "@imxade/inject/linux"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LinuxKeyboard } from "../../src/server/drivers/linux/keyboard.ts"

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

		it("calls injectText for unmapped single characters except on release", () => {
			const keyboard = new LinuxKeyboard(mockDevice)
			const injectTextSpy = vi
				.spyOn(keyboard, "injectText")
				.mockImplementation(() => {})

			// Unmapped single character (e.g. Greek letter 'Ω' or '€' not in LINUX_KEY_MAP)
			const unmappedChar = "§"

			keyboard.injectKey(unmappedChar, "RELEASE")
			expect(injectTextSpy).not.toHaveBeenCalled()

			keyboard.injectKey(unmappedChar, "HOLD")
			expect(injectTextSpy).toHaveBeenCalledTimes(1)
			expect(injectTextSpy).toHaveBeenCalledWith(unmappedChar)

			keyboard.injectKey(unmappedChar, "")
			expect(injectTextSpy).toHaveBeenCalledTimes(2)
			expect(injectTextSpy).toHaveBeenCalledWith(unmappedChar)
		})
	})
})
