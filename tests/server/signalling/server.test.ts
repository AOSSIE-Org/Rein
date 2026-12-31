import type { IncomingMessage, ServerResponse } from "node:http"
import { PassThrough } from "node:stream"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { saveServerConfig, updateConfig, gstStop, webrtcShutdown } = vi.hoisted(
	() => ({
		saveServerConfig: vi.fn(),
		updateConfig: vi.fn(),
		gstStop: vi.fn(() => Promise.resolve()),
		webrtcShutdown: vi.fn(() => Promise.resolve()),
	}),
)

vi.mock("@/utils/logger.ts", () => ({
	default: {
		add: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}))

vi.mock("@/utils/configHelper.ts", () => ({
	loadServerConfig: () => ({ frontendPort: 3000 }),
	saveServerConfig,
	getUploadDir: () => "uploads",
}))

vi.mock("@/server/tokenStore.ts", () => ({
	getOrCreateActiveToken: () => "token",
	isKnownToken: () => false,
}))

// Keep GStreamer, WebRTC, native input and the clipboard out of the test.
vi.mock("@/server/gstreamer/gstManager.ts", () => ({
	GstManager: class {
		setOnError = vi.fn()
		start = vi.fn(() => Promise.resolve())
		stop = gstStop
		isRunning() {
			return true
		}
		getLastError() {
			return null
		}
	},
	probeGstreamer: () => ({ ok: true }),
}))

vi.mock("@/server/signalling/webRTC.ts", () => ({
	WebRTCManager: class {
		updateConfig = updateConfig
		hasError() {
			return false
		}
		shutdown = webrtcShutdown
	},
}))

vi.mock("@/server/InputHandler.ts", () => ({
	probeInputInjector: () => ({ ok: true }),
	clearInputInjectorProbeCache: vi.fn(),
}))

vi.mock("@/server/clipboard.ts", () => ({
	getSystemClipboard: () => Promise.resolve(""),
	setSystemClipboard: () => Promise.resolve(),
}))

describe("POST /api/config", () => {
	type ApiHandler = (req: IncomingMessage, res: ServerResponse) => void
	let handleApiRequest: ApiHandler

	beforeAll(async () => {
		const { attachSignalingRoutes } = await import(
			"@/server/signalling/server.ts"
		)
		attachSignalingRoutes({
			middlewares: {
				use: (fn: ApiHandler) => {
					handleApiRequest = fn
				},
			},
		})
	})

	beforeEach(() => {
		saveServerConfig.mockClear()
		updateConfig.mockClear()
	})

	/** Sends a loopback POST /api/config and resolves with status and parsed JSON body. */
	function postConfigResponse(body: unknown): Promise<{
		status: number
		body: { ok?: boolean; error?: string }
	}> {
		return new Promise((resolve) => {
			const req = Object.assign(new PassThrough(), {
				url: "/api/config",
				method: "POST",
				headers: { "content-type": "application/json" },
				socket: { remoteAddress: "127.0.0.1" },
			})
			let status = 0
			let raw = ""
			const res = {
				writeHead: (code: number) => {
					status = code
				},
				end: (chunk?: string) => {
					if (chunk) raw += chunk
					resolve({
						status,
						body: raw
							? (JSON.parse(raw) as { ok?: boolean; error?: string })
							: {},
					})
				},
			}
			handleApiRequest(
				req as unknown as IncomingMessage,
				res as unknown as ServerResponse,
			)
			req.end(JSON.stringify(body))
		})
	}

	/** Sends a loopback POST /api/config and resolves with the status code. */
	function postConfig(body: unknown): Promise<number> {
		return postConfigResponse(body).then((r) => r.status)
	}

	describe("frontendPort", () => {
		it("saves a valid port", async () => {
			expect(await postConfig({ frontendPort: 3005 })).toBe(200)
			expect(saveServerConfig).toHaveBeenCalledWith({ frontendPort: 3005 })
			expect(updateConfig).not.toHaveBeenCalled()
		})

		it.each([0, 65536, 3000.5, "3005", null])(
			"ignores an invalid port: %s",
			async (frontendPort) => {
				expect(await postConfig({ frontendPort })).toBe(200)
				expect(saveServerConfig).not.toHaveBeenCalled()
				expect(updateConfig).not.toHaveBeenCalled()
			},
		)
	})

	describe("input settings", () => {
		it("forwards validated input settings and sessionId", async () => {
			const res = await postConfigResponse({
				sensitivity: 2.5,
				invertScroll: true,
				acceleration: false,
				screenWidth: 2560,
				screenHeight: 1440,
				sessionId: "session-1",
			})
			expect(res).toEqual({ status: 200, body: { ok: true } })
			expect(updateConfig).toHaveBeenCalledWith(
				{
					sensitivity: 2.5,
					invertScroll: true,
					acceleration: false,
					screenWidth: 2560,
					screenHeight: 1440,
				},
				"session-1",
			)
		})

		it("drops unknown keys before forwarding to WebRTCManager", async () => {
			const res = await postConfigResponse({
				sensitivity: 2.0,
				unknownField: "drop-me",
			})
			expect(res).toEqual({ status: 200, body: { ok: true } })
			expect(updateConfig).toHaveBeenCalledWith({ sensitivity: 2.0 }, undefined)
		})

		it("does not call updateConfig when only unknown keys are sent", async () => {
			const res = await postConfigResponse({ unknownField: 123 })
			expect(res).toEqual({ status: 200, body: { ok: true } })
			expect(updateConfig).not.toHaveBeenCalled()
		})

		it.each([
			{ sensitivity: "fast" },
			{ sensitivity: 0 },
			{ sensitivity: -2 },
			{ sensitivity: 1e9 },
			{ sensitivity: null },
			{ screenWidth: 0 },
			{ screenWidth: -1920 },
			{ screenWidth: 1920.5 },
			{ screenWidth: "1920" },
			{ screenHeight: 0 },
			{ screenHeight: 20000 },
			{ invertScroll: "false" },
			{ invertScroll: 1 },
			{ acceleration: "no" },
			{ acceleration: null },
			{ sensitivity: "fast", frontendPort: 3005 },
		])(
			"rejects invalid input settings %j with 400 without mutating sessions or server config",
			async (payload) => {
				const res = await postConfigResponse(payload)
				expect(res.status).toBe(400)
				expect(res.body.ok).toBe(false)
				expect(typeof res.body.error).toBe("string")
				expect(updateConfig).not.toHaveBeenCalled()
				expect(saveServerConfig).not.toHaveBeenCalled()
			},
		)
	})
})

describe("signaling shutdown handlers", () => {
	it("registers shutdown handlers only on the first signaling attachment", async () => {
		vi.resetModules()
		const once = vi.spyOn(process, "once").mockReturnValue(process)
		try {
			const shutdownSignals = () =>
				once.mock.calls
					.map(([event]) => event)
					.filter((event) => event === "SIGINT" || event === "SIGTERM")
			const { attachSignalingRoutes, restartServer, stopServer } = await import(
				"@/server/signalling/server.ts"
			)
			expect(shutdownSignals()).toEqual([])

			const middlewares = { use: vi.fn() }
			attachSignalingRoutes({ middlewares })
			expect(shutdownSignals()).toEqual(["SIGINT", "SIGTERM"])
			attachSignalingRoutes({ middlewares })
			await restartServer()
			await stopServer()
			attachSignalingRoutes({ middlewares })
			expect(middlewares.use).toHaveBeenCalledTimes(2)
			expect(shutdownSignals()).toEqual(["SIGINT", "SIGTERM"])
		} finally {
			once.mockRestore()
		}
	})

	it("runs stopServer and closes httpServer when Electron parentPort sends shutdown", async () => {
		vi.resetModules()
		const { EventEmitter } = await import("node:events")
		const parentPort = new EventEmitter()
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined) as never)
		const once = vi.spyOn(process, "once").mockReturnValue(process)
		Object.defineProperty(process, "parentPort", {
			value: parentPort,
			configurable: true,
		})

		try {
			gstStop.mockClear()
			webrtcShutdown.mockClear()

			let resolveWebrtc!: () => void
			let resolveGst!: () => void
			webrtcShutdown.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveWebrtc = resolve
					}),
			)
			gstStop.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveGst = resolve
					}),
			)

			const serverModule = await import("@/server/signalling/server.ts")
			let triggerCloseCallback: (() => void) | undefined
			const closeAllConnections = vi.fn()
			const close = vi.fn((cb?: () => void) => {
				triggerCloseCallback = cb
			})
			const fakeHttpServer = {
				listeners: () => [],
				removeAllListeners: vi.fn(),
				on: vi.fn(),
				close,
				closeAllConnections,
			}

			serverModule.attachSignalingRoutes(fakeHttpServer)

			// Unrelated IPC messages must not shut down the server.
			parentPort.emit("message", { data: { type: "ping" } })
			await Promise.resolve()
			expect(webrtcShutdown).not.toHaveBeenCalled()
			expect(exitSpy).not.toHaveBeenCalled()

			parentPort.emit("message", { data: { type: "shutdown" } })
			await Promise.resolve()
			expect(webrtcShutdown).toHaveBeenCalledTimes(1)
			expect(close).not.toHaveBeenCalled()

			resolveWebrtc()
			await Promise.resolve()
			expect(gstStop).toHaveBeenCalledTimes(1)
			expect(close).not.toHaveBeenCalled()

			resolveGst()
			await Promise.resolve()
			await Promise.resolve()
			expect(close).toHaveBeenCalledTimes(1)
			expect(closeAllConnections).toHaveBeenCalledTimes(1)
			expect(exitSpy).not.toHaveBeenCalled()

			triggerCloseCallback?.()
			await Promise.resolve()
			expect(exitSpy).toHaveBeenCalledWith(0)
		} finally {
			delete (process as unknown as { parentPort?: unknown }).parentPort
			once.mockRestore()
			exitSpy.mockRestore()
		}
	})
})
