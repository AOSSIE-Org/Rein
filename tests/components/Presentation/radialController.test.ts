import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	RADIAL_DEFAULTS,
	createRadialController,
	hitTestArc,
	type ArcSlotMap,
	type RadialMetrics,
} from "../../../src/components/Presentation/radialController"

const METRICS: RadialMetrics = { centerX: 160, centerY: 160, widgetRadius: 150 }
const { holdDelayMs, repeatIntervalMs, centerZoneRatio, hapticMs } =
	RADIAL_DEFAULTS
const ARC_MID = METRICS.widgetRadius * ((centerZoneRatio + 1) / 2)

function createHarness(config?: {
	vibrationFeedback?: boolean
	audioFeedback?: boolean
}) {
	const westTrigger = vi.fn()
	const eastTrigger = vi.fn()
	const vibrate = vi.fn()
	const playSound = vi.fn()
	const slots: ArcSlotMap = {
		west: { id: "prev", label: "Prev", trigger: westTrigger },
		east: { id: "next", label: "Next", trigger: eastTrigger },
	}
	const controller = createRadialController({
		getSlots: () => slots,
		getMetrics: () => METRICS,
		onStateChange: vi.fn(),
		config,
		vibrate,
		playSound,
	})
	return { controller, westTrigger, eastTrigger, vibrate, playSound }
}

describe("radialController", () => {
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => vi.useRealTimers())

	it("hit-tests east/west outer arcs only", () => {
		expect(hitTestArc(0, 0, METRICS.widgetRadius)).toBeNull()
		expect(hitTestArc(ARC_MID, 0, METRICS.widgetRadius)).toBe("east")
		expect(hitTestArc(-ARC_MID, 0, METRICS.widgetRadius)).toBe("west")
		expect(
			hitTestArc(METRICS.widgetRadius + 10, 0, METRICS.widgetRadius),
		).toBeNull()
	})

	it("fires on press, repeats on hold, stops on release, and honors feedback toggles", () => {
		const h = createHarness({ vibrationFeedback: false, audioFeedback: true })
		const eastPress = {
			pointerId: 1,
			clientX: METRICS.centerX + ARC_MID,
			clientY: METRICS.centerY,
		}

		expect(h.controller.handlePointerDown(eastPress)).toBe(true)
		expect(h.eastTrigger).toHaveBeenCalledTimes(1)
		expect(h.vibrate).not.toHaveBeenCalled()
		expect(h.playSound).toHaveBeenCalledTimes(1)

		vi.advanceTimersByTime(holdDelayMs)
		expect(h.eastTrigger).toHaveBeenCalledTimes(2)
		vi.advanceTimersByTime(repeatIntervalMs)
		expect(h.eastTrigger).toHaveBeenCalledTimes(3)

		h.controller.handlePointerUp(eastPress)
		vi.advanceTimersByTime(repeatIntervalMs * 2)
		expect(h.eastTrigger).toHaveBeenCalledTimes(3)

		h.controller.setConfig({ vibrationFeedback: true, audioFeedback: false })
		h.controller.handlePointerDown(eastPress)
		expect(h.vibrate).toHaveBeenCalledWith(hapticMs)
		expect(h.playSound).toHaveBeenCalledTimes(3)

		h.controller.destroy()
	})
})
