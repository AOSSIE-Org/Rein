import { EventEmitter } from "node:events"
import { Agent, createServer, request as httpRequest } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Socket } from "node:net"
import os from "node:os"
import { PassThrough } from "node:stream"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/server/tokenStore.ts", () => ({
	isKnownToken: (t: string) => t === "good-token",
}))

import {
	MAX_ACCELERATION_STRENGTH,
	MAX_SCREEN_DIMENSION,
	MAX_SENSITIVITY,
	MIN_ACCELERATION_STRENGTH,
	MIN_SCREEN_DIMENSION,
	MIN_SENSITIVITY,
} from "@/server/constants.ts"
import {
	json,
	parseInputConfig,
	parseJsonBody,
	parseRequestUrl,
	PayloadTooLargeError,
	requireAuth,
	respondIfPayloadTooLarge,
} from "@/server/signalling/utils.ts"

const MAX_BODY_BYTES = 1024 * 1024

function fakeReq(opts: {
	remote?: string
	url?: string
	headers?: Record<string, string>
}): IncomingMessage {
	return {
		socket: { remoteAddress: opts.remote ?? "192.168.1.20" },
		url: opts.url ?? "/",
		headers: opts.headers ?? {},
	} as unknown as IncomingMessage
}

function fakeRes() {
	const res = {
		status: 0,
		body: "",
		writeHead(status: number) {
			res.status = status
		},
		end(body: string) {
			res.body = body
		},
	}
	return res
}

function mockRequest(chunks: Buffer[]): IncomingMessage {
	const stream = new PassThrough()
	queueMicrotask(() => {
		for (const chunk of chunks) stream.write(chunk)
		stream.end()
	})
	return stream as unknown as IncomingMessage
}

function createRequest(headers: Record<string, string> = {}) {
	const emitter = new EventEmitter()
	const req = {
		headers,
		destroy: vi.fn(),
		resume: vi.fn(),
		on: emitter.on.bind(emitter),
		emit: emitter.emit.bind(emitter),
	}
	return { req, emit: emitter.emit.bind(emitter) }
}

function asRequest(
	req: ReturnType<typeof createRequest>["req"],
): IncomingMessage {
	return req as unknown as IncomingMessage
}

async function createTestServer() {
	const server = createServer((req, res) => {
		if (req.url === "/health") {
			res.writeHead(200, {
				"Content-Type": "application/json",
			})
			res.end(JSON.stringify({ ok: true }))
			return
		}

		parseJsonBody(req)
			.then(() => {
				res.writeHead(200, {
					"Content-Type": "application/json",
				})
				res.end(JSON.stringify({ ok: true }))
			})
			.catch((err: unknown) => {
				if (respondIfPayloadTooLarge(res, err)) return

				res.writeHead(400, {
					"Content-Type": "application/json",
				})
				res.end(JSON.stringify({ error: "Invalid request body" }))
			})
	})

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject)
		server.listen(0, "127.0.0.1", () => {
			server.removeListener("error", reject)
			resolve()
		})
	})

	const address = server.address()

	if (!address || typeof address === "string") {
		throw new Error("Could not determine test server address")
	}

	const agent = new Agent({
		keepAlive: true,
		maxSockets: 1,
	})

	return {
		server,
		agent,
		port: address.port,

		async close() {
			agent.destroy()

			await new Promise<void>((resolve, reject) => {
				server.close((err) => {
					if (err) reject(err)
					else resolve()
				})
			})
		},
	}
}

interface HttpResult {
	statusCode: number | undefined
	body: string
	socket: Socket | null
}

function sendHttpRequest(
	port: number,
	agent: Agent,
	options: {
		method: string
		path: string
		headers?: Record<string, string>
		body?: Buffer | Buffer[]
	},
): Promise<HttpResult> {
	return new Promise((resolve, reject) => {
		let requestFinished = false
		let responseFinished = false
		let result: HttpResult | undefined

		const finishIfReady = () => {
			if (requestFinished && responseFinished && result) {
				resolve(result)
			}
		}

		const req = httpRequest(
			{
				hostname: "127.0.0.1",
				port,
				method: options.method,
				path: options.path,
				headers: options.headers,
				agent,
			},
			(res) => {
				let responseBody = ""
				const responseSocket = res.socket

				res.setEncoding("utf8")

				res.on("data", (chunk: string) => {
					responseBody += chunk
				})

				res.on("end", () => {
					responseFinished = true
					result = {
						statusCode: res.statusCode,
						body: responseBody,
						socket: responseSocket,
					}
					finishIfReady()
				})

				res.on("error", reject)
			},
		)

		req.on("finish", () => {
			requestFinished = true
			finishIfReady()
		})

		req.on("error", reject)

		const sendBody = async () => {
			if (Array.isArray(options.body)) {
				for (const chunk of options.body) {
					req.write(chunk)
					await new Promise<void>((resolve) => {
						setImmediate(resolve)
					})
				}
				req.end()
			} else {
				req.end(options.body)
			}
		}

		sendBody().catch(reject)
	})
}

