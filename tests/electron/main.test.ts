import { createRequire } from "node:module"
import http from "node:http"
import net from "node:net"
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
	isPortFree,
	findAvailablePort,
	waitForServer,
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
	isPortFree: (port: number) => Promise<boolean>
	findAvailablePort: (
		startPort: number,
		isFree?: (port: number) => Promise<boolean>,
		maxAttempts?: number,
	) => Promise<number>
	waitForServer: (
		url: string,
		launchId: string,
		timeoutMs?: number,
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

	async function withServer(
		headers: Record<string, string>,
		run: (url: string) => Promise<void>,
	) {
		const server = http.createServer((_req, res) => {
			res.writeHead(200, headers).end("page")
		})
		await new Promise<void>((resolve) =>
			server.listen({ port: 0, host: "127.0.0.1" }, resolve),
		)
		const { port } = server.address() as net.AddressInfo
		try {
			await run(`http://127.0.0.1:${port}`)
		} finally {
			server.closeAllConnections()
			await new Promise((resolve) => server.close(resolve))
		}
	}

	it("is ready when its own server replies", async () => {
		await withServer({ "X-Rein-Launch-Id": "mine" }, async (url) => {
			await expect(waitForServer(url, "mine", 2000)).resolves.toBeUndefined()
		})
	})

	it.each<Record<string, string>>([{}, { "X-Rein-Launch-Id": "other" }])(
		"does not accept a reply from another program (%o)",
		async (headers) => {
			await withServer(headers, async (url) => {
				await expect(waitForServer(url, "mine", 300)).rejects.toThrow(
					"Server did not respond within 300ms",
				)
			})
		},
	)

	it("keeps retrying until its own server replies", async () => {
		let requests = 0
		const server = http.createServer((_req, res) => {
			requests++
			const id = requests === 1 ? "other" : "mine"
			res.writeHead(200, { "X-Rein-Launch-Id": id }).end("page")
		})
		await new Promise<void>((resolve) =>
			server.listen({ port: 0, host: "127.0.0.1" }, resolve),
		)
		const { port } = server.address() as net.AddressInfo
		try {
			await expect(
				waitForServer(`http://127.0.0.1:${port}`, "mine", 3000),
			).resolves.toBeUndefined()
			expect(requests).toBe(2)
		} finally {
			server.closeAllConnections()
			await new Promise((resolve) => server.close(resolve))
		}
	})

	it("closes each reply from a program that never stops sending", async () => {
		let requests = 0
		let open = 0
		let mostOpen = 0
		const server = http.createServer((_req, res) => {
			requests++
			mostOpen = Math.max(mostOpen, ++open)
			const stream = setInterval(() => res.write("data"), 20)
			res.on("close", () => {
				clearInterval(stream)
				open--
			})
		})
		await new Promise<void>((resolve) =>
			server.listen({ port: 0, host: "127.0.0.1" }, resolve),
		)
		const { port } = server.address() as net.AddressInfo
		try {
			await expect(
				waitForServer(`http://127.0.0.1:${port}`, "mine", 1300),
			).rejects.toThrow("Server did not respond within 1300ms")
			expect(requests).toBeGreaterThan(1)
			expect(mostOpen).toBe(1)
			await vi.waitFor(() => expect(open).toBe(0))
		} finally {
			server.closeAllConnections()
			await new Promise((resolve) => server.close(resolve))
		}
	})

	it("keeps the configured port when it is free", async () => {
		await expect(findAvailablePort(3000, async () => true)).resolves.toBe(3000)
	})

	it("moves to the next free port when the configured one is in use", async () => {
		await expect(
			findAvailablePort(3000, async (port) => port > 3001),
		).resolves.toBe(3002)
	})

	it("fails with a clear error when no port is free", async () => {
		await expect(findAvailablePort(3000, async () => false, 3)).rejects.toThrow(
			"No free port found between 3000 and 3002",
		)
	})

	it("never goes past the last valid port", async () => {
		await expect(findAvailablePort(65534, async () => false)).rejects.toThrow(
			"No free port found between 65534 and 65535",
		)
	})

	it.each([undefined, "0.0.0.0", "127.0.0.1"])(
		"detects a port used by a server listening on %s",
		async (host) => {
			const other = net.createServer()
			await new Promise<void>((resolve) =>
				other.listen({ port: 0, host }, resolve),
			)
			const { port } = other.address() as net.AddressInfo
			try {
				await expect(isPortFree(port)).resolves.toBe(false)
			} finally {
				await new Promise((resolve) => other.close(resolve))
			}
			await expect(isPortFree(port)).resolves.toBe(true)
		},
	)
})
