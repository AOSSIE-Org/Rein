import { isKnownToken } from "../tokenStore.ts"
import type { IncomingMessage, ServerResponse } from "node:http"
import {
	isAllowedHost,
	isLoopbackAddress,
	isSameOrigin,
} from "../../utils/net.ts"
import {
	MAX_ACCELERATION_STRENGTH,
	MAX_SCREEN_DIMENSION,
	MAX_SENSITIVITY,
	MIN_ACCELERATION_STRENGTH,
	MIN_SCREEN_DIMENSION,
	MIN_SENSITIVITY,
} from "../constants.ts"
import type { InputConfig } from "../types.ts"

const MAX_BODY_BYTES = 1024 * 1024 // 1 MB

export class PayloadTooLargeError extends Error {
	constructor() {
		super("Payload too large")
		this.name = "PayloadTooLargeError"
	}
}

export function parseJsonBody<T = unknown>(req: IncomingMessage): Promise<T> {
	return new Promise((resolve, reject) => {
		const declared = Number(req.headers?.["content-length"])
		if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
			// Drain without destroying so the caller can still write 413.
			req.resume()
			reject(new PayloadTooLargeError())
			return
		}

		// Collect raw bytes and decode once: decoding chunk by chunk breaks
		// multi-byte UTF-8 characters that straddle a chunk boundary.
		const chunks: Buffer[] = []
		let size = 0
		let settled = false

		const fail = (err: Error) => {
			if (settled) return
			settled = true
			chunks.length = 0
			reject(err)
		}

		req.on("data", (chunk: Buffer) => {
			if (settled) return
			size += chunk.length
			if (size > MAX_BODY_BYTES) {
				// Drop the buffer and keep consuming so the socket stays writable.
				fail(new PayloadTooLargeError())
				return
			}
			chunks.push(chunk)
		})
		req.on("end", () => {
			if (settled) return
			settled = true
			try {
				const body = Buffer.concat(chunks).toString("utf-8")
				if (!body) {
					resolve({} as T)
					return
				}
				const parsed: unknown = JSON.parse(body)
				// Callers read fields off the body, so a valid JSON value like
				// `null` or `[]` must be rejected here instead of throwing later.
				if (
					typeof parsed !== "object" ||
					parsed === null ||
					Array.isArray(parsed)
				) {
					reject(new Error("Request body must be a JSON object"))
					return
				}
				resolve(parsed as T)
			} catch (err) {
				reject(err instanceof Error ? err : new Error(String(err)))
			}
		})
		req.on("error", (err: Error) => {
			fail(err)
		})
	})
}

export function json(res: ServerResponse, status: number, body: unknown): void {
	const payload = JSON.stringify(body)
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(payload),
	})
	res.end(payload)
}

export function parseRequestUrl(req: IncomingMessage): URL | null {
	try {
		return new URL(req.url ?? "", "http://localhost")
	} catch {
		return null
	}
}

/** Writes 413 when `err` is a body-size failure. Returns false for every other error. */
export function respondIfPayloadTooLarge(
	res: ServerResponse,
	err: unknown,
): boolean {
	if (!(err instanceof PayloadTooLargeError)) return false
	json(res, 413, { error: "Payload too large" })
	return true
}

/**
 * Enforces the request's trust boundary before any auth decision:
 *  - the `Host` must name this machine (blocks DNS-rebinding), and
 *  - a browser `Origin`, if present, must be same-origin (blocks CSRF).
 *
 * This runs ahead of the loopback/token check in `requireAuth` and at the top of
 * the WebRTC signaling handlers, so a cross-site page cannot use the loopback
 * trust of a browser running on the host to drive the API. Returns false and
 * writes a 403 when the request is rejected.
 */
