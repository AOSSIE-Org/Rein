import os from "node:os"

import crypto from "node:crypto"
import fs from "node:fs"
import { mkdir, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"

interface TokenEntry {
	token: string
	createdAt: number
	lastUsed: number
}

function resolveDataDir(): string {
	if (process.env.REIN_DATA_DIR) return process.env.REIN_DATA_DIR
	const platform = os.platform()
	if (platform === "win32") {
		return path.join(process.env.APPDATA ?? os.homedir(), "Rein")
	}
	if (platform === "darwin") {
		return path.join(os.homedir(), "Library", "Application Support", "Rein")
	}
	// Linux / other. The XDG spec says an empty or relative value means "use the default".
	const xdgData = process.env.XDG_DATA_HOME
	const base =
		xdgData && path.isAbsolute(xdgData)
			? xdgData
			: path.join(os.homedir(), ".local", "share")
	return path.join(base, "Rein")
}

const DATA_DIR = resolveDataDir()
const TOKENS_FILE = path.join(DATA_DIR, "tokens.json")
const EXPIRY_MS = 10 * 24 * 60 * 60 * 1000 // 10 days

let tokens: TokenEntry[] = []
let lastSaveTime = 0
let isSaving = false
let pendingSave = false
const SAVE_THROTTLE_MS = 60 * 1000 // 1 minute

function validateTokens(data: unknown): TokenEntry[] {
	if (!Array.isArray(data)) return []
	return data.filter(
		(t) =>
			typeof t.token === "string" &&
			typeof t.lastUsed === "number" &&
			typeof t.createdAt === "number",
	)
}

function load(): void {
	try {
		if (fs.existsSync(TOKENS_FILE)) {
			const raw = fs.readFileSync(TOKENS_FILE, "utf-8")
			tokens = validateTokens(JSON.parse(raw))
		}
	} catch {
		tokens = []
	}
}

async function save(force = false): Promise<void> {
	const now = Date.now()
	if (!force && now - lastSaveTime < SAVE_THROTTLE_MS) return
	if (isSaving) {
		// A save is in flight; re-run afterwards so the latest state is persisted.
		pendingSave = true
		return
	}

	const tmpFile = `${TOKENS_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`
	isSaving = true
	try {
		await mkdir(DATA_DIR, { recursive: true })
		// Write to a fresh temp file so mode 0o600 is always applied on POSIX,
		// then rename atomically to replace any existing tokens.json.
		await writeFile(tmpFile, JSON.stringify(tokens, null, 2), {
			encoding: "utf-8",
			mode: 0o600,
		})
		await rename(tmpFile, TOKENS_FILE)
		lastSaveTime = now
	} catch (e) {
		await unlink(tmpFile).catch(() => {})
		console.error("Failed to persist tokens:", e)
	} finally {
		isSaving = false
		if (pendingSave) {
			pendingSave = false
			void save(true)
		}
	}
}

function purgeExpired(): void {
	const now = Date.now()
	const before = tokens.length
	tokens = tokens.filter((t) => now - t.lastUsed < EXPIRY_MS)
	if (tokens.length !== before) save(true)
}

/**
 * Constant-time string comparison to prevent timing attacks.
 *
 * Both sides are hashed to a fixed-size digest first: comparing the strings
 * directly would need a length check, and returning early on a length
 * mismatch does the same work for every wrong-length guess while doing more
 * for a right-length one, which leaks the token length through timing.
 */
function timingSafeEqual(a: string, b: string): boolean {
	const digestA = crypto.createHash("sha256").update(a, "utf8").digest()
	const digestB = crypto.createHash("sha256").update(b, "utf8").digest()
	return crypto.timingSafeEqual(digestA, digestB)
}

/**
 * Store a token upon successful connection.
 * If it already exists, refresh its lastUsed timestamp.
 */
export function storeToken(token: string): void {
	purgeExpired()
	const existing = tokens.find((t) => timingSafeEqual(t.token, token))
	if (existing) {
		existing.lastUsed = Date.now()
	} else {
		const now = Date.now()
		tokens.push({ token, createdAt: now, lastUsed: now })
	}
	save(true)
}

/** Check if a token is already known/stored on the server. */
export function isKnownToken(token: string): boolean {
	purgeExpired()
	return tokens.some((t) => timingSafeEqual(t.token, token))
}

/** Refresh the lastUsed timestamp for a token. */
export function touchToken(token: string): void {
	const entry = tokens.find((t) => timingSafeEqual(t.token, token))
	if (entry) {
		entry.lastUsed = Date.now()
		save() // Throttled internally
	}
}

/** Returns the most recently used active token, if any. */
export function getActiveToken(): string | null {
	purgeExpired()
	if (tokens.length === 0) return null
	// Return the one used most recently
	const sorted = [...tokens].sort((a, b) => b.lastUsed - a.lastUsed)
	return sorted[0].token
}

/** Returns the active token, creating and storing a new one if none exists. */
export function getOrCreateActiveToken(): string {
	let token = getActiveToken()
	if (!token) {
		token = generateToken()
		storeToken(token)
	}
	return token
}

/** Check if any tokens exist yet (first-run detection). */
export function hasTokens(): boolean {
	purgeExpired()
	return tokens.length > 0
}

/** Generate a cryptographically random token. */
export function generateToken(): string {
	return crypto.randomUUID()
}

// Load persisted tokens on startup
load()
