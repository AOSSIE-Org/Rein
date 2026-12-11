import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getWritableConfigPath } from "@/utils/configHelper"

describe("getWritableConfigPath", () => {
	const savedEnv = {
		REIN_DATA_DIR: process.env.REIN_DATA_DIR,
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
	}
	let home: string

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "rein-config-"))
		vi.spyOn(os, "homedir").mockReturnValue(home)
		Reflect.deleteProperty(process.env, "REIN_DATA_DIR")
		Reflect.deleteProperty(process.env, "XDG_CONFIG_HOME")
	})

	afterEach(() => {
		vi.restoreAllMocks()
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) Reflect.deleteProperty(process.env, key)
			else process.env[key] = value
		}
		fs.rmSync(home, { recursive: true, force: true })
	})

	it("uses ~/.config/rein when XDG_CONFIG_HOME is unset", () => {
		expect(getWritableConfigPath()).toBe(
			path.join(home, ".config", "rein", "server-config.json"),
		)
	})

	it("uses XDG_CONFIG_HOME when it is an absolute path", () => {
		const xdg = path.join(home, "xdg-config")
		process.env.XDG_CONFIG_HOME = xdg
		expect(getWritableConfigPath()).toBe(
			path.join(xdg, "rein", "server-config.json"),
		)
	})

	it.each([
		["an empty", ""],
		["a relative", "relative-config"],
	])("ignores %s XDG_CONFIG_HOME", (_, value) => {
		process.env.XDG_CONFIG_HOME = value
		expect(getWritableConfigPath()).toBe(
			path.join(home, ".config", "rein", "server-config.json"),
		)
	})
})
