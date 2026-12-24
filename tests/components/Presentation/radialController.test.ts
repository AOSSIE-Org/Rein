import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	RADIAL_DEFAULTS,
	createRadialController,
	hitTestArc,
	type ArcSlotMap,
	type RadialMetrics,
} from "../../../src/components/Presentation/radialController"

const METRICS: RadialMetrics = {
	centerX: 160,
	centerY: 160,
	widgetRadius: 150,
}

const { holdDelayMs, repeatIntervalMs, centerZoneRatio, hapticMs } =
	RADIAL_DEFAULTS
const ARC_MID_OFFSET = METRICS.widgetRadius * ((centerZoneRatio + 1) / 2)

function createHarness(config?: {
	vibrationFeedback?: boolean
	audioFeedback?: boolean
}) {
	const westTrigger = vi.fn()
	const eastTrigger = vi.fn()
	const onStateChange = vi.fn()
	const vibrate = vi.fn()
	const playSound = vi.fn()

	const slots: ArcSlotMap = {
		west: { id: "prev", label: "Prev", trigger: westTrigger },
		east: { id: "next", label: "Next", trigger: eastTrigger },
	}

	const controller = createRadialController({
		getSlots: () => slots,
		getMetrics: () => METRICS,
		onStateChange,
		config,
		vibrate,
		playSound,
	})

	return {
		controller,
		westTrigger,
		eastTrigger,
		onStateChange,
		vibrate,
		playSound,
	}
}

describe("hitTestArc", () => {
	it("maps only outer east/west arcs and returns null for center or outside", () => {
		const insideCenter = METRICS.widgetRadius * (centerZoneRatio * 0.8)
		expect(hitTestArc(0, 0, METRICS.widgetRadius)).toBeNull()
		expect(hitTestArc(insideCenter, 0, METRICS.widgetRadius)).toBeNull()
		expect(hitTestArc(ARC_MID_OFFSET, 0, METRICS.widgetRadius)).toBe("east")
		expect(hitTestArc(-ARC_MID_OFFSET, 0, METRICS.widgetRadius)).toBe("west")
		expect(
			hitTestArc(METRICS.widgetRadius + 10, 0, METRICS.widgetRadius),
		).toBeNull()
		expect(hitTestArc(10, 10, 0)).toBeNull()
	})
})

describe("createRadialController (outer arcs)", () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("fires arc immediately, vibrates, and repeats on hold", () => {
		const h = createHarness()
		expect(
			h.controller.handlePointerDown({
				pointerId: 1,
				clientX: METRICS.centerX + ARC_MID_OFFSET,
				clientY: METRICS.centerY,
			}),
		).toBe(true)
		expect(h.controller.getState()).toEqual({
			state: "ARC_PRESSED",
			activeSlot: "east",
		})
		expect(h.eastTrigger).toHaveBeenCalledTimes(1)
		expect(h.vibrate).toHaveBeenCalledWith(hapticMs)

		vi.advanceTimersByTime(holdDelayMs - 1)
		expect(h.eastTrigger).toHaveBeenCalledTimes(1)

		vi.advanceTimersByTime(1)
		expect(h.eastTrigger).toHaveBeenCalledTimes(2)
		expect(h.vibrate).toHaveBeenCalledTimes(2)

		vi.advanceTimersByTime(repeatIntervalMs)
		expect(h.eastTrigger).toHaveBeenCalledTimes(3)
		expect(h.vibrate).toHaveBeenCalledTimes(3)

		h.controller.handlePointerUp({
			pointerId: 1,
			clientX: METRICS.centerX + ARC_MID_OFFSET,
			clientY: METRICS.centerY,
		})
		expect(h.controller.getState()).toEqual({ state: "IDLE", activeSlot: null })

		vi.advanceTimersByTime(repeatIntervalMs * 3)
		expect(h.eastTrigger).toHaveBeenCalledTimes(3)
	})

	it("enforces single-pointer lock across arcs", () => {
		const h = createHarness()
		h.controller.handlePointerDown({
			pointerId: 1,
			clientX: METRICS.centerX + ARC_MID_OFFSET,
			clientY: METRICS.centerY,
		})
		expect(
			h.controller.handlePointerDown({
				pointerId: 2,
				clientX: METRICS.centerX - ARC_MID_OFFSET,
				clientY: METRICS.centerY,
			}),
		).toBe(false)
		expect(h.westTrigger).not.toHaveBeenCalled()
	})

	it("cleans up timers on destroy()", () => {
		const h = createHarness()
		h.controller.handlePointerDown({
			pointerId: 1,
			clientX: METRICS.centerX + ARC_MID_OFFSET,
			clientY: METRICS.centerY,
		})
		h.controller.destroy()
		vi.advanceTimersByTime(holdDelayMs + repeatIntervalMs * 3)
		expect(h.eastTrigger).toHaveBeenCalledTimes(1)
		expect(h.controller.getState()).toEqual({ state: "IDLE", activeSlot: null })
	})

	it("toggles vibration and sound independently without fallback", () => {
		const h = createHarness({
			vibrationFeedback: false,
			audioFeedback: true,
		})
		const press = {
			pointerId: 1,
			clientX: METRICS.centerX + ARC_MID_OFFSET,
			clientY: METRICS.centerY,
		}

		h.controller.handlePointerDown(press)
		expect(h.vibrate).not.toHaveBeenCalled()
		expect(h.playSound).toHaveBeenCalledTimes(1)

		h.controller.handlePointerUp(press)
		h.controller.setConfig({ vibrationFeedback: true, audioFeedback: false })

		h.controller.handlePointerDown(press)
		expect(h.vibrate).toHaveBeenCalledWith(hapticMs)
		expect(h.playSound).toHaveBeenCalledTimes(1)
	})
})
