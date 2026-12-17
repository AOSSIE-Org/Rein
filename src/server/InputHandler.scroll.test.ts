import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InputHandler } from "./InputHandler.ts"
import { DEFAULT_CONFIG } from "./constants.ts"
import type { InputConfig, PlatformInjector } from "./types.ts"

// Force the stub injector so these tests never touch real input devices.
vi.mock("node:os", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:os")>()
	return { ...real, default: { ...real, platform: () => "other" } }
})

/**
 * Fake injector that records all calls to injectMouseWheel.
 * Does NOT apply invertScroll (the real drivers do that, but we test
 * InputHandler logic here, not driver behavior).
 */
function setup() {
	const handler = new InputHandler({}, 0)
	const config: InputConfig = { ...DEFAULT_CONFIG }
	const wheelCalls: Array<{ dx: number; dy: number }> = []

	const injector: PlatformInjector = {
		updateConfig: (c: Partial<InputConfig>) => {
			Object.assign(config, c)
		},
		injectMouseMove: () => {},
		injectMouseAbsolute: () => {},
		injectMouseButton: () => {},
		injectMouseWheel: (dx: number, dy: number) => {
			wheelCalls.push({ dx, dy })
		},
		injectKey: () => {},
		injectCombo: () => {},
		injectText: () => {},
		injectTouch: () => {},
		injectGamepadButton: () => {},
		injectGamepadAxis: () => {},
		destroy: () => {},
	}
	;(handler as unknown as { injector: PlatformInjector }).injector = injector

	const scroll = (dx: number, dy: number) =>
		handler.handleMessage({ type: "scroll", dx, dy })
	const zoom = (delta: number) => handler.handleMessage({ type: "zoom", delta })

	return { handler, wheelCalls, scroll, zoom }
}

describe("InputHandler scroll pixel-to-step conversion", () => {
	it("converts 100 pixels down to 1 wheel step", async () => {
		const { wheelCalls, scroll } = setup()

		await scroll(0, 100)

		expect(wheelCalls).toEqual([{ dx: 0, dy: 1 }])
	})

	it("converts -100 pixels to -1 wheel step (scroll up)", async () => {
		const { wheelCalls, scroll } = setup()

		await scroll(0, -100)

		expect(wheelCalls).toEqual([{ dx: 0, dy: -1 }])
	})

	it("converts 100 pixels horizontal to 1 step", async () => {
		const { wheelCalls, scroll } = setup()

		await scroll(100, 0)

		expect(wheelCalls).toEqual([{ dx: 1, dy: 0 }])
	})

	it("handles both dx and dy together", async () => {
		const { wheelCalls, scroll } = setup()

		await scroll(100, 100)

		expect(wheelCalls).toEqual([{ dx: 1, dy: 1 }])
	})

	it("does not call injectMouseWheel when pixels are below the step threshold", async () => {
		const { wheelCalls, scroll } = setup()

		await scroll(0, 50)

		expect(wheelCalls).toEqual([])
	})

	it("accumulates small events: 30 events of 10 pixels give 3 steps total", async () => {
		const { wheelCalls, scroll } = setup()

		for (let i = 0; i < 30; i++) {
			await scroll(0, 10)
		}

		const totalSteps = wheelCalls.reduce((sum, call) => sum + call.dy, 0)
		expect(totalSteps).toBe(3)
	})

	it("accumulates precisely: 10 events of 10 pixels give exactly 1 step", async () => {
		const { wheelCalls, scroll } = setup()

		for (let i = 0; i < 10; i++) {
			await scroll(0, 10)
		}

		const totalSteps = wheelCalls.reduce((sum, call) => sum + call.dy, 0)
		expect(totalSteps).toBe(1)
	})

	it("converts 200 pixels to 2 steps", async () => {
		const { wheelCalls, scroll } = setup()

		await scroll(0, 200)

		expect(wheelCalls).toEqual([{ dx: 0, dy: 2 }])
	})

	it("clamps 20000 pixels to MAX_COORD (2000) first, then gives 20 steps", async () => {
		const { wheelCalls, scroll } = setup()

		// sanitizeMessage clamps msg.dy to 2000 before the scroll case runs
		await scroll(0, 20000)

		expect(wheelCalls).toEqual([{ dx: 0, dy: 20 }])
	})

	it("keeps remainder per axis (x and y do not mix)", async () => {
		const { wheelCalls, scroll } = setup()

		// 50 px on x, 50 px on y: neither reaches 100, so no call yet
		await scroll(50, 50)
		expect(wheelCalls).toEqual([])

		// Another 50 px on x only: x now has 100 total, y still 50
		await scroll(50, 0)
		expect(wheelCalls).toEqual([{ dx: 1, dy: 0 }])

		// Another 50 px on y: y now reaches 100
		await scroll(0, 50)
		expect(wheelCalls).toEqual([{ dx: 1, dy: 0 }, { dx: 0, dy: 1 }])
	})

	it("does not apply invertScroll in InputHandler (drivers handle that)", async () => {
		const { handler, wheelCalls, scroll } = setup()

		handler.updateConfig({ invertScroll: true })
		await scroll(0, 100)

		// InputHandler should still call injectMouseWheel(0, 1); the driver inverts it.
		expect(wheelCalls).toEqual([{ dx: 0, dy: 1 }])
	})
})

describe("InputHandler zoom still works (regression check)", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("still calls injectMouseWheel for zoom with the pinch delta (not pixels)", async () => {
		const { wheelCalls, zoom } = setup()

		// A pinch delta of 8 becomes 8 * 0.5 = 4 wheel steps, negated for zoom in
		await zoom(8)

		// Zoom calls injectMouseWheel(0, wheel) where wheel = -4
		expect(wheelCalls).toEqual([{ dx: 0, dy: -4 }])
	})

	it("zoom accumulates small deltas", async () => {
		const { wheelCalls, zoom } = setup()

		for (let i = 0; i < 10; i++) {
			vi.advanceTimersByTime(16)
			await zoom(0.8)
		}

		const totalSteps = wheelCalls.reduce((sum, call) => sum + call.dy, 0)
		// 10 * 0.8 * 0.5 = 4 steps, negated for zoom in
		expect(totalSteps).toBe(-4)
	})
})
