import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	getUploadDir,
	saveServerConfig,
	validateUploadDir,
} from "@/utils/configHelper.ts"

describe("validateUploadDir", () => {
	let tempRoot: string

	beforeEach(() => {
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-dir-test-"))
	})

	afterEach(() => {
		vi.restoreAllMocks()
		fs.rmSync(tempRoot, { recursive: true, force: true })
	})

	it("rejects empty or whitespace-only paths", () => {
		expect(validateUploadDir("")).toMatchObject({ ok: false })
		expect(validateUploadDir("   ")).toMatchObject({ ok: false })
	})

	it("rejects paths containing NUL bytes", () => {
		const res = validateUploadDir(path.join(tempRoot, "bad\0dir"))
		expect(res.ok).toBe(false)
	})

	it("rejects the filesystem root", () => {
		const fsRoot = path.parse(tempRoot).root
		const res = validateUploadDir(fsRoot)
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("root")
		}
	})

	it("rejects the user home directory itself", () => {
		const res = validateUploadDir(os.homedir())
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("home")
		}
	})

	it("rejects an existing regular file", () => {
		const filePath = path.join(tempRoot, "not-a-dir.txt")
		fs.writeFileSync(filePath, "hello", "utf-8")

		const res = validateUploadDir(filePath)
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("directory")
		}
	})

	it("rejects a non-existent path whose parent is a regular file", () => {
		const filePath = path.join(tempRoot, "blocker.txt")
		fs.writeFileSync(filePath, "hello", "utf-8")

		const res = validateUploadDir(path.join(filePath, "nested"))
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("directory")
		}
	})

	it("rejects an unwritable existing directory", () => {
		const roDir = path.join(tempRoot, "readonly")
		fs.mkdirSync(roDir)

		const origAccess = fs.accessSync
		vi.spyOn(fs, "accessSync").mockImplementation((target, mode) => {
			if (
				path.resolve(String(target)) === path.resolve(fs.realpathSync(roDir))
			) {
				const err = Object.assign(new Error("EACCES"), { code: "EACCES" })
				throw err
			}
			return origAccess(target, mode)
		})

		const res = validateUploadDir(roDir)
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("writable")
		}
	})

	it("rejects a directory where probe file creation fails with EROFS", () => {
		const dir = path.join(tempRoot, "erofs-dir")
		fs.mkdirSync(dir)

		vi.spyOn(fs, "openSync").mockImplementation(() => {
			throw Object.assign(new Error("EROFS"), { code: "EROFS" })
		})

		const res = validateUploadDir(dir)
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("writable")
		}
	})

	it("rejects a non-existent directory under an unwritable parent", () => {
		const lockedParent = path.join(tempRoot, "locked-parent")
		fs.mkdirSync(lockedParent)

		const origAccess = fs.accessSync
		vi.spyOn(fs, "accessSync").mockImplementation((target, mode) => {
			if (
				path.resolve(String(target)) ===
				path.resolve(fs.realpathSync(lockedParent))
			) {
				throw Object.assign(new Error("EACCES"), { code: "EACCES" })
			}
			return origAccess(target, mode)
		})

		const res = validateUploadDir(
			path.join(lockedParent, "child", "grandchild"),
		)
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("writable")
		}
	})

	it("rejects a non-existent directory when parent denies subdirectory creation", () => {
		const parentDir = path.join(tempRoot, "no-mkdir-parent")
		fs.mkdirSync(parentDir)

		const origMkdir = fs.mkdirSync
		vi.spyOn(fs, "mkdirSync").mockImplementation((target, options) => {
			if (String(target).startsWith(fs.realpathSync(parentDir))) {
				throw Object.assign(new Error("EACCES"), { code: "EACCES" })
			}
			return origMkdir(target, options)
		})

		const res = validateUploadDir(path.join(parentDir, "new-uploads"))
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error.toLowerCase()).toContain("writable")
		}
	})

	it("rejects symlinks resolving to root, home, or broken targets", () => {
		const linkToRoot = path.join(tempRoot, "link-root")
		const linkToHome = path.join(tempRoot, "link-home")
		const brokenLink = path.join(tempRoot, "broken-link")

		let symlinksSupported = true
		try {
			fs.symlinkSync(path.parse(tempRoot).root, linkToRoot, "dir")
			fs.symlinkSync(os.homedir(), linkToHome, "dir")
			fs.symlinkSync(path.join(tempRoot, "does-not-exist"), brokenLink, "dir")
		} catch {
			// Symlink creation on Windows without Developer Mode requires elevation
			symlinksSupported = false
		}

		if (!symlinksSupported) return

		expect(validateUploadDir(linkToRoot).ok).toBe(false)
		expect(validateUploadDir(linkToHome).ok).toBe(false)
		expect(validateUploadDir(brokenLink).ok).toBe(false)
	})

	it("accepts a valid existing writable directory and leaves no probe files behind", () => {
		const validDir = path.join(tempRoot, "shared")
		fs.mkdirSync(validDir)

		const res = validateUploadDir(validDir)
		expect(res).toEqual({ ok: true, resolved: path.resolve(validDir) })
		expect(fs.readdirSync(validDir)).toEqual([])
	})

	it("accepts a non-existent subdirectory inside a writable directory", () => {
		const nested = path.join(tempRoot, "nested", "uploads")
		const res = validateUploadDir(nested)
		expect(res).toEqual({ ok: true, resolved: path.resolve(nested) })
	})
})

describe("getUploadDir", () => {
	let dataDir: string
	let tempRoot: string
	const origDataDir = process.env.REIN_DATA_DIR

	beforeEach(() => {
		dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-data-dir-"))
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-root-"))
		process.env.REIN_DATA_DIR = dataDir
	})

	afterEach(() => {
		vi.restoreAllMocks()
		if (origDataDir === undefined) {
			delete process.env.REIN_DATA_DIR
		} else {
			process.env.REIN_DATA_DIR = origDataDir
		}
		fs.rmSync(dataDir, { recursive: true, force: true })
		fs.rmSync(tempRoot, { recursive: true, force: true })
	})

	it("uses a valid configured uploadDir and creates it if needed", () => {
		const target = path.join(tempRoot, "custom-uploads")
		saveServerConfig({ uploadDir: target })

		const resolved = getUploadDir()
		expect(resolved).toBe(path.resolve(target))
		expect(fs.existsSync(resolved)).toBe(true)
	})

	it("falls back to default directory when persisted uploadDir is invalid", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
		saveServerConfig({ uploadDir: path.parse(tempRoot).root })

		const resolved = getUploadDir()
		const expectedDefault = path.resolve(
			path.join(os.homedir(), "Downloads", "ReinShared"),
		)
		expect(resolved).toBe(expectedDefault)
		expect(warnSpy).toHaveBeenCalled()
	})

	it("falls back to default directory when persisted uploadDir is not a string", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
		const configFile = path.join(dataDir, "server-config.json")
		fs.writeFileSync(configFile, JSON.stringify({ uploadDir: 123 }), "utf-8")

		const resolved = getUploadDir()
		const expectedDefault = path.resolve(
			path.join(os.homedir(), "Downloads", "ReinShared"),
		)
		expect(resolved).toBe(expectedDefault)
		expect(warnSpy).toHaveBeenCalled()
	})
})
