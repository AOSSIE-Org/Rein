import type { UinputDevice } from "@imxade/inject/linux"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LinuxKeyboard } from "../../../../src/server/drivers/linux/keyboard.ts"
import {
	EV_KEY,
	KEY_AUTOREPEAT,
	KEY_PRESS,
	KEY_RELEASE,
} from "../../../../src/server/drivers/linux/constants.ts"

type MockDevice = Pick<UinputDevice, "emit" | "sync">

describe("Keyboard unmapped key fallback", () => {
	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	describe("LinuxKeyboard", () => {
		const mockDevice: MockDevice = {
			emit: vi.fn(),
			sync: vi.fn(),
		}

		it("emits an initial press, repeated press state, and one release", () => {
			const emit = vi.fn()
			const sync = vi.fn()
			const keyboard = new LinuxKeyboard({ emit, sync })
			vi.spyOn(console, "log").mockImplementation(() => {})

			keyboard.injectKey("arrowleft", "HOLD")
			keyboard.injectKey("arrowleft", "HOLD")
			keyboard.injectKey("arrowleft", "RELEASE")

			expect(emit).toHaveBeenNthCalledWith(1, EV_KEY, 0x69, KEY_PRESS)
			expect(emit).toHaveBeenNthCalledWith(2, EV_KEY, 0x69, KEY_AUTOREPEAT)
			expect(emit).toHaveBeenNthCalledWith(3, EV_KEY, 0x69, KEY_RELEASE)
			expect(sync).toHaveBeenCalledTimes(3)
		})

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
