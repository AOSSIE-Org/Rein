import type { IncomingMessage } from "node:http"
import { PassThrough } from "node:stream"
import { describe, expect, it } from "vitest"
import {
	MAX_SCREEN_DIMENSION,
	MAX_SENSITIVITY,
	MIN_SCREEN_DIMENSION,
	MIN_SENSITIVITY,
} from "@/server/constants.ts"
import {
	parseInputConfig,
	parseJsonBody,
	parseRequestUrl,
} from "@/server/signalling/utils.ts"

function mockRequest(chunks: Buffer[]): IncomingMessage {
	const stream = new PassThrough()
	queueMicrotask(() => {
		for (const chunk of chunks) stream.write(chunk)
		stream.end()
	})
	return stream as unknown as IncomingMessage
}

describe("parseJsonBody", () => {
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

	it("returns an empty object for an empty body", async () => {
		await expect(parseJsonBody(mockRequest([]))).resolves.toEqual({})
	})

	it("rejects bodies over 1 MB", async () => {
		const req = mockRequest([Buffer.alloc(1024 * 1024 + 1, "a")])
		await expect(parseJsonBody(req)).rejects.toThrow("Payload too large")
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

describe("parseInputConfig", () => {
	it("accepts valid InputConfig fields including boundary values", () => {
		expect(
			parseInputConfig({
				sensitivity: MIN_SENSITIVITY,
				invertScroll: true,
				acceleration: false,
				screenWidth: MIN_SCREEN_DIMENSION,
				screenHeight: MAX_SCREEN_DIMENSION,
			}),
		).toEqual({
			ok: true,
			config: {
				sensitivity: MIN_SENSITIVITY,
				invertScroll: true,
				acceleration: false,
				screenWidth: MIN_SCREEN_DIMENSION,
				screenHeight: MAX_SCREEN_DIMENSION,
			},
		})

		expect(
			parseInputConfig({
				sensitivity: MAX_SENSITIVITY,
			}),
		).toEqual({
			ok: true,
			config: { sensitivity: MAX_SENSITIVITY },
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
