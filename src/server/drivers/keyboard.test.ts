import type { UinputDevice } from "@imxade/inject/linux"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LinuxKeyboard } from "./linux/keyboard.ts"
import { MacKeyboard } from "./mac/keyboard.ts"

vi.mock("@imxade/inject/mac", () => ({
	postKeyEvent: vi.fn(),
}))

// Individual mock functions for the CoreGraphics calls that postMediaKeyEvent
// exercises.  func() returns the same mock for every lib.func() call, so we
// use separate named mocks to control return values per test.
const { cgCreateFn, cgPostFn, cgReleaseFn, cgOtherFn } = vi.hoisted(() => {
	const cgCreateFn = vi.fn()
	const cgPostFn = vi.fn()
	const cgReleaseFn = vi.fn()
	const cgOtherFn = vi.fn() // CGEventSetType / CGEventSetIntegerValueField
	return { cgCreateFn, cgPostFn, cgReleaseFn, cgOtherFn }
})

// Map the koffi lib.func() signature strings to the right mock so each
// function can be controlled and observed independently.
vi.mock("koffi", () => ({
	default: {
		load: () => ({
			func: (sig: string) => {
				if (sig.startsWith("void * CGEventCreate")) return cgCreateFn
				if (sig.startsWith("void CGEventPost")) return cgPostFn
				if (sig.startsWith("void CFRelease")) return cgReleaseFn
				return cgOtherFn
			},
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
			// Make CGEventCreate return a truthy ref so postMediaKeyEvent proceeds
			cgCreateFn.mockReturnValue(1n)
			cgCreateFn.mockClear()
			cgPostFn.mockClear()
			cgReleaseFn.mockClear()

			// RELEASE must not fire any CoreGraphics event calls
			keyboard.injectKey("audioplay", "RELEASE")
			expect(cgCreateFn).not.toHaveBeenCalled()
			expect(cgPostFn).not.toHaveBeenCalled()

			// HOLD must enter postMediaKeyEvent: allocates 2 events, posts 2
			keyboard.injectKey("audioplay", "HOLD")
			expect(cgCreateFn).toHaveBeenCalledTimes(2)
			expect(cgPostFn).toHaveBeenCalledTimes(2)
			cgCreateFn.mockClear()
			cgPostFn.mockClear()

			// Empty pos (tap) must also enter postMediaKeyEvent
			keyboard.injectKey("audioplay", "")
			expect(cgCreateFn).toHaveBeenCalledTimes(2)
			expect(cgPostFn).toHaveBeenCalledTimes(2)
		})

		it("does not post either event and releases the down ref when up allocation fails", () => {
			const keyboard = new MacKeyboard()
			const downRef = 42n // sentinel truthy value

			// First CGEventCreate (down) succeeds, second (up) fails
			cgCreateFn.mockReturnValueOnce(downRef).mockReturnValueOnce(null)
			cgPostFn.mockClear()
			cgReleaseFn.mockClear()

			keyboard.injectKey("audionext", "HOLD")

			// Neither event must have been posted
			expect(cgPostFn).not.toHaveBeenCalled()
			// The successfully allocated down ref must be released to avoid a leak
			expect(cgReleaseFn).toHaveBeenCalledTimes(1)
			expect(cgReleaseFn).toHaveBeenCalledWith(downRef)
		})
	})
})
