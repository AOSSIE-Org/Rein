import { SHIFTED_CHARS } from "./keyMap.ts"
import type { InputConfig } from "../types.ts"
import { ACCEL_THRESHOLD, ACCEL_FACTOR, ACCEL_EXPONENT } from "../constants.ts"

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

	const acc = mag ** ACCEL_EXPONENT * ACCEL_FACTOR
	const ratio = acc / mag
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

/**
 * Resolve combo keys to codes, holding Shift for symbols that need it
 * (e.g. "+" becomes Shift and "=") unless the combo already includes Shift.
 * Keys the map knows directly are used as they are, and letters ignore case.
 */
export function resolveComboCodes(
	keys: string[],
	map: Record<string, number>,
): { codes: number[]; unknown: string[] } {
	const codes: number[] = []
	const unknown: string[] = []
	let shiftHeld = keys.some((k) =>
		["shift", "leftshift", "rightshift"].includes(k.toLowerCase()),
	)
	for (const key of keys) {
		const { code, shifted } = resolveChar(key.toLowerCase(), map)
		if (code === undefined) {
			unknown.push(key)
			continue
		}
		if (shifted && !shiftHeld) {
			codes.push(map.shift)
			shiftHeld = true
		}
		codes.push(code)
	}
	return { codes, unknown }
}
