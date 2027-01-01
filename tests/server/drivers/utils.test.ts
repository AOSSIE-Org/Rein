import { describe, expect, it } from "vitest"
import {
	ACCEL_FACTOR,
	ACCEL_THRESHOLD,
	DEFAULT_CONFIG,
	MAX_ACCELERATION_STRENGTH,
	MIN_ACCELERATION_STRENGTH,
} from "@/server/constants.ts"
import { applyMotion } from "@/server/drivers/utils.ts"

describe("applyMotion", () => {
	it("returns linear scaled deltas when acceleration is disabled", () => {
		const res = applyMotion(10, -5, {
			...DEFAULT_CONFIG,
			sensitivity: 2,
			acceleration: false,
			accelerationStrength: MAX_ACCELERATION_STRENGTH,
		})
		expect(res).toEqual({ ax: 20, ay: -10 })
	})

	it("leaves deltas below ACCEL_THRESHOLD unaccelerated", () => {
		const res = applyMotion(0.5, 0.5, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: MAX_ACCELERATION_STRENGTH,
		})
		expect(res).toEqual({ ax: 0.5, ay: 0.5 })
	})

	it("matches acceleration off exactly at 0% strength", () => {
		const inputs: Array<[number, number]> = [
			[0.5, 0.5],
			[ACCEL_THRESHOLD, 0],
			[10, -5],
			[50, 20],
		]
		for (const [dx, dy] of inputs) {
			const off = applyMotion(dx, dy, {
				...DEFAULT_CONFIG,
				sensitivity: 1,
				acceleration: false,
				accelerationStrength: 0,
			})
			const zero = applyMotion(dx, dy, {
				...DEFAULT_CONFIG,
				sensitivity: 1,
				acceleration: true,
				accelerationStrength: 0,
			})
			expect(zero.ax).toBeCloseTo(off.ax, 6)
			expect(zero.ay).toBeCloseTo(off.ay, 6)
		}
	})

	it("blends the slowdown factor smoothly from 1.0 at 0% to 0.8 at 50%", () => {
		const res = applyMotion(ACCEL_THRESHOLD, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.25,
		})
		expect(res.ax).toBeCloseTo(0.9, 6)
		expect(res.ay).toBeCloseTo(0, 6)
	})

	it("scales slow movement at ACCEL_THRESHOLD down to the 0.8x lower limit", () => {
		const res = applyMotion(ACCEL_THRESHOLD, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.5,
		})
		expect(res.ax).toBeCloseTo(ACCEL_THRESHOLD * ACCEL_FACTOR, 6)
		expect(res.ay).toBeCloseTo(0, 6)
	})

	it("matches the original 0.8 * mag^1.2 curve at default strength (0.5)", () => {
		const res = applyMotion(10, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.5,
		})
		expect(res.ax).toBeCloseTo(10 ** 1.2 * ACCEL_FACTOR, 6)
		expect(res.ay).toBeCloseTo(0, 6)
	})

	it("strictly increases output magnitude with accelerationStrength", () => {
		const low = applyMotion(10, 10, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: MIN_ACCELERATION_STRENGTH,
		})
		const mid = applyMotion(10, 10, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.5,
		})
		const high = applyMotion(10, 10, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: MAX_ACCELERATION_STRENGTH,
		})

		const mag = (p: { ax: number; ay: number }) => Math.hypot(p.ax, p.ay)
		expect(mag(low)).toBeCloseTo(Math.hypot(10, 10), 6)
		expect(mag(mid)).toBeGreaterThan(mag(low))
		expect(mag(high)).toBeGreaterThan(mag(mid))
	})

	it("preserves signs and vector direction while increasing magnitude for signed unequal deltas", () => {
		const dx = -10
		const dy = 5
		const res = applyMotion(dx, dy, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.5,
		})

		expect(res.ax).toBeLessThan(0)
		expect(res.ay).toBeGreaterThan(0)
		expect(res.ax / res.ay).toBeCloseTo(dx / dy, 6)
		expect(Math.hypot(res.ax, res.ay)).toBeGreaterThan(Math.hypot(dx, dy))
	})

	it("clamps out-of-range accelerationStrength to configured bounds", () => {
		const below = applyMotion(10, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: -5,
		})
		const min = applyMotion(10, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: MIN_ACCELERATION_STRENGTH,
		})
		const above = applyMotion(10, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 99,
		})
		const max = applyMotion(10, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: MAX_ACCELERATION_STRENGTH,
		})

		expect(below).toEqual(min)
		expect(above).toEqual(max)
	})
})
