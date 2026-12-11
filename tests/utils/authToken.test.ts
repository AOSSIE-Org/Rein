// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { getClientAuthToken, withAuthToken } from "@/utils/authToken"

afterEach(() => {
	localStorage.clear()
	window.history.replaceState({}, "", "/")
})

describe("getClientAuthToken", () => {
	it("returns null when the client was never paired", () => {
		expect(getClientAuthToken()).toBeNull()
	})

	it("reads the saved token", () => {
		localStorage.setItem("rein_auth_token", "saved")
		expect(getClientAuthToken()).toBe("saved")
	})

	it("prefers ?token= in the URL over the saved token", () => {
		localStorage.setItem("rein_auth_token", "saved")
		window.history.replaceState({}, "", "/debug?token=fromUrl")
		expect(getClientAuthToken()).toBe("fromUrl")
	})
})

describe("withAuthToken", () => {
	it("leaves the URL alone without a token", () => {
		expect(withAuthToken("/api/debug/logs", null)).toBe("/api/debug/logs")
		expect(withAuthToken("/api/debug/logs", "")).toBe("/api/debug/logs")
	})

	it("adds the token as a query parameter", () => {
		expect(withAuthToken("/api/debug/logs", "abc")).toBe(
			"/api/debug/logs?token=abc",
		)
	})

	it("appends to an existing query and encodes the token", () => {
		expect(withAuthToken("/api/files?x=1", "a b&c")).toBe(
			"/api/files?x=1&token=a%20b%26c",
		)
	})
})
