import { createRequire } from "node:module"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"

const require = createRequire(import.meta.url)

// Mock Electron module before requiring electron/main.cjs
const Module = require("node:module") as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown
}
const origLoad = Module._load
Module._load = function (request: string, parent: unknown, isMain: boolean) {
	if (request === "electron") {
		return {
			app: {
				isPackaged: false,
				getPath: () => "/tmp/rein-test",
				requestSingleInstanceLock: () => true,
				whenReady: () => new Promise(() => {}),
				on: vi.fn(),
				quit: vi.fn(),
			},
			BrowserWindow: vi.fn(),
			utilityProcess: { fork: vi.fn() },
			dialog: { showErrorBox: vi.fn() },
		}
	}
	return origLoad.call(this, request, parent, isMain)
}

const { getDevServerUrl, resolveServerPath, resolveIconPath } =
	require("../../electron/main.cjs") as {
		getDevServerUrl: (
			isPackaged?: boolean,
			env?: Record<string, string | undefined>,
		) => string | undefined
		resolveServerPath: (
			resourcesPath?: string,
			baseDir?: string,
			existsSyncFn?: (p: string) => boolean,
		) => string
		resolveIconPath: (
			resourcesPath?: string,
			baseDir?: string,
			existsSyncFn?: (p: string) => boolean,
		) => string | undefined
	}

Module._load = origLoad

describe("electron/main.cjs helpers", () => {
	it("prefers packaged server path when present", () => {
		const packaged = path.join(
			"/res",
			"app.asar.unpacked",
			".output",
			"server",
			"index.mjs",
		)
		const result = resolveServerPath("/res", "/repo", (p) => p === packaged)
		expect(result).toBe(packaged)
	})

	it("falls back to local .output/server/index.mjs when packaged path is missing", () => {
		const local = path.join("/repo", ".output", "server", "index.mjs")
		const result = resolveServerPath("/res", "/repo", (p) => p === local)
		expect(result).toBe(local)
	})

	it("returns packaged path when neither server file exists", () => {
		const packaged = path.join(
			"/res",
			"app.asar.unpacked",
			".output",
			"server",
			"index.mjs",
		)
		const result = resolveServerPath("/res", "/repo", () => false)
		expect(result).toBe(packaged)
	})

	it("prefers packaged icon and falls back to local icon", () => {
		const packagedIcon = path.join(
			"/res",
			"app.asar.unpacked",
			".output",
			"public",
			"app_icon",
			"Icon512.png",
		)
		const localIcon = path.join("/repo", "public", "app_icon", "Icon512.png")

		expect(resolveIconPath("/res", "/repo", (p) => p === packagedIcon)).toBe(
			packagedIcon,
		)
		expect(resolveIconPath("/res", "/repo", (p) => p === localIcon)).toBe(
			localIcon,
		)
		expect(resolveIconPath("/res", "/repo", () => false)).toBeUndefined()
	})

	it("only enables VITE_DEV_SERVER_URL when unpackaged", () => {
		expect(
			getDevServerUrl(false, { VITE_DEV_SERVER_URL: "http://localhost:3000" }),
		).toBe("http://localhost:3000")
		expect(
			getDevServerUrl(true, { VITE_DEV_SERVER_URL: "http://localhost:3000" }),
		).toBeUndefined()
		expect(getDevServerUrl(false, {})).toBeUndefined()
	})
})