export function enforceOriginAndHost(
	req: IncomingMessage,
	res: ServerResponse,
): boolean {
	const host = req.headers.host
	// A present Host that doesn't name this machine is a DNS-rebinding attempt.
	// A missing Host can't come from a browser (they always send one), so it
	// falls through to the loopback/token check and keeps non-browser clients
	// working — this is not a vector for CSRF or rebinding.
	if (host && !isAllowedHost(host)) {
		json(res, 403, { error: "Host not allowed" })
		return false
	}
	if (!isSameOrigin(req.headers.origin, host)) {
		json(res, 403, { error: "Cross-origin request blocked" })
		return false
	}
	return true
}

/** Returns true when the caller is authorized (local or valid bearer token). */
export function requireAuth(
	req: IncomingMessage,
	res: ServerResponse,
): boolean {
	if (!enforceOriginAndHost(req, res)) return false

	const addr = req.socket.remoteAddress
	if (isLoopbackAddress(addr)) return true

	const authHeader = req.headers.authorization ?? ""
	let token = authHeader.startsWith("Bearer ")
		? authHeader.slice(7).trim()
		: null

	if (!token) {
		// The base is a placeholder: a missing or malformed Host header must not
		// make URL parsing throw.
		try {
			token = new URL(req.url ?? "", "http://localhost").searchParams.get(
				"token",
			)
		} catch {
			token = null
		}
	}

	if (!token || !isKnownToken(token)) {
		json(res, 401, { error: "Unauthorized" })
		return false
	}
	return true
}

const BOOLEAN_INPUT_KEYS = ["invertScroll", "acceleration"] as const
const SCREEN_DIMENSION_KEYS = ["screenWidth", "screenHeight"] as const

export type ParseInputConfigResult =
	| { ok: true; config: Partial<InputConfig> }
	| { ok: false; error: string }

/**
 * Validates and whitelists runtime InputConfig fields from an untrusted
 * request body, dropping unknown keys and rejecting mistyped or out-of-range values.
 */
export function parseInputConfig(
	raw: Record<string, unknown>,
): ParseInputConfigResult {
	const config: Partial<InputConfig> = {}

	if (Object.hasOwn(raw, "sensitivity") && raw.sensitivity !== undefined) {
		const val = raw.sensitivity
		if (
			typeof val !== "number" ||
			!Number.isFinite(val) ||
			val < MIN_SENSITIVITY ||
			val > MAX_SENSITIVITY
		) {
			return {
				ok: false,
				error: `Invalid sensitivity: must be a finite number between ${MIN_SENSITIVITY} and ${MAX_SENSITIVITY}`,
			}
		}
		config.sensitivity = val
	}

	if (
		Object.hasOwn(raw, "accelerationStrength") &&
		raw.accelerationStrength !== undefined
	) {
		const val = raw.accelerationStrength
		if (
			typeof val !== "number" ||
			!Number.isFinite(val) ||
			val < MIN_ACCELERATION_STRENGTH ||
			val > MAX_ACCELERATION_STRENGTH
		) {
			return {
				ok: false,
				error: `Invalid accelerationStrength: must be a finite number between ${MIN_ACCELERATION_STRENGTH} and ${MAX_ACCELERATION_STRENGTH}`,
			}
		}
		config.accelerationStrength = val
	}

	for (const key of BOOLEAN_INPUT_KEYS) {
		if (Object.hasOwn(raw, key) && raw[key] !== undefined) {
			const val = raw[key]
			if (typeof val !== "boolean") {
				return {
					ok: false,
					error: `Invalid ${key}: must be a boolean`,
				}
			}
			config[key] = val
		}
	}

	for (const key of SCREEN_DIMENSION_KEYS) {
		if (Object.hasOwn(raw, key) && raw[key] !== undefined) {
			const val = raw[key]
			if (
				typeof val !== "number" ||
				!Number.isInteger(val) ||
				val < MIN_SCREEN_DIMENSION ||
				val > MAX_SCREEN_DIMENSION
			) {
				return {
					ok: false,
					error: `Invalid ${key}: must be an integer between ${MIN_SCREEN_DIMENSION} and ${MAX_SCREEN_DIMENSION}`,
				}
			}
			config[key] = val
		}
	}

	return { ok: true, config }
}
