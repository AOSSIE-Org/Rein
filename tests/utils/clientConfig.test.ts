import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	DEFAULT_ACCELERATION_STRENGTH,
	readClientInputConfig,
	sendClientInputConfig,
} from "@/utils/clientConfig"

describe("readClientInputConfig", () => {
	const store = new Map<string, string>()

	beforeEach(() => {
		store.clear()
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => store.set(k, v),
			},
		})
	})

	it("defaults to 1.0x, no inversion, acceleration on, and 0.5 strength when nothing is saved", () => {
		expect(readClientInputConfig()).toEqual({
			sensitivity: 1.0,
			invertScroll: false,
			acceleration: true,
			accelerationStrength: DEFAULT_ACCELERATION_STRENGTH,
		})
	})

	it("returns the saved values", () => {
		store.set("rein_sensitivity", "0.5")
		store.set("rein_invert", "true")
		store.set("rein_acceleration", "false")
		store.set("rein_acceleration_strength", "0.8")
		expect(readClientInputConfig()).toEqual({
			sensitivity: 0.5,
			invertScroll: true,
			acceleration: false,
			accelerationStrength: 0.8,
		})
	})

	it("falls back to 1.0x when the saved sensitivity is not a number", () => {
		store.set("rein_sensitivity", "fast")
		expect(readClientInputConfig().sensitivity).toBe(1.0)
	})

	it.each(["strong", "-0.1", "-1", "1.5"])(
		"falls back to default strength when saved acceleration strength is invalid: %j",
		(value) => {
			store.set("rein_acceleration_strength", value)
			expect(readClientInputConfig().accelerationStrength).toBe(
				DEFAULT_ACCELERATION_STRENGTH,
			)
		},
	)
})

describe("sendClientInputConfig", () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it("posts the settings to /api/config with the auth token", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(Response.json({ ok: true }, { status: 200 }))
		vi.stubGlobal("fetch", fetchMock)

		await sendClientInputConfig("tok", {
			sensitivity: 0.5,
			invertScroll: true,
			acceleration: false,
			accelerationStrength: 0.8,
		})

		const [url, init] = fetchMock.mock.calls[0]
		expect(url).toBe("/api/config")
		expect(init.method).toBe("POST")
		expect(init.headers.Authorization).toBe("Bearer tok")
		expect(JSON.parse(init.body)).toEqual({
			sensitivity: 0.5,
			invertScroll: true,
			acceleration: false,
			accelerationStrength: 0.8,
		})
	})

	it("allows sending partial sensitivity and invert-scroll updates", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(Response.json({ ok: true }, { status: 200 }))
		vi.stubGlobal("fetch", fetchMock)

		await sendClientInputConfig("tok", {
			sensitivity: 2.0,
			invertScroll: true,
		})

		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
			sensitivity: 2.0,
			invertScroll: true,
		})
	})

	it("includes the sessionId when one is given", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(Response.json({ ok: true }, { status: 200 }))
		vi.stubGlobal("fetch", fetchMock)

		await sendClientInputConfig(
			"tok",
			{
				sensitivity: 0.5,
				invertScroll: false,
				acceleration: true,
				accelerationStrength: 0.5,
			},
			"session-a",
		)

		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
			sensitivity: 0.5,
			invertScroll: false,
			acceleration: true,
			accelerationStrength: 0.5,
			sessionId: "session-a",
		})
	})

	it("rejects when the server does not accept the update", async () => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					Response.json({ error: "Unauthorized" }, { status: 401 }),
				),
		)

		await expect(
			sendClientInputConfig(null, {
				sensitivity: 1,
				invertScroll: false,
				acceleration: true,
				accelerationStrength: 0.5,
			}),
		).rejects.toThrow("Unauthorized")
	})
})
