import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	getUploadDir,
	getWritableConfigPath,
	loadServerConfig,
	saveServerConfig,
} from "@/utils/configHelper.ts"

describe("configHelper utility", () => {
	let tempDir: string
	const originalEnv = { ...process.env }

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-config-test-"))
		process.env.REIN_DATA_DIR = tempDir
		// Clear module-level cache by saving an initial config
		saveServerConfig({})
	})

	afterEach(() => {
		vi.restoreAllMocks()
		process.env = { ...originalEnv }
		try {
			fs.rmSync(tempDir, { recursive: true, force: true })
		} catch {}
	})

	describe("getWritableConfigPath", () => {
		it("respects REIN_DATA_DIR environment variable priority", () => {
			const configPath = getWritableConfigPath()
			expect(configPath).toBe(path.join(tempDir, "server-config.json"))
			expect(fs.existsSync(tempDir)).toBe(true)
		})

		it("falls back to XDG_CONFIG_HOME when REIN_DATA_DIR is unset", () => {
			delete process.env.REIN_DATA_DIR
			const xdgDir = path.join(tempDir, "xdg")
			process.env.XDG_CONFIG_HOME = xdgDir

			const configPath = getWritableConfigPath()
			expect(configPath).toBe(path.join(xdgDir, "rein", "server-config.json"))
		})

		it("falls back to ~/.config/rein when XDG_CONFIG_HOME is also unset", () => {
			delete process.env.REIN_DATA_DIR
			delete process.env.XDG_CONFIG_HOME

			const homeDir = path.join(tempDir, "home")
			vi.spyOn(os, "homedir").mockReturnValue(homeDir)

			const configPath = getWritableConfigPath()
			expect(configPath).toBe(
				path.join(homeDir, ".config", "rein", "server-config.json"),
			)
		})
	})

	describe("loadServerConfig and saveServerConfig", () => {
		it("saves partial config atomically and reloads updated values", () => {
			saveServerConfig({
				sensitivity: 1.5,
				invertScroll: true,
				frontendPort: 3000,
			})

			const config = loadServerConfig()
			expect(config.sensitivity).toBe(1.5)
			expect(config.invertScroll).toBe(true)
			expect(config.frontendPort).toBe(3000)

			// Update another partial field
			saveServerConfig({
				sensitivity: 2.0,
			})

			const updated = loadServerConfig()
			expect(updated.sensitivity).toBe(2.0)
			expect(updated.invertScroll).toBe(true)
			expect(updated.frontendPort).toBe(3000)
		})

		it("returns empty object gracefully if config file is corrupted or invalid JSON", () => {
			const configPath = getWritableConfigPath()
			fs.writeFileSync(configPath, "{ invalid json ...", "utf-8")

			// Clear cache
			saveServerConfig({})
			fs.writeFileSync(configPath, "{ invalid json ...", "utf-8")

			// Re-import or force cache reload
			const reloaded = loadServerConfig()
			expect(typeof reloaded).toBe("object")
		})
	})

	describe("getUploadDir", () => {
		it("uses configured uploadDir when valid", () => {
			const customUploadDir = path.join(tempDir, "my-uploads")
			saveServerConfig({ uploadDir: customUploadDir })

			const dir = getUploadDir()
			expect(dir).toBe(path.resolve(customUploadDir))
			expect(fs.existsSync(dir)).toBe(true)
		})

		it("falls back to Downloads/ReinShared when uploadDir is not specified", () => {
			saveServerConfig({ uploadDir: undefined })
			const homeDir = path.join(tempDir, "mock-home")
			vi.spyOn(os, "homedir").mockReturnValue(homeDir)

			const dir = getUploadDir()
			expect(dir).toBe(
				path.resolve(path.join(homeDir, "Downloads", "ReinShared")),
			)
			expect(fs.existsSync(dir)).toBe(true)
		})
	})
})
