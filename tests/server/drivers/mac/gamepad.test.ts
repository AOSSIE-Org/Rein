import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Native koffi bindings are faked so these tests also run on non-macOS CI.
const mocks = vi.hoisted(() => ({
	createDevice: vi.fn<() => object | null>(),
	handleReport: vi.fn(() => 0),
	load: vi.fn(),
}))

vi.mock("koffi", () => ({ default: { load: mocks.load } }))

async function createGamepad() {
	const { MacGamepad } = await import("@/server/drivers/mac/gamepad.ts")
	return new MacGamepad()
}

describe("MacGamepad initialization state", () => {
	beforeEach(() => {
		vi.resetModules()
		vi.resetAllMocks()
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "log").mockImplementation(() => {})
		mocks.load.mockImplementation(() => ({
			func: (signature: string) => {
				if (signature.includes("IOHIDUserDeviceCreate(")) {
					return mocks.createDevice
				}
				if (signature.includes("IOHIDUserDeviceHandleReport")) {
					return mocks.handleReport
				}
				return () => ({})
			},
		}))
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("reports Input Monitoring when device creation returns null", async () => {
		mocks.createDevice.mockReturnValue(null)

		const gamepad = await createGamepad()

		expect(gamepad.isAvailable()).toBe(false)
		expect(gamepad.initError).toContain("Input Monitoring permission")
		expect(gamepad.needsInputMonitoring).toBe(true)
		gamepad.injectGamepadButton("a", true)
		gamepad.injectGamepadAxis("ls", 1, 1)
		expect(mocks.handleReport).not.toHaveBeenCalled()
	})

	it("is available with no error when device creation succeeds", async () => {
		mocks.createDevice.mockReturnValue({})

		const gamepad = await createGamepad()

		expect(gamepad.isAvailable()).toBe(true)
		expect(gamepad.initError).toBeNull()
		expect(gamepad.needsInputMonitoring).toBe(false)
		gamepad.injectGamepadButton("a", true)
		// One report on registration, one for the button.
		expect(mocks.handleReport).toHaveBeenCalledTimes(2)
	})

	it("does not blame a permission when the frameworks fail to load", async () => {
		mocks.load.mockImplementation(() => {
			throw new Error("no framework")
		})

		const gamepad = await createGamepad()

		expect(gamepad.isAvailable()).toBe(false)
		expect(gamepad.initError).toContain("Failed to load")
		expect(gamepad.needsInputMonitoring).toBe(false)
	})
})
