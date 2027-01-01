import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export interface ServerConfig {
	host?: string
	frontendPort?: number
	address?: string
	inputThrottleMs?: number
	sensitivity?: number
	invertScroll?: boolean
	verboseLogs?: boolean
	/** framerate: null = dynamic frame rate. */
	framerate?: number | null
	streamQuality?: "performance" | "intermediate" | "quality"
	audioSource?: string
	version?: string
	uploadDir?: string
	/**
	 * displayMode: "duplicate" (mirror) or "extended" (virtual workspace)
	 */
	displayMode?: "duplicate" | "extended"
	/**
	 * monitorIndex: 0 = primary/mirror display, 1+ = secondary/extended
	 */
	monitorIndex?: number
}

export interface ActiveDisplayState {
	displayMode: "duplicate" | "extended"
	monitorIndex: number
}

let activeDisplayState: ActiveDisplayState | null = null

/**
 * Sets runtime active capture state (e.g., startup or fallback) without
 * mutating the user's saved server-config.json preferences.
 */
export function setActiveDisplayState(state: ActiveDisplayState | null): void {
	activeDisplayState = state
}

/**
 * Returns the active capture display state if GStreamer is running, or null.
 */
export function getActiveDisplayState(): ActiveDisplayState | null {
	return activeDisplayState
}

export function resolveDisplayConfig(cfg: ServerConfig): {
	displayMode: "duplicate" | "extended"
	monitorIndex: number
} {
	const displayMode =
		cfg.displayMode ??
		(cfg.monitorIndex && cfg.monitorIndex > 0 ? "extended" : "duplicate")
	const monitorIndex =
		displayMode === "extended"
			? typeof cfg.monitorIndex === "number" && cfg.monitorIndex > 0
				? cfg.monitorIndex
				: 1
			: 0
	return { displayMode, monitorIndex }
}
let cachedConfig: ServerConfig | null = null

export function getUploadDir(): string {
	const cfg = loadServerConfig()
	const defaultDir = path.join(os.homedir(), "Downloads", "ReinShared")
	const rawDir = cfg.uploadDir?.trim() || defaultDir
	const resolved = path.resolve(rawDir)

	try {
		fs.mkdirSync(resolved, { recursive: true })
		return resolved
	} catch (err) {
		console.warn(
			`Failed to create configured upload directory ${resolved}:`,
			err,
		)
		try {
			const fallbackResolved = path.resolve(defaultDir)
			fs.mkdirSync(fallbackResolved, { recursive: true })
			return fallbackResolved
		} catch {
			return resolved
		}
	}
}

export interface UploadDirCheck {
	ok: boolean
	value?: string
	error?: string
}

/**
 * Checks a user-supplied shared directory before it is persisted.
 *
 * Rejects paths that cannot hold shared files: filesystem roots, the home
 * directory itself, relative paths, paths that exist but are not a writable
 * directory, and paths that cannot be created.
 */
export function validateUploadDir(raw: string): UploadDirCheck {
	const trimmed = raw.trim()
	if (!trimmed) {
		return { ok: false, error: "Shared directory must not be empty" }
	}
	if (trimmed.includes("\0")) {
		return {
			ok: false,
			error: "Shared directory contains an invalid character",
		}
	}
	if (!path.isAbsolute(trimmed)) {
		return { ok: false, error: "Shared directory must be an absolute path" }
	}

	const resolved = path.resolve(trimmed)
	if (resolved === path.parse(resolved).root) {
		return { ok: false, error: "Shared directory cannot be a filesystem root" }
	}
	if (resolved === path.resolve(os.homedir())) {
		return {
			ok: false,
			error: "Shared directory cannot be your home directory",
		}
	}

	try {
		if (!fs.statSync(resolved).isDirectory()) {
			return { ok: false, error: "Shared directory is not a directory" }
		}
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
			return { ok: false, error: "Shared directory is not accessible" }
		}
		try {
			fs.mkdirSync(resolved, { recursive: true })
		} catch {
			return { ok: false, error: "Shared directory could not be created" }
		}
	}

	try {
		fs.accessSync(resolved, fs.constants.W_OK)
	} catch {
		return { ok: false, error: "Shared directory is not writable" }
	}

	return { ok: true, value: resolved }
}

export function getServerConfigPath(): string | null {
	const candidates: string[] = []

	// Electron resourcesPath if packaged
	const resourcesPath = (process as unknown as { resourcesPath?: string })
		.resourcesPath
	if (resourcesPath) {
		candidates.push(
			path.join(resourcesPath, "src", "server-config.json"),
			path.join(resourcesPath, "server-config.json"),
		)
	}

	// Current working directory
	const cwd = process.cwd()
	candidates.push(
		path.join(cwd, "src", "server-config.json"),
		path.join(cwd, "server-config.json"),
	)

	// Relative to current module file
	try {
		const currentDir = path.dirname(fileURLToPath(import.meta.url))
		candidates.push(
			path.join(currentDir, "..", "server-config.json"),
			path.join(currentDir, "..", "..", "src", "server-config.json"),
			path.join(currentDir, "..", "..", "server-config.json"),
		)
	} catch {}

	for (const candidate of candidates) {
		try {
			if (fs.existsSync(candidate)) {
				return candidate
			}
		} catch {}
	}

	return null
}

/**
 * Returns the writable directory for user-owned runtime config.
 * Priority: REIN_DATA_DIR env → XDG_CONFIG_HOME/rein → ~/.config/rein
 * Always writable; created on demand.
 */
function getWritableConfigDir(): string {
	if (process.env.REIN_DATA_DIR) return process.env.REIN_DATA_DIR

	// The XDG spec says an empty or relative value means "use the default".
	const xdgConfig = process.env.XDG_CONFIG_HOME
	const base =
		xdgConfig && path.isAbsolute(xdgConfig)
			? xdgConfig
			: path.join(os.homedir(), ".config")
	return path.join(base, "rein")
}

/**
 * Returns the writable path for server-config.json, seeding it from the
 * bundled read-only copy if it doesn't exist yet.
 */
export function getWritableConfigPath(): string {
	const dir = getWritableConfigDir()
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
	const writablePath = path.join(dir, "server-config.json")

	// Seed from bundled defaults on first run
	if (!fs.existsSync(writablePath)) {
		const bundledPath = getServerConfigPath()
		if (bundledPath) {
			try {
				fs.copyFileSync(bundledPath, writablePath)
			} catch {}
		}
	}
	return writablePath
}

export function loadServerConfig(): ServerConfig {
	if (cachedConfig) return cachedConfig

	const configPath = getWritableConfigPath()

	try {
		const raw = fs.readFileSync(configPath, "utf-8")
		const parsed: unknown = JSON.parse(raw)
		cachedConfig =
			parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
				? (parsed as ServerConfig)
				: {}
	} catch {
		cachedConfig = {}
	}
	return cachedConfig
}

/**
 * Merges partial fields into user-writable server-config.json and clears the in-memory cache
 * so the next loadServerConfig() call reads the updated file.
 */
export function saveServerConfig(partial: Partial<ServerConfig>): void {
	const writePath = getWritableConfigPath()
	const tmpPath = `${writePath}.tmp`

	const existing = loadServerConfig()
	const merged = { ...existing, ...partial }
	fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), {
		encoding: "utf-8",
		mode: 0o600,
	})
	fs.renameSync(tmpPath, writePath)
	cachedConfig = null
}
