import { describe, expect, it } from "vitest"
import {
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

	it("does not slow down movement at ACCEL_THRESHOLD", () => {
		const res = applyMotion(ACCEL_THRESHOLD, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.5,
		})
		expect(res.ax).toBeCloseTo(ACCEL_THRESHOLD, 6)
		expect(res.ay).toBeCloseTo(0, 6)
	})

	it("matches exponent 1.2 at default strength (0.5)", () => {
		const res = applyMotion(10, 0, {
			...DEFAULT_CONFIG,
			sensitivity: 1,
			acceleration: true,
			accelerationStrength: 0.5,
		})
		expect(res.ax).toBeCloseTo(10 ** 1.2, 6)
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
		expect(mag(low)).toBeGreaterThan(Math.hypot(10, 10))
		expect(mag(mid)).toBeGreaterThan(mag(low))
		expect(mag(high)).toBeGreaterThan(mag(mid))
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
