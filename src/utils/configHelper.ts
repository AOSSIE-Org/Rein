import crypto from "node:crypto"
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
}

export type UploadDirValidationResult =
	| { ok: true; resolved: string }
	| { ok: false; error: string }

let cachedConfig: ServerConfig | null = null
let cachedConfigPath: string | null = null

function getErrnoCode(err: unknown): string | undefined {
	if (
		typeof err === "object" &&
		err !== null &&
		"code" in err &&
		typeof err.code === "string"
	) {
		return err.code
	}
	return undefined
}

function normalizeForComparison(targetPath: string): string {
	const resolved = path.resolve(targetPath)
	const root = path.parse(resolved).root
	const trailingSep = process.platform === "win32" ? /[\\/]+$/ : /\/+$/
	const stripped =
		resolved.length > root.length ? resolved.replace(trailingSep, "") : resolved
	return process.platform === "win32" ? stripped.toLowerCase() : stripped
}

function isFilesystemRoot(targetPath: string): boolean {
	const resolved = path.resolve(targetPath)
	return (
		normalizeForComparison(resolved) ===
		normalizeForComparison(path.parse(resolved).root)
	)
}

function isHomeDirectory(targetPath: string): boolean {
	const home = os.homedir()
	if (!home) return false
	const targetNorm = normalizeForComparison(targetPath)
	if (targetNorm === normalizeForComparison(home)) {
		return true
	}
	try {
		const realHome = fs.realpathSync(home)
		if (targetNorm === normalizeForComparison(realHome)) {
			return true
		}
	} catch {
		// Ignore when homedir does not exist on disk
	}
	return false
}

function isDirectoryWritable(dirPath: string): boolean {
	try {
		fs.accessSync(
			dirPath,
			fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
		)
	} catch {
		return false
	}

	// Probe with an exclusive temp file so Windows NTFS ACLs and read-only mounts are caught reliably
	const probePath = path.join(
		dirPath,
		`.rein-write-probe-${crypto.randomUUID()}`,
	)
	let fd: number | null = null
	try {
		fd = fs.openSync(probePath, "wx", 0o600)
		return true
	} catch {
		return false
	} finally {
		if (fd !== null) {
			try {
				fs.closeSync(fd)
			} catch {}
		}
		try {
			fs.unlinkSync(probePath)
		} catch {}
	}
}

function canCreateWritableSubdirectory(ancestorDir: string): boolean {
	try {
		fs.accessSync(
			ancestorDir,
			fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
		)
	} catch {
		return false
	}

	// Probe subdirectory creation and file write (Windows separates FILE_ADD_SUBDIRECTORY from FILE_ADD_FILE)
	const probeDir = path.join(
		ancestorDir,
		`.rein-dir-probe-${crypto.randomUUID()}`,
	)
	let created = false
	try {
		fs.mkdirSync(probeDir, { mode: 0o700 })
		created = true
		return isDirectoryWritable(probeDir)
	} catch {
		return false
	} finally {
		if (created) {
			try {
				fs.rmSync(probeDir, { recursive: true, force: true })
			} catch {}
		}
	}
}

