import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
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

	it("defaults to 1.0x and no inversion when nothing is saved", () => {
		expect(readClientInputConfig()).toEqual({
			sensitivity: 1.0,
			scrollSensitivity: 1.0,
			invertScroll: false,
		})
	})

	it("returns the saved values", () => {
		store.set("rein_sensitivity", "0.5")
		store.set("rein_scroll_sensitivity", "2.5")
		store.set("rein_invert", "true")
		expect(readClientInputConfig()).toEqual({
			sensitivity: 0.5,
			scrollSensitivity: 2.5,
			invertScroll: true,
		})
	})

	it("falls back to 1.0x when a saved sensitivity is not a number", () => {
		store.set("rein_sensitivity", "fast")
		store.set("rein_scroll_sensitivity", "slow")
		expect(readClientInputConfig().sensitivity).toBe(1.0)
		expect(readClientInputConfig().scrollSensitivity).toBe(1.0)
	})
})

describe("sendClientInputConfig", () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it("posts the settings to /api/config with the auth token", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			status: 200,
			json: async () => ({ ok: true }),
		})
		vi.stubGlobal("fetch", fetchMock)

		await sendClientInputConfig("tok", {
			sensitivity: 0.5,
			scrollSensitivity: 2.0,
			invertScroll: true,
		})

		const [url, init] = fetchMock.mock.calls[0]
		expect(url).toBe("/api/config")
		expect(init.method).toBe("POST")
		expect(init.headers.Authorization).toBe("Bearer tok")
		expect(JSON.parse(init.body)).toEqual({
			sensitivity: 0.5,
			scrollSensitivity: 2.0,
			invertScroll: true,
		})
	})

	it("includes the sessionId when one is given", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			status: 200,
			json: async () => ({ ok: true }),
		})
		vi.stubGlobal("fetch", fetchMock)

		await sendClientInputConfig(
			"tok",
			{ sensitivity: 0.5, scrollSensitivity: 1.0, invertScroll: false },
			"session-a",
		)

		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
			sensitivity: 0.5,
			scrollSensitivity: 1.0,
			invertScroll: false,
			sessionId: "session-a",
		})
	})

	it("rejects when the server does not accept the update", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				status: 401,
				json: async () => ({ error: "Unauthorized" }),
			}),
		)

		await expect(
			sendClientInputConfig(null, {
				sensitivity: 1,
				scrollSensitivity: 1,
				invertScroll: false,
			}),
		).rejects.toThrow("Unauthorized")
	})
})