describe("requireAuth", () => {
	let res: ReturnType<typeof fakeRes>
	beforeEach(() => {
		res = fakeRes()
	})
	const auth = (req: IncomingMessage) =>
		requireAuth(req, res as unknown as ServerResponse)

	it("allows loopback callers without a token", () => {
		expect(auth(fakeReq({ remote: "127.0.0.1" }))).toBe(true)
	})

	it("accepts a valid Bearer token", () => {
		const req = fakeReq({ headers: { authorization: "Bearer good-token" } })
		expect(auth(req)).toBe(true)
	})

	it("accepts a valid token from the query string", () => {
		const req = fakeReq({
			url: "/x?token=good-token",
			headers: { host: "localhost" },
		})
		expect(auth(req)).toBe(true)
	})

	it("rejects missing and invalid tokens with 401", () => {
		expect(auth(fakeReq({}))).toBe(false)
		expect(res.status).toBe(401)
		expect(auth(fakeReq({ headers: { authorization: "Bearer nope" } }))).toBe(
			false,
		)
	})

	it("does not throw when the Host header is missing or malformed", () => {
		// Missing Host falls through to the token check (no crash, 401 on bad token).
		expect(() => auth(fakeReq({ url: "/x?token=bad" }))).not.toThrow()
		expect(res.status).toBe(401)
		// A present but malformed/foreign Host is rejected (403), without throwing.
		const bad = fakeReq({
			url: "/x?token=good-token",
			headers: { host: "a b" },
		})
		expect(auth(bad)).toBe(false)
		expect(res.status).toBe(403)
	})

	it("returns 401 when the request URL cannot be parsed", () => {
		// An unclosed IPv6 host makes URL parsing throw, exercising the catch.
		expect(() => auth(fakeReq({ url: "http://[" }))).not.toThrow()
		expect(res.status).toBe(401)
	})

	it("rejects a cross-origin request even from loopback (CSRF defense)", () => {
		const req = fakeReq({
			remote: "127.0.0.1",
			headers: { host: "localhost:3000", origin: "http://evil.example:8777" },
		})
		expect(auth(req)).toBe(false)
		expect(res.status).toBe(403)
	})

	it("rejects a foreign Host header even from loopback (DNS-rebinding defense)", () => {
		const req = fakeReq({
			remote: "127.0.0.1",
			headers: {
				host: "evil.example:3000",
				origin: "http://evil.example:3000",
			},
		})
		expect(auth(req)).toBe(false)
		expect(res.status).toBe(403)
	})

	it("allows a same-origin request from the host UI", () => {
		const req = fakeReq({
			remote: "127.0.0.1",
			headers: { host: "localhost:3000", origin: "http://localhost:3000" },
		})
		expect(auth(req)).toBe(true)
	})

	it("allows access by the machine's own hostname", () => {
		// Opening Rein as http://<machine-name>:port must not 403 on the Host check.
		const req = fakeReq({
			remote: "127.0.0.1",
			headers: { host: os.hostname() },
		})
		expect(auth(req)).toBe(true)
	})

	it("treats a default port on Host as same-origin with a portless Origin", () => {
		// URL parsing drops :80 from the Origin; Host keeps it — these are equivalent.
		const req = fakeReq({
			remote: "127.0.0.1",
			headers: { host: "localhost:80", origin: "http://localhost" },
		})
		expect(auth(req)).toBe(true)
	})
})

