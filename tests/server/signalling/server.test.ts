import type { IncomingMessage, ServerResponse } from "node:http"
import { PassThrough } from "node:stream"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const {
	saveServerConfig,
	updateConfig,
	gstSetOnError,
	gstStart,
	gstStop,
	webrtcCreated,
	webrtcShutdown,
} = vi.hoisted(() => ({
	saveServerConfig: vi.fn(),
	updateConfig: vi.fn(),
	gstSetOnError: vi.fn(),
	gstStart: vi.fn(() => Promise.resolve()),
	gstStop: vi.fn(() => Promise.resolve()),
	webrtcCreated: vi.fn(),
	webrtcShutdown: vi.fn(() => Promise.resolve()),
}))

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
		setOnError = gstSetOnError
		start = gstStart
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
		constructor() {
			webrtcCreated()
		}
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
})

describe("restartServer failure cleanup", () => {
	type ApiHandler = (req: IncomingMessage, res: ServerResponse) => void
	type ServerModule = typeof import("@/server/signalling/server.ts")
	let handleApiRequest: ApiHandler
	let restartServer: ServerModule["restartServer"]

	beforeEach(async () => {
		vi.resetModules()
		const once = vi.spyOn(process, "once").mockReturnValue(process)
		const server = await import("@/server/signalling/server.ts")
		restartServer = server.restartServer
		server.attachSignalingRoutes({
			middlewares: {
				use: (fn: ApiHandler) => {
					handleApiRequest = fn
				},
			},
		})
		once.mockRestore()
		// Start every test from a running engine, counting only what comes after
		await restartServer()
		vi.clearAllMocks()
	})

	/** Sends a loopback request without a body and resolves with the parsed JSON. */
	function request(method: string, url: string): Promise<{ status?: string }> {
		return new Promise((resolve) => {
			const req = {
				url,
				method,
				headers: {},
				socket: { remoteAddress: "127.0.0.1" },
			}
			const res = {
				writeHead: vi.fn(),
				end: (chunk: string) => resolve(JSON.parse(chunk)),
			}
			handleApiRequest(
				req as unknown as IncomingMessage,
				res as unknown as ServerResponse,
			)
		})
	}

	it("tears down both new managers when GStreamer fails to start", async () => {
		const error = new Error("spawn failed")
		gstStart.mockRejectedValueOnce(error)

		await expect(restartServer()).rejects.toBe(error)

		// Once for the previous engine and once for the failed one
		expect(gstStop).toHaveBeenCalledTimes(2)
		expect(webrtcShutdown).toHaveBeenCalledTimes(2)
		expect((await request("GET", "/api/host/status")).status).toBe("error")
	})

	it("shuts down WebRTC when the GStreamer manager cannot be created", async () => {
		const error = new Error("unsupported environment")
		gstSetOnError.mockImplementationOnce(() => {
			throw error
		})

		await expect(restartServer()).rejects.toBe(error)

		expect(gstStop).toHaveBeenCalledTimes(1)
		expect(webrtcShutdown).toHaveBeenCalledTimes(2)
	})

	it("still shuts down WebRTC and keeps the original error when stop fails", async () => {
		const error = new Error("spawn failed")
		gstStart.mockRejectedValueOnce(error)
		gstStop
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error("stop failed"))

		await expect(restartServer()).rejects.toBe(error)

		expect(webrtcShutdown).toHaveBeenCalledTimes(2)
	})

	it("leaves nothing to clean up for the next restart", async () => {
		gstStart.mockRejectedValueOnce(new Error("spawn failed"))
		await expect(restartServer()).rejects.toThrow("spawn failed")
		vi.clearAllMocks()

		await restartServer()

		expect(gstStop).not.toHaveBeenCalled()
		expect(webrtcShutdown).not.toHaveBeenCalled()
		expect((await request("GET", "/api/host/status")).status).toBe("running")
	})

	it("recreates WebRTC when the host is started after a failed restart", async () => {
		gstStart.mockRejectedValueOnce(new Error("spawn failed"))
		await expect(restartServer()).rejects.toThrow("spawn failed")
		vi.clearAllMocks()

		await request("POST", "/api/host/start")

		await vi.waitFor(async () => {
			expect((await request("GET", "/api/host/status")).status).toBe("running")
		})
		expect(webrtcCreated).toHaveBeenCalledTimes(1)
	})
})
