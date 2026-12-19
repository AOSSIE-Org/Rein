import { isKnownToken } from "../tokenStore.ts"
import type { IncomingMessage, ServerResponse } from "node:http"
import { isLoopbackAddress } from "../../utils/net.ts"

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

const LOCAL_HOSTNAMES = new Set([
	"localhost",
	"127.0.0.1",
	"[::1]",
	"::1",
	"[::ffff:127.0.0.1]",
	"::ffff:127.0.0.1",
])

/**
 * Loopback requests are trusted only when they come from a local page: the Host
 * header must name a loopback host (DNS rebinding guard) and any Origin header
 * must match it (CSRF guard). Non-browser local tools send neither header.
 */
export function isTrustedLocalRequest(req: IncomingMessage): boolean {
	const host = req.headers.host
	if (host) {
		let hostname: string
		try {
			hostname = new URL(`http://${host}`).hostname.toLowerCase()
		} catch {
			return false
		}
		if (!LOCAL_HOSTNAMES.has(hostname)) return false
	}

	const origin = req.headers.origin
	if (origin) {
		if (!host) return false
		let originHost: string
		try {
			originHost = new URL(origin).host.toLowerCase()
		} catch {
			return false
		}
		if (originHost !== host.toLowerCase()) return false
	}

	const fetchSite = req.headers["sec-fetch-site"]
	if (
		typeof fetchSite === "string" &&
		fetchSite !== "same-origin" &&
		fetchSite !== "none"
	) {
		return false
	}

	return true
}

/** Writes 403 and returns true when a loopback request is cross-origin. */
export function rejectCrossOriginLoopback(
	req: IncomingMessage,
	res: ServerResponse,
): boolean {
	if (!isLoopbackAddress(req.socket.remoteAddress)) return false
	if (isTrustedLocalRequest(req)) return false
	json(res, 403, { error: "Cross-origin request forbidden" })
	return true
}

/** Returns true when the caller is authorized (local or valid bearer token). */
export function requireAuth(
	req: IncomingMessage,
	res: ServerResponse,
): boolean {
	if (rejectCrossOriginLoopback(req, res)) return false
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
