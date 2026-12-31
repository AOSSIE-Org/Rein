import { describe, expect, it } from "vitest"
import { AutoQualityController } from "@/server/gstreamer/autoQuality.ts"

// Monotonic cumulative counters; each call returns the loss-rate delta since the previous sample.
function feed(
	controller: AutoQualityController,
	samples: Array<[lost: number, received: number, now: number]>,
) {
	return samples.map(([packetsLost, packetsReceived, now]) =>
		controller.sample({ packetsLost, packetsReceived, now }),
	)
}

describe("AutoQualityController", () => {
	it("uses cumulative deltas, warms up, and holds before downgrading", () => {
		const controller = new AutoQualityController({ initial: "quality" })
		const results = feed(controller, [
			[0, 1000, 0], // baseline
			[100, 1900, 1000], // 10% loss, warmup
			[200, 2800, 2000], // 10% loss, candidate: intermediate
			[300, 3700, 12_000], // 10% loss, hold elapsed
		])
		expect(results[0]).toBeNull()
		expect(results[1]).toBeNull()
		expect(results[2]).toBeNull()
		expect(results[3]).toEqual({
			quality: "intermediate",
			reason: "packet loss 10.0% exceeded downgrade threshold",
		})
	})

	it("detects recent loss even after a long healthy history", () => {
		const controller = new AutoQualityController({ initial: "quality" })
		feed(controller, [
			[0, 0, 0],
			[0, 100_000, 1000], // 0% loss baseline history
			[0, 200_000, 2000], // 0% loss
		])
		const results = feed(controller, [
			[100, 200_900, 3000], // 10% loss, warmup
			[200, 201_800, 4000], // 10% loss, candidate
			[300, 202_700, 15_000], // 10% loss, hold elapsed
		])
		expect(results[2]?.quality).toBe("intermediate")
	})

	it("does not downgrade forever on historical loss once traffic recovers", () => {
		const controller = new AutoQualityController({ initial: "intermediate" })
		feed(controller, [
			[0, 0, 0],
			[100, 900, 1000], // 10% loss
			[200, 1800, 2000], // 10% loss, candidate: performance
		])
		const results = feed(controller, [
			[200, 10_800, 3000], // 0% loss -> clears candidate
			[200, 20_800, 20_000], // 0% loss, new upgrade candidate
			[200, 30_800, 40_000], // 20s < 30s upgrade hold
		])
		expect(results.every((r) => r === null)).toBe(true)
		expect(controller.current()).toBe("intermediate")
	})

	it("ignores snapshots without packet progress", () => {
		const controller = new AutoQualityController({ initial: "quality" })
		const results = feed(controller, [
			[0, 0, 0], // baseline
			[0, 0, 1000], // no progress
			[0, 0, 20_000], // no progress; must not advance warmup or trigger upgrade
		])
		expect(results.every((r) => r === null)).toBe(true)
		expect(controller.current()).toBe("quality")
	})

	it("cancels a pending downgrade when a brief spike ends", () => {
		const controller = new AutoQualityController({ initial: "quality" })
		const results = feed(controller, [
			[0, 1000, 0], // baseline
			[200, 1800, 1000], // 20% loss, warmup
			[400, 2600, 2000], // 20% loss, downgrade candidate at 2s
			[400, 21_600, 3000], // 0% loss, clears candidate
			[2200, 22_600, 13_000], // renewed loss must start a fresh hold
		])
		expect(results[3]).toBeNull()
		expect(results[4]).toBeNull()
		expect(controller.current()).toBe("quality")
	})

	it("upgrades only after a longer healthy hold", () => {
		const controller = new AutoQualityController({ initial: "performance" })
		const results = feed(controller, [
			[0, 1000, 0], // baseline
			[0, 2000, 1000], // 0% loss, warmup
			[0, 10_000, 20_000], // 0% loss, upgrade candidate at 20s
			[0, 20_000, 40_000], // 20s < 30s hold
			[0, 30_000, 51_000], // 31s >= 30s hold
		])
		expect(results[3]).toBeNull()
		expect(results[4]?.quality).toBe("intermediate")
	})

	it("treats late-packet loss decreases and negative loss as valid progress", () => {
		const controller = new AutoQualityController({ initial: "performance" })
		const results = feed(controller, [
			[0, 1000, 0], // baseline
			[0, 2000, 1000], // 0% loss, warmup
			[-5, 10_000, 20_000], // negative cumulative loss, 0% delta -> candidate upgrade
			[-12, 20_000, 40_000], // packetsLost decreased again; hold must continue
			[-12, 30_000, 51_000], // hold elapsed
		])
		expect(results[3]).toBeNull()
		expect(results[4]?.quality).toBe("intermediate")
	})

	it("resets counters and candidate state", () => {
		const controller = new AutoQualityController({ initial: "quality" })
		feed(controller, [
			[0, 1000, 0],
			[100, 1900, 1000], // 10% loss, warmup
			[200, 2800, 2000], // candidate: intermediate since 2000
		])
		controller.reset("quality")
		const results = feed(controller, [
			[0, 1000, 3000], // new baseline
			[100, 1900, 5000], // warmup
			[200, 2800, 7000], // new candidate at 7000
			[300, 3700, 12_500], // 5.5s since new candidate, below 10s hold
		])
		expect(results.every((r) => r === null)).toBe(true)
		expect(controller.current()).toBe("quality")
	})
})