export function validateUploadDir(rawPath: string): UploadDirValidationResult {
	const trimmed = rawPath.trim()
	if (!trimmed) {
		return { ok: false, error: "Upload directory path cannot be empty" }
	}
	if (trimmed.includes("\0")) {
		return {
			ok: false,
			error: "Upload directory path contains invalid characters",
		}
	}

	const resolved = path.resolve(trimmed)

	if (isFilesystemRoot(resolved)) {
		return {
			ok: false,
			error: "Upload directory cannot be the filesystem root",
		}
	}

	if (isHomeDirectory(resolved)) {
		return {
			ok: false,
			error: "Upload directory cannot be the home directory",
		}
	}

	let exists = false
	try {
		fs.lstatSync(resolved)
		exists = true
	} catch (err) {
		const code = getErrnoCode(err)
		if (code === "ENOTDIR") {
			return {
				ok: false,
				error: "Upload directory parent path is not a directory",
			}
		}
		if (code !== "ENOENT") {
			return {
				ok: false,
				error: "Upload directory is not accessible",
			}
		}
	}

	if (exists) {
		let stat: fs.Stats
		try {
			stat = fs.statSync(resolved)
		} catch (err) {
			if (getErrnoCode(err) === "ENOENT") {
				return {
					ok: false,
					error: "Upload directory is a broken symbolic link",
				}
			}
			return {
				ok: false,
				error: "Upload directory is not accessible",
			}
		}

		if (!stat.isDirectory()) {
			return {
				ok: false,
				error: "Upload directory must be a directory, not a file",
			}
		}

		let realTarget: string
		try {
			realTarget = fs.realpathSync(resolved)
		} catch {
			return {
				ok: false,
				error: "Upload directory could not be resolved",
			}
		}

		if (isFilesystemRoot(realTarget)) {
			return {
				ok: false,
				error: "Upload directory cannot resolve to the filesystem root",
			}
		}

		if (isHomeDirectory(realTarget)) {
			return {
				ok: false,
				error: "Upload directory cannot resolve to the home directory",
			}
		}

		if (!isDirectoryWritable(realTarget)) {
			return {
				ok: false,
				error: "Upload directory is not writable",
			}
		}

		return { ok: true, resolved }
	}

	// Target does not exist yet: verify nearest existing ancestor is a writable directory
	let current = path.dirname(resolved)
	for (;;) {
		try {
			fs.lstatSync(current)
		} catch (err) {
			const code = getErrnoCode(err)
			if (code === "ENOTDIR") {
				return {
					ok: false,
					error: "Upload directory parent path is not a directory",
				}
			}
			if (code !== "ENOENT") {
				return {
					ok: false,
					error: "Upload directory parent path is not accessible",
				}
			}
			const parent = path.dirname(current)
			if (parent === current) {
				return {
					ok: false,
					error: "Upload directory parent path does not exist",
				}
			}
			current = parent
			continue
		}

		let ancestorStat: fs.Stats
		try {
			ancestorStat = fs.statSync(current)
		} catch (err) {
			if (getErrnoCode(err) === "ENOENT") {
				return {
					ok: false,
					error: "Upload directory parent path is a broken symbolic link",
				}
			}
			return {
				ok: false,
				error: "Upload directory parent path is not accessible",
			}
		}

		if (!ancestorStat.isDirectory()) {
			return {
				ok: false,
				error: "Upload directory parent path is not a directory",
			}
		}

		let realAncestor: string
		try {
			realAncestor = fs.realpathSync(current)
		} catch {
			return {
				ok: false,
				error: "Upload directory parent path could not be resolved",
			}
		}

		if (!canCreateWritableSubdirectory(realAncestor)) {
			return {
				ok: false,
				error: "Upload directory is not writable",
			}
		}

		return { ok: true, resolved }
	}
}

export function getUploadDir(): string {
	const cfg = loadServerConfig()
	const defaultDir = path.join(os.homedir(), "Downloads", "ReinShared")
	const persistedUploadDir: unknown = cfg.uploadDir

	if (persistedUploadDir !== undefined && persistedUploadDir !== null) {
		if (typeof persistedUploadDir !== "string") {
			console.warn(
				`Ignoring non-string configured upload directory (${typeof persistedUploadDir}); falling back to default`,
			)
		} else {
			const rawDir = persistedUploadDir.trim()
			if (rawDir) {
				const check = validateUploadDir(rawDir)
				if (check.ok) {
					try {
						fs.mkdirSync(check.resolved, { recursive: true })
						return check.resolved
					} catch (err) {
						console.warn(
							`Failed to create configured upload directory ${check.resolved}:`,
							err,
						)
					}
				} else {
					console.warn(
						`Ignoring invalid configured upload directory ${rawDir}: ${check.error}`,
					)
				}
			}
		}
	}

	const fallbackResolved = path.resolve(defaultDir)
	try {
		fs.mkdirSync(fallbackResolved, { recursive: true })
		return fallbackResolved
	} catch {
		return fallbackResolved
	}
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

	const xdgConfig = process.env.XDG_CONFIG_HOME
	const base = xdgConfig ?? path.join(os.homedir(), ".config")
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
	const configPath = getWritableConfigPath()
	if (cachedConfig && cachedConfigPath === configPath) return cachedConfig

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
	cachedConfigPath = configPath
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
	cachedConfigPath = null
}
