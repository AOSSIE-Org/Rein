import { isKnownToken } from "../tokenStore.ts"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { TLSSocket } from "node:tls"
import { createHash } from "node:crypto"
import { isLoopbackAddress } from "../../utils/net.ts"

const PROXY_HEADERS = [
	"forwarded",
	"via",
	"x-forwarded-for",
	"x-forwarded-host",
	"x-forwarded-proto",
	"x-real-ip",
] as const

/**
 * Loopback is trusted only for direct connections. Common proxy markers fail
 * closed; deployments using a proxy must preserve the original client boundary.
 */
export function isDirectLoopbackRequest(req: IncomingMessage): boolean {
	return (
		isLoopbackAddress(req.socket.remoteAddress) &&
		PROXY_HEADERS.every((header) => req.headers[header] === undefined)
	)
}

export function isSameOriginLoopbackRequest(req: IncomingMessage): boolean {
	const origin = req.headers.origin
	const host = req.headers.host
	if (!origin || !host || !isDirectLoopbackRequest(req)) return false

	try {
		const originUrl = new URL(origin)
		const hostUrl = new URL(`http://${host}`)
		const expectedProtocol = (req.socket as TLSSocket).encrypted
			? "https:"
			: "http:"
		const originHost = originUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase()
		return (
			originUrl.protocol === expectedProtocol &&
			originUrl.origin === origin &&
			hostUrl.pathname === "/" &&
			hostUrl.search === "" &&
			hostUrl.hash === "" &&
			hostUrl.username === "" &&
			hostUrl.password === "" &&
			originUrl.host.toLowerCase() === hostUrl.host.toLowerCase() &&
			(originHost === "localhost" || isLoopbackAddress(originHost))
		)
	} catch {
		return false
	}
}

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

function getPresentedToken(req: IncomingMessage): string | null {
	const authHeader = req.headers.authorization ?? ""
	let token = authHeader.startsWith("Bearer ")
		? authHeader.slice(7).trim()
		: null

	if (!token) {
		try {
			token = new URL(req.url ?? "", "http://localhost").searchParams.get(
				"token",
			)
		} catch {
			token = null
		}
	}
	return token
}

function hasValidBearerOrQueryToken(req: IncomingMessage): boolean {
	const token = getPresentedToken(req)
	return token !== null && isKnownToken(token)
}

/** Returns a non-secret stable identifier for an authenticated paired client. */
export function getAuthenticatedClientId(req: IncomingMessage): string | null {
	const token = getPresentedToken(req)
	if (token === null || !isKnownToken(token)) return null
	return createHash("sha256").update(token).digest("hex")
}

/** Requires an existing paired-client token, including for loopback callers. */
export function requireTokenAuth(
	req: IncomingMessage,
	res: ServerResponse,
): boolean {
	if (hasValidBearerOrQueryToken(req)) return true
	json(res, 401, { error: "Unauthorized" })
	return false
}

/** Returns true when the caller is authorized (local or valid bearer token). */
export function requireAuth(
	req: IncomingMessage,
	res: ServerResponse,
): boolean {
	if (isDirectLoopbackRequest(req)) {
		if (req.headers.origin === undefined || isSameOriginLoopbackRequest(req)) {
			return true
		}
	}
	return requireTokenAuth(req, res)
}
