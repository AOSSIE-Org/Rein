import { getAuthHeaders } from "./authHeaders"
import { getLocalStorageItem } from "./safeLocalStorage"

export interface ClientInputConfig {
	sensitivity: number
	scrollSensitivity: number
	invertScroll: boolean
}

/** Reads the input settings saved on this device. */
export function readClientInputConfig(): ClientInputConfig {
	const saved = getLocalStorageItem("rein_sensitivity")
	const parsed = saved ? Number.parseFloat(saved) : Number.NaN
	const savedScroll = getLocalStorageItem("rein_scroll_sensitivity")
	const parsedScroll = savedScroll ? Number.parseFloat(savedScroll) : Number.NaN
	return {
		sensitivity: Number.isFinite(parsed) ? parsed : 1.0,
		scrollSensitivity: Number.isFinite(parsedScroll) ? parsedScroll : 1.0,
		invertScroll: getLocalStorageItem("rein_invert") === "true",
	}
}

/** Without a sessionId the server applies the settings to every session. */
export async function sendClientInputConfig(
	authToken: string | null | undefined,
	config: ClientInputConfig,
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
