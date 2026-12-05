import os from "node:os"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	clearInputInjectorProbeCache,
	probeInputInjector,
} from "@/server/InputHandler.ts"
import type { MacInputInjector } from "@/server/drivers/mac/index.ts"

const state = vi.hoisted(() => ({
	trusted: true as boolean | null,
	gamepadError: null as string | null,
	needsInputMonitoring: false,
	created: 0,
}))

vi.mock("@/server/drivers/mac/accessibility.ts", () => ({
	isAccessibilityTrusted: () => state.trusted,
}))
vi.mock("@/server/drivers/mac/gamepad.ts", () => ({
	MacGamepad: class {
		initError = state.gamepadError
		needsInputMonitoring = state.needsInputMonitoring
		constructor() {
			state.created++
		}
		isAvailable() {
			return state.gamepadError === null
		}
		destroy() {}
	},
}))
vi.mock("@/server/drivers/mac/keyboard.ts", () => ({
	MacKeyboard: class {},
}))
vi.mock("@/server/drivers/mac/touch.ts", () => ({
	MacTouch: class {
		releaseAll() {}
	},
}))
vi.mock("@imxade/inject/mac", () => ({
	postMouseEvent: vi.fn(),
	postScrollEvent: vi.fn(),
}))

let driver: { MacInputInjector: typeof MacInputInjector }

function denyInputMonitoring() {
	state.gamepadError = "Input Monitoring permission required"
	state.needsInputMonitoring = true
}

const probe = (forceRefresh = false) =>
	probeInputInjector(forceRefresh, () => driver)

describe("probeInputInjector on macOS", () => {
	beforeEach(async () => {
		Object.assign(state, {
			trusted: true,
			gamepadError: null,
			needsInputMonitoring: false,
			created: 0,
		})
		vi.spyOn(os, "platform").mockReturnValue("darwin")
		// The driver refuses to load off macOS.
		vi.spyOn(process, "platform", "get").mockReturnValue("darwin")
		driver = await import("@/server/drivers/mac/index.ts")
		clearInputInjectorProbeCache()
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it("reports ok when every capability initializes", () => {
		expect(probe()).toEqual({ ok: true })
	})

	it("reports degraded, not failed, when only the gamepad fails", () => {
		denyInputMonitoring()

		const health = probe()

		expect(health).toMatchObject({ ok: true, degraded: true })
		expect(health.error).toBeUndefined()
		expect(health.warnings).toEqual([
			{
				capability: "gamepad",
				permission: "input-monitoring",
				message: expect.stringContaining("Input Monitoring"),
			},
		])
	})

	it("reports failure when Accessibility is missing", () => {
		state.trusted = false

		const health = probe()

		expect(health.ok).toBe(false)
		expect(health.error).toContain("Accessibility")
		expect(health.error).not.toContain("Input Monitoring")
	})

	it("names both permissions when both are missing", () => {
		state.trusted = false
		denyInputMonitoring()

		const health = probe()

		expect(health.ok).toBe(false)
		expect(health.warnings?.map((w) => w.permission)).toEqual([
			"accessibility",
			"input-monitoring",
		])
	})

	it("does not claim a failure when Accessibility cannot be checked", () => {
		state.trusted = null

		expect(probe()).toEqual({ ok: true })
	})

	it("caches for 10 seconds and honours forceRefresh and cache clearing", () => {
		vi.useFakeTimers()
		probe()
		denyInputMonitoring()

		vi.advanceTimersByTime(9_999)
		expect(probe().degraded).toBeUndefined()
		expect(state.created).toBe(1)

		expect(probe(true).degraded).toBe(true)
		expect(state.created).toBe(2)

		vi.advanceTimersByTime(10_000)
		probe()
		expect(state.created).toBe(3)

		clearInputInjectorProbeCache()
		probe()
		expect(state.created).toBe(4)
	})
})
