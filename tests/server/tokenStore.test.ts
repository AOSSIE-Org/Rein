import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const DAY = 24 * 60 * 60 * 1000

// Wraps the fs calls tokenStore uses so tests can observe every save, wait for
// them to finish, and hold a write open to create a deterministic race window.
const fsState = vi.hoisted(() => ({
	active: 0,
	snapshots: [] as string[],
	gate: null as Promise<void> | null,
}))

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>()
	return {
		...actual,
		mkdir: (...args: Parameters<typeof actual.mkdir>) => {
			fsState.active++
			return actual.mkdir(...args).catch((e) => {
				fsState.active--
				throw e
			})
		},
		writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
			fsState.snapshots.push(String(args[1]))
			try {
				await actual.writeFile(...args)
				const gate = fsState.gate
				fsState.gate = null
				if (gate) await gate
			} finally {
				fsState.active--
			}
		},
	}
})

describe("tokenStore", () => {
	let dir: string

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-tokens-"))
		process.env.REIN_DATA_DIR = dir
		fsState.active = 0
		fsState.snapshots = []
		fsState.gate = null
		vi.resetModules()
	})

	afterEach(async () => {
		// Let every in-flight save and queued follow-up finish before cleanup.
		await settled()
		vi.useRealTimers()
		Reflect.deleteProperty(process.env, "REIN_DATA_DIR")
		fs.rmSync(dir, { recursive: true, force: true })
	})

	const load = () => import("../../src/server/tokenStore.ts")
	const settled = () => vi.waitFor(() => expect(fsState.active).toBe(0))
	const readSaved = () =>
		JSON.parse(fs.readFileSync(path.join(dir, "tokens.json"), "utf-8")) as {
			token: string
			createdAt: number
			lastUsed: number
		}[]

	it("starts empty and creates a token on demand", async () => {
		const store = await load()
		expect(store.hasTokens()).toBe(false)
		expect(store.getActiveToken()).toBeNull()
		const token = store.getOrCreateActiveToken()
		expect(store.isKnownToken(token)).toBe(true)
		expect(store.getOrCreateActiveToken()).toBe(token)
	})

	it("rejects unknown tokens, including different-length ones", async () => {
		const store = await load()
		const token = store.generateToken()
		store.storeToken(token)
		expect(store.isKnownToken(token)).toBe(true)
		expect(store.isKnownToken(`${token.slice(0, -1)}x`)).toBe(false)
		expect(store.isKnownToken("short")).toBe(false)
		expect(store.isKnownToken("")).toBe(false)
	})

	it("does not duplicate a token that is stored twice", async () => {
		const store = await load()
		store.storeToken("same-token")
		store.storeToken("same-token")
		await settled()
		expect(readSaved()).toHaveLength(1)
	})

	it("persists tokens and reloads them on startup", async () => {
		const store = await load()
		store.storeToken("persisted-token")
		await settled()
		vi.resetModules()
		const reloaded = await load()
		expect(reloaded.isKnownToken("persisted-token")).toBe(true)
	})

	it("ignores a corrupt or malformed tokens file", async () => {
		fs.writeFileSync(path.join(dir, "tokens.json"), "{not json")
		expect((await load()).hasTokens()).toBe(false)

		vi.resetModules()
		fs.writeFileSync(
			path.join(dir, "tokens.json"),
			JSON.stringify([
				{ token: 1 },
				{ token: "ok", createdAt: Date.now(), lastUsed: Date.now() },
			]),
		)
		const store = await load()
		expect(store.isKnownToken("ok")).toBe(true)
		expect(store.getActiveToken()).toBe("ok") // the malformed entry was dropped
	})

	it("expires tokens 10 days after creation", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
		const store = await load()
		store.storeToken("old")
		vi.setSystemTime(Date.now() + 10 * DAY + 1)
		expect(store.isKnownToken("old")).toBe(false)
	})

	it("touchToken does not keep a token alive past its creation expiry", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
		const store = await load()
		store.storeToken("active")
		vi.setSystemTime(Date.now() + 9 * DAY)
		store.touchToken("active")
		vi.setSystemTime(Date.now() + 1 * DAY)
		expect(store.isKnownToken("active")).toBe(false)
	})

	it("getActiveToken returns the most recently used token", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
		const store = await load()
		store.storeToken("first")
		vi.setSystemTime(Date.now() + 1000)
		store.storeToken("second")
		vi.setSystemTime(Date.now() + 1000)
		store.touchToken("first")
		expect(store.getActiveToken()).toBe("first")
	})

	it("does not lose a forced save requested while another is in flight", async () => {
		let release: () => void = () => {}
		fsState.gate = new Promise<void>((r) => {
			release = r
		})
		const store = await load()
		store.storeToken("a")
		// The first write has captured a snapshot with only "a" and is held open.
		await vi.waitFor(() => expect(fsState.snapshots).toHaveLength(1))
		store.storeToken("b") // requested while the first save is in flight
		release()
		await vi.waitFor(() => expect(fsState.snapshots).toHaveLength(2))

		const tokens = (raw: string) =>
			(JSON.parse(raw) as { token: string }[]).map((t) => t.token)
		expect(tokens(fsState.snapshots[0])).toEqual(["a"])
		expect(tokens(fsState.snapshots[1])).toEqual(["a", "b"])
	})

	it("accepts a newly created token and records creation timestamps", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		const token = store.generateToken()
		store.storeToken(token)
		await settled()

		expect(store.isKnownToken(token)).toBe(true)
		expect(store.hasTokens()).toBe(true)
		expect(store.getActiveToken()).toBe(token)
		expect(readSaved()).toEqual([{ token, createdAt, lastUsed: createdAt }])
	})

	it("keeps a token valid immediately before the 10-day expiration boundary", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		store.storeToken("almost-expired")

		vi.setSystemTime(createdAt + 10 * DAY - 1)
		expect(store.isKnownToken("almost-expired")).toBe(true)
	})

	it("expires a token at the exact 10-day boundary", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		store.storeToken("exact-boundary")

		vi.setSystemTime(createdAt + 10 * DAY)
		expect(store.isKnownToken("exact-boundary")).toBe(false)
	})

	it("expires a token after the 10-day boundary", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		store.storeToken("past-boundary")

		vi.setSystemTime(createdAt + 10 * DAY + 1000)
		expect(store.isKnownToken("past-boundary")).toBe(false)
	})

	it("does not extend token validity when touchToken is called", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		store.storeToken("touched-token")

		vi.setSystemTime(createdAt + 9 * DAY)
		store.touchToken("touched-token")
		expect(store.isKnownToken("touched-token")).toBe(true)

		vi.setSystemTime(createdAt + 10 * DAY)
		expect(store.isKnownToken("touched-token")).toBe(false)
	})

	it("does not reset createdAt when storeToken is called repeatedly for a valid token", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		store.storeToken("reused-token")

		const later = createdAt + 5 * DAY
		vi.setSystemTime(later)
		store.storeToken("reused-token")
		await settled()

		expect(readSaved()).toEqual([
			{ token: "reused-token", createdAt, lastUsed: later },
		])

		vi.setSystemTime(createdAt + 10 * DAY)
		expect(store.isKnownToken("reused-token")).toBe(false)
	})

	it("persists removal of expired tokens to disk", async () => {
		vi.useFakeTimers()
		const createdAt = new Date("2026-01-01T00:00:00Z").getTime()
		vi.setSystemTime(createdAt)
		const store = await load()
		store.storeToken("expired-token")
		await settled()
		expect(readSaved()).toHaveLength(1)

		vi.setSystemTime(createdAt + 10 * DAY)
		expect(store.isKnownToken("expired-token")).toBe(false)
		await settled()
		expect(readSaved()).toEqual([])

		vi.resetModules()
		const reloaded = await load()
		expect(reloaded.isKnownToken("expired-token")).toBe(false)
		expect(reloaded.hasTokens()).toBe(false)
	})

	it("continues to reject unknown tokens", async () => {
		const store = await load()
		expect(store.isKnownToken("missing-before-store")).toBe(false)

		const valid = store.generateToken()
		store.storeToken(valid)
		expect(store.isKnownToken("never-stored")).toBe(false)
		expect(store.isKnownToken(`${valid.slice(0, -1)}?`)).toBe(false)
		expect(store.isKnownToken("")).toBe(false)
	})
})
