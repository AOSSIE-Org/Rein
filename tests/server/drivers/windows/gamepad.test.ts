import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { vigem } = vi.hoisted(() => ({ vigem: { fail: false } }))

vi.mock("@imxade/inject/windows", () => ({
	ViGEmClient: class {
		constructor() {
			if (vigem.fail) throw new Error("vigem_connect failed")
		}
		createXbox360Target() {
			return { update: vi.fn(), destroy: vi.fn() }
		}
		destroy() {}
	},
}))

import { WindowsGamepad } from "@/server/drivers/windows/gamepad.ts"

describe("WindowsGamepad availability", () => {
	beforeEach(() => {
		vigem.fail = false
		vi.spyOn(console, "log").mockImplementation(() => {})
		vi.spyOn(console, "warn").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("is unavailable when ViGEmClient fails to initialise", () => {
		vigem.fail = true
		const gamepad = new WindowsGamepad()
		expect(gamepad.isAvailable()).toBe(false)
	})

	it("is available when the virtual controller is created", () => {
		const gamepad = new WindowsGamepad()
		expect(gamepad.isAvailable()).toBe(true)
	})

	it("becomes unavailable after destroy()", () => {
		const gamepad = new WindowsGamepad()
		gamepad.destroy()
		expect(gamepad.isAvailable()).toBe(false)
	})
})
