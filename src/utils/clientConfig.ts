import { getAuthHeaders } from "./authHeaders"
import { getLocalStorageItem } from "./safeLocalStorage"

export const MIN_ACCELERATION_STRENGTH = 0
export const MAX_ACCELERATION_STRENGTH = 1.0
export const DEFAULT_ACCELERATION_STRENGTH = 0.5

export interface ClientInputConfig {
	sensitivity: number
	invertScroll: boolean
	acceleration: boolean
	accelerationStrength: number
}

/** Reads the input settings saved on this device. */
export function readClientInputConfig(): ClientInputConfig {
	const saved = getLocalStorageItem("rein_sensitivity")
	const parsed = saved ? Number.parseFloat(saved) : Number.NaN
	const savedStrength = getLocalStorageItem("rein_acceleration_strength")
	const parsedStrength = savedStrength
		? Number.parseFloat(savedStrength)
		: Number.NaN
	const accelerationStrength =
		Number.isFinite(parsedStrength) &&
		parsedStrength >= MIN_ACCELERATION_STRENGTH &&
		parsedStrength <= MAX_ACCELERATION_STRENGTH
			? parsedStrength
			: DEFAULT_ACCELERATION_STRENGTH
	return {
		sensitivity: Number.isFinite(parsed) ? parsed : 1.0,
		invertScroll: getLocalStorageItem("rein_invert") === "true",
		acceleration: getLocalStorageItem("rein_acceleration") !== "false",
		accelerationStrength,
	}
}

/** Without a sessionId the server applies the settings to every session. */
export async function sendClientInputConfig(
	authToken: string | null | undefined,
	config: Partial<ClientInputConfig>,
	sessionId?: string,
): Promise<void> {
	const res = await fetch("/api/config", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...getAuthHeaders(authToken ?? undefined),
		},
		redirect: "error",
		body: JSON.stringify(sessionId ? { ...config, sessionId } : config),
	})
	const data = (await res.json()) as { ok?: boolean; error?: string }
	if (!data.ok) {
		throw new Error(data.error ?? `Config update failed: ${res.status}`)
	}
}
