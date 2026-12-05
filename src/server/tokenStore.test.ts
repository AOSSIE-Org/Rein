import crypto from "node:crypto"
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest"

vi.mock("node:fs/promises", () => ({
	mkdir: vi.fn().mockResolvedValue(undefined),
	writeFile: vi.fn().mockResolvedValue(undefined),
}))

let tokenStore: typeof import("./tokenStore.ts")

beforeEach(async () => {
	process.env.REIN_DATA_DIR = "nonexistent-test-dir"
	vi.resetModules()
	tokenStore = await import("./tokenStore.ts")
})

afterEach(() => {
	vi.restoreAllMocks()
	delete process.env.REIN_DATA_DIR
})

afterAll(() => {
	delete process.env.REIN_DATA_DIR
})

describe("tokenStore constant-time comparison", () => {
	it("returns true for a stored token and false for wrong content of same length", () => {
		const token = tokenStore.generateToken()
		tokenStore.storeToken(token)

		expect(tokenStore.isKnownToken(token)).toBe(true)

		const wrongSameLength = (token[0] === "a" ? "b" : "a") + token.slice(1)
		expect(tokenStore.isKnownToken(wrongSameLength)).toBe(false)
	})

	it("invokes crypto.timingSafeEqual even when token lengths differ", () => {
		const token = tokenStore.generateToken()
		tokenStore.storeToken(token)

		const spy = vi.spyOn(crypto, "timingSafeEqual")

		expect(tokenStore.isKnownToken("x")).toBe(false)
		expect(spy).toHaveBeenCalledTimes(1)

		const [bufA, bufB] = spy.mock.calls[0]
		expect(bufA.byteLength).toBe(32)
		expect(bufB.byteLength).toBe(32)
	})

	it("handles non-ASCII input with matching UTF-16 length without throwing", () => {
		const token = tokenStore.generateToken() // 36 ASCII chars
		tokenStore.storeToken(token)

		const nonAsciiSameUtf16Length = "é".repeat(token.length) // 36 code units, 72 UTF-8 bytes
		const spy = vi.spyOn(crypto, "timingSafeEqual")

		expect(tokenStore.isKnownToken(nonAsciiSameUtf16Length)).toBe(false)
		expect(spy).toHaveBeenCalledTimes(1)
		expect(spy.mock.calls[0][0].byteLength).toBe(32)
		expect(spy.mock.calls[0][1].byteLength).toBe(32)
	})

	it("compares empty strings via timingSafeEqual when a token is stored", () => {
		const token = tokenStore.generateToken()
		tokenStore.storeToken(token)

		const spy = vi.spyOn(crypto, "timingSafeEqual")

		expect(tokenStore.isKnownToken("")).toBe(false)
		expect(spy).toHaveBeenCalledTimes(1)
	})
})
