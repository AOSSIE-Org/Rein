import type { UinputDevice } from "@imxade/inject/linux"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LINUX_KEY_MAP } from "../../../../src/server/drivers/keyMap.ts"
import { LinuxKeyboard } from "../../../../src/server/drivers/linux/keyboard.ts"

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

describe("LinuxKeyboard injectCombo", () => {
	const KEY_CTRL = LINUX_KEY_MAP.control
	const KEY_SHIFT = LINUX_KEY_MAP.shift

	function runCombo(keys: string[]) {
		const emit = vi.fn()
		new LinuxKeyboard({ emit, sync: vi.fn() }).injectCombo(keys)
		return emit.mock.calls.map(([, code, value]) => [code, value])
	}

	it("holds Shift for a shifted symbol", () => {
		const plusKey = LINUX_KEY_MAP["="]

		expect(runCombo(["control", "+"])).toEqual([
			[KEY_CTRL, 1],
			[KEY_SHIFT, 1],
			[plusKey, 1],
			[plusKey, 0],
			[KEY_SHIFT, 0],
			[KEY_CTRL, 0],
		])
	})

	it("does not press Shift twice when it is already in the combo", () => {
		const oneKey = LINUX_KEY_MAP["1"]

		expect(runCombo(["shift", "!"])).toEqual([
			[KEY_SHIFT, 1],
			[oneKey, 1],
			[oneKey, 0],
			[KEY_SHIFT, 0],
		])
	})

	it.each(["shift", "leftshift", "rightshift"])(
		"presses Shift before the symbol when %s was added after it",
		(shiftKey) => {
			const oneKey = LINUX_KEY_MAP["1"]

			expect(runCombo(["control", "!", shiftKey])).toEqual([
				[KEY_CTRL, 1],
				[KEY_SHIFT, 1],
				[oneKey, 1],
				[oneKey, 0],
				[KEY_SHIFT, 0],
				[KEY_CTRL, 0],
			])
		},
	)

	it("ignores a key named after an Object.prototype property", () => {
		expect(runCombo(["constructor"])).toEqual([])
	})

	it("does not add Shift for an uppercase letter", () => {
		expect(runCombo(["control", "C"])).toEqual([
			[KEY_CTRL, 1],
			[LINUX_KEY_MAP.c, 1],
			[LINUX_KEY_MAP.c, 0],
			[KEY_CTRL, 0],
		])
	})
})