describe("parseJsonBody", () => {
	it("resolves a JSON object", async () => {
		const { req, emit } = createRequest()
		const pending = parseJsonBody(asRequest(req))
		emit("data", Buffer.from('{"ok":true}'))
		emit("end")
		await expect(pending).resolves.toEqual({ ok: true })
		expect(req.destroy).not.toHaveBeenCalled()
	})

	it("decodes a multi-byte character split across chunks", async () => {
		const bytes = Buffer.from(JSON.stringify({ text: "héllo 世界 👋" }))
		const emoji = bytes.indexOf(Buffer.from("👋"))
		const req = mockRequest([
			bytes.subarray(0, emoji + 2),
			bytes.subarray(emoji + 2),
		])
		await expect(parseJsonBody(req)).resolves.toEqual({
			text: "héllo 世界 👋",
		})
	})

	it("resolves an empty body to an empty object", async () => {
		const { req, emit } = createRequest()
		const pending = parseJsonBody(asRequest(req))
		emit("end")
		await expect(pending).resolves.toEqual({})
	})

	it("rejects invalid JSON", async () => {
		const { req, emit } = createRequest()
		const pending = parseJsonBody(asRequest(req))
		emit("data", Buffer.from("{"))
		emit("end")
		await expect(pending).rejects.toBeInstanceOf(SyntaxError)
	})

	it.each(["null", "[]", "42", '"text"', "true"])(
		"rejects a non-object JSON body (%s)",
		async (body) => {
			const { req, emit } = createRequest()
			const pending = parseJsonBody(asRequest(req))
			emit("data", Buffer.from(body))
			emit("end")
			await expect(pending).rejects.toThrow(
				"Request body must be a JSON object",
			)
		},
	)

	it("rejects an oversized body without destroying the request", async () => {
		const { req, emit } = createRequest()
		const pending = parseJsonBody(asRequest(req))
		emit("data", Buffer.alloc(MAX_BODY_BYTES + 1))
		await expect(pending).rejects.toBeInstanceOf(PayloadTooLargeError)
		await expect(pending).rejects.toThrow("Payload too large")
		expect(req.destroy).not.toHaveBeenCalled()
	})

	it("rejects when Content-Length is already over the limit", async () => {
		const { req } = createRequest({
			"content-length": String(MAX_BODY_BYTES + 1),
		})
		await expect(parseJsonBody(asRequest(req))).rejects.toBeInstanceOf(
			PayloadTooLargeError,
		)
		expect(req.resume).toHaveBeenCalled()
		expect(req.destroy).not.toHaveBeenCalled()
	})
})

describe("respondIfPayloadTooLarge", () => {
	it("writes 413 for a payload size error", () => {
		const res = {
			writeHead: vi.fn(),
			end: vi.fn(),
		} as unknown as ServerResponse

		expect(respondIfPayloadTooLarge(res, new PayloadTooLargeError())).toBe(true)

		expect(res.writeHead).toHaveBeenCalledWith(
			413,
			expect.objectContaining({ "Content-Type": "application/json" }),
		)

		expect(res.end).toHaveBeenCalledWith(
			JSON.stringify({ error: "Payload too large" }),
		)
	})

	it("leaves other errors for the caller", () => {
		const res = {
			writeHead: vi.fn(),
			end: vi.fn(),
		} as unknown as ServerResponse

		expect(respondIfPayloadTooLarge(res, new Error("bad json"))).toBe(false)
		expect(res.writeHead).not.toHaveBeenCalled()
	})
})

describe("parseJsonBody HTTP integration", () => {
	it("returns 413 and reuses the connection for an oversized Content-Length", async () => {
		const testServer = await createTestServer()

		try {
			const body = Buffer.alloc(MAX_BODY_BYTES + 1, "x")

			const first = await sendHttpRequest(testServer.port, testServer.agent, {
				method: "POST",
				path: "/parse",
				headers: {
					"Content-Type": "application/json",
					"Content-Length": String(body.length),
				},
				body,
			})

			expect(first.statusCode).toBe(413)
			expect(JSON.parse(first.body)).toEqual({
				error: "Payload too large",
			})

			const second = await sendHttpRequest(testServer.port, testServer.agent, {
				method: "GET",
				path: "/health",
			})

			expect(second.statusCode).toBe(200)
			expect(JSON.parse(second.body)).toEqual({ ok: true })
			expect(second.socket).toBe(first.socket)
		} finally {
			await testServer.close()
		}
	})

	it("returns 413 and reuses the connection for an oversized chunked body", async () => {
		const testServer = await createTestServer()

		try {
			const chunks = [
				Buffer.alloc(600 * 1024, "x"),
				Buffer.alloc(600 * 1024, "y"),
			]

			const first = await sendHttpRequest(testServer.port, testServer.agent, {
				method: "POST",
				path: "/parse",
				headers: {
					"Content-Type": "application/json",
				},
				body: chunks,
			})

			expect(first.statusCode).toBe(413)
			expect(JSON.parse(first.body)).toEqual({
				error: "Payload too large",
			})

			const second = await sendHttpRequest(testServer.port, testServer.agent, {
				method: "GET",
				path: "/health",
			})

			expect(second.statusCode).toBe(200)
			expect(JSON.parse(second.body)).toEqual({ ok: true })
			expect(second.socket).toBe(first.socket)
		} finally {
			await testServer.close()
		}
	})
})

