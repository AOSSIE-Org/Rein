import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

describe("getUploadDir root selection", () => {
	let tempDir: string
	let homeDir: string
	let previousDataDir: string | undefined
	let loadServerConfig: typeof import("@/utils/configHelper.ts").loadServerConfig
	let saveServerConfig: typeof import("@/utils/configHelper.ts").saveServerConfig
	let getUploadDir: typeof import("@/utils/configHelper.ts").getUploadDir

	beforeEach(async () => {
		previousDataDir = process.env.REIN_DATA_DIR
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-root-"))
		homeDir = path.join(tempDir, "home")
		fs.mkdirSync(homeDir)
		process.env.REIN_DATA_DIR = path.join(tempDir, "config")
		vi.spyOn(os, "homedir").mockReturnValue(homeDir)
		vi.resetModules()
		;({ loadServerConfig, saveServerConfig, getUploadDir } = await import(
			"@/utils/configHelper.ts"
		))
	})

	afterEach(() => {
		if (previousDataDir === undefined) delete process.env.REIN_DATA_DIR
		else process.env.REIN_DATA_DIR = previousDataDir
		vi.restoreAllMocks()
		vi.resetModules()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it("creates and returns the documented default only when no directory is configured", () => {
		const defaultDir = path.join(homeDir, "Downloads", "ReinShared")
		expect(loadServerConfig().uploadDir).toBeUndefined()
		expect(getUploadDir()).toBe(defaultDir)
		expect(fs.statSync(defaultDir).isDirectory()).toBe(true)
	})

	it("keeps an unavailable explicit directory authoritative instead of switching to the default", () => {
		const blockingFile = path.join(tempDir, "not-a-directory")
		const configuredDir = path.join(blockingFile, "custom-share")
		const fallbackDir = path.join(homeDir, "Downloads", "ReinShared")
		fs.writeFileSync(blockingFile, "file")
		saveServerConfig({ uploadDir: configuredDir })

		expect(getUploadDir()).toBe(configuredDir)
		expect(fs.existsSync(fallbackDir)).toBe(false)
		expect(() => fs.realpathSync(configuredDir)).toThrow()
	})

	it("does not replace an explicitly configured regular file with the default", () => {
		const configuredFile = path.join(tempDir, "shared-file")
		const fallbackDir = path.join(homeDir, "Downloads", "ReinShared")
		fs.writeFileSync(configuredFile, "not a directory")
		saveServerConfig({ uploadDir: configuredFile })

		expect(getUploadDir()).toBe(configuredFile)
		expect(fs.statSync(configuredFile).isFile()).toBe(true)
		expect(fs.existsSync(fallbackDir)).toBe(false)
	})
})
