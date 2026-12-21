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
})