describe("parseRequestUrl", () => {
	it.each([
		["malformed Host header", "[", "/api/host/status"],
		["missing Host header", undefined, "/api/host/status"],
	])("parses requests with a %s", (_description, host, reqUrl) => {
		const req = {
			url: reqUrl,
			headers: host === undefined ? {} : { host },
		} as IncomingMessage

		expect(parseRequestUrl(req)?.pathname).toBe("/api/host/status")
	})

	it("returns null for a malformed request URL", () => {
		const req = {
			url: "http://[",
			headers: { host: "[" },
		} as IncomingMessage

		expect(parseRequestUrl(req)).toBeNull()
	})
})

describe("json", () => {
	it("writes status, length and body", () => {
		const headers: Record<string, unknown> = {}
		const res = {
			writeHead: (_s: number, h: Record<string, unknown>) =>
				Object.assign(headers, h),
			end: vi.fn(),
		}
		json(res as unknown as ServerResponse, 200, { ok: "é" })
		expect(headers["Content-Length"]).toBe(Buffer.byteLength('{"ok":"é"}'))
		expect(res.end).toHaveBeenCalledWith('{"ok":"é"}')
	})
})

describe("parseInputConfig", () => {
	it("accepts valid InputConfig fields including boundary values", () => {
		expect(
			parseInputConfig({
				sensitivity: MIN_SENSITIVITY,
				invertScroll: true,
				acceleration: false,
				accelerationStrength: MIN_ACCELERATION_STRENGTH,
				screenWidth: MIN_SCREEN_DIMENSION,
				screenHeight: MAX_SCREEN_DIMENSION,
			}),
		).toEqual({
			ok: true,
			config: {
				sensitivity: MIN_SENSITIVITY,
				invertScroll: true,
				acceleration: false,
				accelerationStrength: MIN_ACCELERATION_STRENGTH,
				screenWidth: MIN_SCREEN_DIMENSION,
				screenHeight: MAX_SCREEN_DIMENSION,
			},
		})

		expect(
			parseInputConfig({
				sensitivity: MAX_SENSITIVITY,
				accelerationStrength: MAX_ACCELERATION_STRENGTH,
			}),
		).toEqual({
			ok: true,
			config: {
				sensitivity: MAX_SENSITIVITY,
				accelerationStrength: MAX_ACCELERATION_STRENGTH,
			},
		})
	})

	it("drops unknown keys and ignores undefined fields", () => {
		expect(
			parseInputConfig({
				sensitivity: 2.1,
				invertScroll: undefined,
				extraFlag: "ignored",
			}),
		).toEqual({
			ok: true,
			config: { sensitivity: 2.1 },
		})
	})

	it.each([
		"fast",
		null,
		0,
		-1,
		MIN_SENSITIVITY - 0.01,
		MAX_SENSITIVITY + 0.1,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		1e9,
	])("rejects invalid sensitivity: %j", (sensitivity) => {
		const res = parseInputConfig({ sensitivity })
		expect(res.ok).toBe(false)
	})

	it.each(["false", "true", 1, 0, null, {}])(
		"rejects non-boolean invertScroll and acceleration: %j",
		(value) => {
			expect(parseInputConfig({ invertScroll: value }).ok).toBe(false)
			expect(parseInputConfig({ acceleration: value }).ok).toBe(false)
		},
	)

	it.each([
		"high",
		null,
		0,
		-0.5,
		MIN_ACCELERATION_STRENGTH - 0.01,
		MAX_ACCELERATION_STRENGTH + 0.01,
		Number.NaN,
		Number.POSITIVE_INFINITY,
	])("rejects invalid accelerationStrength: %j", (accelerationStrength) => {
		expect(parseInputConfig({ accelerationStrength }).ok).toBe(false)
	})

	it.each([
		0,
		-1920,
		1920.5,
		MAX_SCREEN_DIMENSION + 1,
		"1920",
		Number.NaN,
		null,
	])("rejects invalid screenWidth and screenHeight: %j", (value) => {
		expect(parseInputConfig({ screenWidth: value }).ok).toBe(false)
		expect(parseInputConfig({ screenHeight: value }).ok).toBe(false)
	})
})
