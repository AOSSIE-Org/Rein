import { describe, expect, it } from "vitest"
import { describeGamepadHealth } from "@/server/InputHandler.ts"
import type { PlatformInjector } from "@/server/types.ts"

function injectorWith(available?: boolean): PlatformInjector {
	if (available === undefined) return {} as PlatformInjector
	return { isGamepadAvailable: () => available } as unknown as PlatformInjector
}

describe("describeGamepadHealth", () => {
	it("returns undefined when the injector has no gamepad support", () => {
		expect(describeGamepadHealth("win32", injectorWith())).toBeUndefined()
	})

	it("reports ok when the gamepad is available", () => {
		expect(describeGamepadHealth("win32", injectorWith(true))).toEqual({
			ok: true,
		})
		expect(describeGamepadHealth("linux", injectorWith(true))).toEqual({
			ok: true,
		})
	})

	it("names the ViGEmBus driver when the Windows gamepad is unavailable", () => {
		const health = describeGamepadHealth("win32", injectorWith(false))
		expect(health?.ok).toBe(false)
		expect(health?.error).toContain("ViGEmBus")
	})

	it("names /dev/uinput when the Linux gamepad is unavailable", () => {
		const health = describeGamepadHealth("linux", injectorWith(false))
		expect(health?.ok).toBe(false)
		expect(health?.error).toContain("/dev/uinput")
	})
})
