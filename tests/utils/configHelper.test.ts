import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

describe("getUploadDir", () => {
	let tempRoot = ""
	let prevDataDir: string | undefined

	beforeEach(() => {
		vi.resetModules()
		prevDataDir = process.env.REIN_DATA_DIR
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rein-config-test-"))
		process.env.REIN_DATA_DIR = path.join(tempRoot, "data")
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
		if (prevDataDir === undefined) {
			delete process.env.REIN_DATA_DIR
		} else {
			process.env.REIN_DATA_DIR = prevDataDir
		}
		if (tempRoot && fs.existsSync(tempRoot)) {
			fs.rmSync(tempRoot, { recursive: true, force: true })
		}
	})

	it("caches the ensured upload directory and avoids repeated mkdirSync calls", async () => {
		const fakeHome = path.join(tempRoot, "home")
		vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
		const mkdirSpy = vi.spyOn(fs, "mkdirSync")

		const { getUploadDir } = await import("@/utils/configHelper.ts")

		const expectedDir = path.resolve(
			path.join(fakeHome, "Downloads", "ReinShared"),
		)
		expect(getUploadDir()).toBe(expectedDir)

		const callsAfterFirst = mkdirSpy.mock.calls.filter(
			([dir]) => String(dir) === expectedDir,
		).length
		expect(callsAfterFirst).toBe(1)

		expect(getUploadDir()).toBe(expectedDir)
		expect(getUploadDir()).toBe(expectedDir)

		const callsAfterRepeat = mkdirSpy.mock.calls.filter(
			([dir]) => String(dir) === expectedDir,
		).length
		expect(callsAfterRepeat).toBe(1)
	})

	it("invalidates the cached upload directory when saveServerConfig updates config", async () => {
		const fakeHome = path.join(tempRoot, "home")
		vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
		const customDirA = path.resolve(path.join(tempRoot, "uploads-a"))
		const customDirB = path.resolve(path.join(tempRoot, "uploads-b"))

		const { getUploadDir, saveServerConfig } = await import(
			"@/utils/configHelper.ts"
		)

		saveServerConfig({ uploadDir: customDirA })
		const mkdirSpy = vi.spyOn(fs, "mkdirSync")

		expect(getUploadDir()).toBe(customDirA)
		expect(getUploadDir()).toBe(customDirA)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === customDirA),
		).toHaveLength(1)

		saveServerConfig({ uploadDir: customDirB })
		expect(getUploadDir()).toBe(customDirB)
		expect(getUploadDir()).toBe(customDirB)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === customDirB),
		).toHaveLength(1)
	})

	it("caches the fallback directory when creating configured uploadDir fails", async () => {
		const fakeHome = path.join(tempRoot, "home")
		vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
		const badDir = path.resolve(path.join(tempRoot, "bad-upload-dir"))
		const fallbackDir = path.resolve(
			path.join(fakeHome, "Downloads", "ReinShared"),
		)

		const { getUploadDir, saveServerConfig } = await import(
			"@/utils/configHelper.ts"
		)
		saveServerConfig({ uploadDir: badDir })

		const origMkdirSync = fs.mkdirSync.bind(fs)
		const mkdirSpy = vi
			.spyOn(fs, "mkdirSync")
			.mockImplementation((target, options) => {
				if (String(target) === badDir) {
					throw new Error("EACCES")
				}
				return origMkdirSync(target, options)
			})

		expect(getUploadDir()).toBe(fallbackDir)
		expect(getUploadDir()).toBe(fallbackDir)

		expect(warnSpy).toHaveBeenCalledTimes(1)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === badDir),
		).toHaveLength(1)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === fallbackDir),
		).toHaveLength(1)
	})

	it("invalidates cached fallback when saving the same uploadDir again", async () => {
		const fakeHome = path.join(tempRoot, "home")
		vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const recoverableDir = path.resolve(path.join(tempRoot, "recoverable-save"))
		const fallbackDir = path.resolve(
			path.join(fakeHome, "Downloads", "ReinShared"),
		)

		const { getUploadDir, saveServerConfig } = await import(
			"@/utils/configHelper.ts"
		)
		saveServerConfig({ uploadDir: recoverableDir })

		const origMkdirSync = fs.mkdirSync.bind(fs)
		const mkdirSpy = vi
			.spyOn(fs, "mkdirSync")
			.mockImplementation((target, options) => {
				if (String(target) === recoverableDir) {
					throw new Error("EACCES")
				}
				return origMkdirSync(target, options)
			})

		expect(getUploadDir()).toBe(fallbackDir)
		expect(getUploadDir()).toBe(fallbackDir)

		mkdirSpy.mockRestore()
		saveServerConfig({ uploadDir: recoverableDir })

		expect(getUploadDir()).toBe(recoverableDir)
		expect(fs.existsSync(recoverableDir)).toBe(true)
	})

	it("automatically retries and recovers a cached fallback after the retry window", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))

		const fakeHome = path.join(tempRoot, "home")
		vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const recoverableDir = path.resolve(path.join(tempRoot, "recoverable-ttl"))
		const fallbackDir = path.resolve(
			path.join(fakeHome, "Downloads", "ReinShared"),
		)

		const { UPLOAD_DIR_FALLBACK_RETRY_MS, getUploadDir, saveServerConfig } =
			await import("@/utils/configHelper.ts")
		saveServerConfig({ uploadDir: recoverableDir })

		let shouldFail = true
		const origMkdirSync = fs.mkdirSync.bind(fs)
		const mkdirSpy = vi
			.spyOn(fs, "mkdirSync")
			.mockImplementation((target, options) => {
				if (shouldFail && String(target) === recoverableDir) {
					throw new Error("EACCES")
				}
				return origMkdirSync(target, options)
			})

		expect(getUploadDir()).toBe(fallbackDir)
		expect(getUploadDir()).toBe(fallbackDir)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === recoverableDir),
		).toHaveLength(1)

		// Even once creatable, requests within the cooldown use the cached fallback.
		shouldFail = false
		vi.advanceTimersByTime(UPLOAD_DIR_FALLBACK_RETRY_MS - 1)
		expect(getUploadDir()).toBe(fallbackDir)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === recoverableDir),
		).toHaveLength(1)

		// After the cooldown elapses, the configured path is retried and cached on success.
		vi.advanceTimersByTime(1)
		expect(getUploadDir()).toBe(recoverableDir)
		expect(getUploadDir()).toBe(recoverableDir)
		expect(
			mkdirSpy.mock.calls.filter(([dir]) => String(dir) === recoverableDir),
		).toHaveLength(2)
	})
})
