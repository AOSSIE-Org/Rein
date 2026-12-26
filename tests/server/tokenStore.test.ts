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
	writeTargets: [] as string[],
	writeModes: [] as (number | string | undefined)[],
	unlinkedTargets: [] as string[],
	failNextWriteFile: false,
	failNextRename: false,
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
			fsState.writeTargets.push(String(args[0]))
			const opts = args[2]
			fsState.writeModes.push(
				typeof opts === "object" && opts !== null ? opts.mode : undefined,
			)
			try {
				await actual.writeFile(...args)
				if (fsState.failNextWriteFile) {
					fsState.failNextWriteFile = false
					throw new Error("Simulated writeFile failure")
				}
				const gate = fsState.gate
				fsState.gate = null
				if (gate) await gate
			} catch (e) {
				fsState.active--
				throw e
			}
		},
		rename: async (...args: Parameters<typeof actual.rename>) => {
			try {
				if (fsState.failNextRename) {
					fsState.failNextRename = false
					throw new Error("Simulated rename failure")
				}
				await actual.rename(...args)
			} finally {
				fsState.active--
			}
		},
		unlink: async (...args: Parameters<typeof actual.unlink>) => {
			fsState.active++
			fsState.unlinkedTargets.push(String(args[0]))
			try {
				await actual.unlink(...args)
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
		fsState.writeTargets = []
		fsState.writeModes = []
		fsState.unlinkedTargets = []
		fsState.failNextWriteFile = false
		fsState.failNextRename = false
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
		}[]
	const seedTokens = (tokenList: string[]) => {
		const now = Date.now()
		fs.writeFileSync(
			path.join(dir, "tokens.json"),
			JSON.stringify(
				tokenList.map((token) => ({
					token,
					createdAt: now,
					lastUsed: now,
				})),
			),
		)
	}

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

	it("compares tokens of any length or encoding", async () => {
		const store = await load()
		store.storeToken("tökén-ünicode")
		expect(store.isKnownToken("tökén-ünicode")).toBe(true)
		expect(store.isKnownToken("token-unicode")).toBe(false)
		expect(store.isKnownToken("x".repeat(10_000))).toBe(false)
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

	it("expires tokens 10 days after last use", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
		const store = await load()
		store.storeToken("old")
		vi.setSystemTime(Date.now() + 10 * DAY + 1)
		expect(store.isKnownToken("old")).toBe(false)
	})

	it("touchToken keeps a token alive past its creation expiry", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
		const store = await load()
		store.storeToken("active")
		vi.setSystemTime(Date.now() + 9 * DAY)
		store.touchToken("active")
		vi.setSystemTime(Date.now() + 9 * DAY)
		expect(store.isKnownToken("active")).toBe(true)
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

	it("writes atomically via a mode 0o600 temp file and cleans it up", async () => {
		const store = await load()
		store.storeToken("secret-token")
		await settled()

		expect(fsState.writeTargets).toHaveLength(1)
		expect(fsState.writeTargets[0]).toMatch(/tokens\.json\..+\.tmp$/)
		expect(fsState.writeModes[0]).toBe(0o600)
		expect(fs.readdirSync(dir)).toEqual(["tokens.json"])
		expect(readSaved()).toHaveLength(1)
	})

	it.each([
		[
			"writeFile",
			() => {
				fsState.failNextWriteFile = true
			},
		],
		[
			"rename",
			() => {
				fsState.failNextRename = true
			},
		],
	])(
		"preserves tokens.json, cleans up tmpFile on %s failure, and recovers on next save",
		async (_stage, triggerFailure) => {
			seedTokens(["seeded-token"])
			const store = await load()

			triggerFailure()
			store.storeToken("failed-token")
			await settled()

			expect(fsState.unlinkedTargets).toHaveLength(1)
			expect(fsState.unlinkedTargets[0]).toBe(fsState.writeTargets[0])
			expect(fs.readdirSync(dir)).toEqual(["tokens.json"])
			expect(readSaved().map((t) => t.token)).toEqual(["seeded-token"])

			store.storeToken("recovered-token")
			await settled()

			expect(fs.readdirSync(dir)).toEqual(["tokens.json"])
			expect(readSaved().map((t) => t.token)).toEqual([
				"seeded-token",
				"failed-token",
				"recovered-token",
			])
		},
	)
})

describe("tokenStore data directory on Linux", () => {
	const savedEnv = {
		REIN_DATA_DIR: process.env.REIN_DATA_DIR,
		XDG_DATA_HOME: process.env.XDG_DATA_HOME,
	}
	let home: string

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "rein-data-"))
		vi.spyOn(os, "platform").mockReturnValue("linux")
		vi.spyOn(os, "homedir").mockReturnValue(home)
		Reflect.deleteProperty(process.env, "REIN_DATA_DIR")
		Reflect.deleteProperty(process.env, "XDG_DATA_HOME")
		fsState.active = 0
		fsState.snapshots = []
		fsState.gate = null
		vi.resetModules()
	})

	afterEach(async () => {
		await vi.waitFor(() => expect(fsState.active).toBe(0))
		vi.restoreAllMocks()
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) Reflect.deleteProperty(process.env, key)
			else process.env[key] = value
		}
		fs.rmSync(home, { recursive: true, force: true })
	})

	const savedTokensFile = async () => {
		const store = await import("../../src/server/tokenStore.ts")
		store.storeToken(store.generateToken())
		await vi.waitFor(() => expect(fsState.snapshots).toHaveLength(1))
		await vi.waitFor(() => expect(fsState.active).toBe(0))
	}

	it("saves to XDG_DATA_HOME when it is an absolute path", async () => {
		const xdg = path.join(home, "xdg-data")
		process.env.XDG_DATA_HOME = xdg
		await savedTokensFile()
		expect(fs.existsSync(path.join(xdg, "Rein", "tokens.json"))).toBe(true)
	})

	it.each([
		["an empty", ""],
		["a relative", "relative-data"],
	])("ignores %s XDG_DATA_HOME", async (_, value) => {
		process.env.XDG_DATA_HOME = value
		await savedTokensFile()
		expect(
			fs.existsSync(path.join(home, ".local", "share", "Rein", "tokens.json")),
		).toBe(true)
	})
})
