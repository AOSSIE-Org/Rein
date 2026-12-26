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

const SHIFT_KEYS = ["shift", "leftshift", "rightshift"]

/**
 * Resolve combo keys to codes, in press order. Symbols that need Shift
 * (e.g. "+" on the "=" key) get it pressed before them, and Shift is only
 * pressed once however it ends up in the combo. Letters ignore case.
 */
export function resolveComboCodes(
	keys: string[],
	map: Record<string, number>,
): { codes: number[]; unknown: string[] } {
	const codes: number[] = []
	const unknown: string[] = []
	let shiftHeld = false
	for (const key of keys) {
		const name = key.toLowerCase()
		// Own properties only, so a key like "constructor" stays unknown
		const base = Object.hasOwn(SHIFTED_CHARS, name)
			? SHIFTED_CHARS[name]
			: undefined
		const mapKey = Object.hasOwn(map, name) ? name : base
		const code = mapKey === undefined ? undefined : map[mapKey]
		if (code === undefined) {
			unknown.push(key)
			continue
		}
		if (SHIFT_KEYS.includes(name)) {
			if (shiftHeld) continue
			shiftHeld = true
		} else if (base !== undefined && !shiftHeld) {
			codes.push(map.shift)
			shiftHeld = true
		}
		codes.push(code)
	}
	return { codes, unknown }
}
