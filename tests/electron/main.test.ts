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

const {
	getDevServerUrl,
	resolveServerPath,
	resolveIconPath,
	stopServerProcess,
} = require("../../electron/main.cjs") as {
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
	stopServerProcess: (
		proc?: {
			once: (event: string, listener: () => void) => void
			off?: (event: string, listener: () => void) => void
			postMessage?: (message: unknown) => void
			kill: () => void
		} | null,
		timeoutMs?: number,
		onShutdownStart?: () => void,
		gracePeriodMs?: number,
	) => Promise<void>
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

describe("electron/main.cjs stopServerProcess", () => {
	it("resolves immediately when no server process is running", async () => {
		await expect(stopServerProcess(null)).resolves.toBeUndefined()
	})

	it("requests graceful IPC shutdown and waits for exit without force-killing", async () => {
		const { EventEmitter } = require("node:events")
		const proc = new EventEmitter() as InstanceType<typeof EventEmitter> & {
			postMessage: ReturnType<typeof vi.fn>
			kill: ReturnType<typeof vi.fn>
		}
		proc.postMessage = vi.fn()
		proc.kill = vi.fn()
		const onShutdownStart = vi.fn()

		let settled = false
		const done = stopServerProcess(proc, 500, onShutdownStart).then(() => {
			settled = true
		})

		await Promise.resolve()
		expect(onShutdownStart).toHaveBeenCalledTimes(1)
		expect(proc.postMessage).toHaveBeenCalledWith({ type: "shutdown" })
		expect(settled).toBe(false)

		proc.emit("exit", 0)
		await done

		expect(settled).toBe(true)
		expect(proc.kill).not.toHaveBeenCalled()
	})

	it("falls back to kill() on timeout and resolves once exit arrives", async () => {
		vi.useFakeTimers()
		try {
			const { EventEmitter } = require("node:events")
			const proc = new EventEmitter() as InstanceType<typeof EventEmitter> & {
				postMessage: ReturnType<typeof vi.fn>
				kill: ReturnType<typeof vi.fn>
			}
			proc.postMessage = vi.fn()
			proc.kill = vi.fn()

			let settled = false
			const done = stopServerProcess(proc, 250, vi.fn(), 300).then(() => {
				settled = true
			})
			expect(proc.postMessage).toHaveBeenCalledWith({ type: "shutdown" })
			expect(proc.kill).not.toHaveBeenCalled()

			await vi.advanceTimersByTimeAsync(250)
			expect(proc.kill).toHaveBeenCalledTimes(1)
			expect(settled).toBe(false)

			proc.emit("exit", 0)
			await done
			expect(settled).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})

	it("settles after the grace period even if exit never fires", async () => {
		vi.useFakeTimers()
		try {
			const { EventEmitter } = require("node:events")
			const proc = new EventEmitter() as InstanceType<typeof EventEmitter> & {
				postMessage: ReturnType<typeof vi.fn>
				kill: ReturnType<typeof vi.fn>
			}
			proc.postMessage = vi.fn()
			proc.kill = vi.fn()

			let settled = false
			const done = stopServerProcess(proc, 250, vi.fn(), 300).then(() => {
				settled = true
			})

			await vi.advanceTimersByTimeAsync(250)
			expect(proc.kill).toHaveBeenCalledTimes(1)
			expect(settled).toBe(false)

			await vi.advanceTimersByTimeAsync(300)
			await done
			expect(settled).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})
})
