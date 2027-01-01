import { SHIFTED_CHARS } from "./keyMap.ts"
import type { InputConfig } from "../types.ts"
import {
	ACCEL_THRESHOLD,
	ACCEL_FACTOR,
	ACCEL_EXPONENT_SCALE,
	DEFAULT_ACCELERATION_STRENGTH,
	MIN_ACCELERATION_STRENGTH,
	MAX_ACCELERATION_STRENGTH,
} from "../constants.ts"

export function applyMotion(
	dx: number,
	dy: number,
	config: InputConfig,
): { ax: number; ay: number } {
	const sdx = dx * config.sensitivity
	const sdy = dy * config.sensitivity

	if (!config.acceleration) return { ax: sdx, ay: sdy }

	const mag = Math.sqrt(sdx * sdx + sdy * sdy)
	if (mag < ACCEL_THRESHOLD) return { ax: sdx, ay: sdy }

	const strength = Math.min(
		MAX_ACCELERATION_STRENGTH,
		Math.max(MIN_ACCELERATION_STRENGTH, config.accelerationStrength),
	)
	const factor =
		strength < DEFAULT_ACCELERATION_STRENGTH
			? 1 - (1 - ACCEL_FACTOR) * (strength / DEFAULT_ACCELERATION_STRENGTH)
			: ACCEL_FACTOR
	const exponent = 1 + strength * ACCEL_EXPONENT_SCALE
	// Blend from 1.0 at 0% (matches acceleration off) to ACCEL_FACTOR (0.8) at default strength (50%).
	const ratio = factor * (mag / ACCEL_THRESHOLD) ** (exponent - 1)
	return { ax: sdx * ratio, ay: sdy * ratio }
}

export function resolveChar(
	ch: string,
	map: Record<string, number>,
): { code?: number; shifted: boolean } {
	if (ch >= "A" && ch <= "Z") {
		return { code: map[ch.toLowerCase()], shifted: true }
	}
	const direct = map[ch]
	if (direct !== undefined) return { code: direct, shifted: false }
	const base = SHIFTED_CHARS[ch]
	if (base !== undefined) {
		return { code: map[base], shifted: true }
	}
	return { code: undefined, shifted: false }
}
