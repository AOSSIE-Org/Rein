import {
	createServer,
	type IncomingMessage,
	request as httpRequest,
	type ServerResponse,
} from "node:http"
import { PassThrough } from "node:stream"
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest"

const { saveServerConfig, updateConfig, gstStart, gstStop, webrtcShutdown } =
	vi.hoisted(() => ({
		saveServerConfig: vi.fn(),
		updateConfig: vi.fn(),
		gstStart: vi.fn(() => Promise.resolve()),
		gstStop: vi.fn(() => Promise.resolve()),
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
		setOnError = vi.fn()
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

function requestJson(
	port: number,
	method: string,
	path: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
	return new Promise((resolve, reject) => {
		const req = httpRequest(
			{ hostname: "127.0.0.1", port, method, path },
			(res) => {
				let raw = ""
				res.setEncoding("utf8")
				res.on("data", (chunk: string) => {
					raw += chunk
				})
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						body: JSON.parse(raw) as Record<string, unknown>,
					})
				})
			},
		)
		req.on("error", reject)
		req.end()
	})
}

describe("server lifecycle and shutdown", () => {
	beforeEach(() => {
		vi.resetModules()
		gstStart.mockReset().mockResolvedValue(undefined)
		gstStop.mockReset().mockResolvedValue(undefined)
		webrtcShutdown.mockReset().mockResolvedValue(undefined)
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("closes open SSE streams so httpServer.close() resolves without hanging", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)

		const httpServer = createServer()
		await new Promise<void>((resolve) => {
			httpServer.listen(0, "127.0.0.1", () => resolve())
		})
		const address = httpServer.address()
		if (!address || typeof address === "string") {
			throw new Error("Expected numeric port")
		}

		attachSignalingRoutes({ httpServer })

		const openSse = (path: string) =>
			new Promise<void>((resolve, reject) => {
				const req = httpRequest(
					{ hostname: "127.0.0.1", port: address.port, method: "GET", path },
					(res) => {
						res.once("data", () => resolve())
						res.on("error", () => {})
					},
				)
				req.on("error", reject)
				req.end()
			})

		await openSse("/api/debug/logs")
		await openSse("/api/files/events")

		await stopServer()
		await new Promise<void>((resolve, reject) => {
			httpServer.close((err) => {
				if (err) reject(err)
				else resolve()
			})
		})
	})

	it("serializes stopServer() behind queued lifecycle operations", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		let resolveStart!: () => void
		gstStart.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveStart = resolve
				}),
		)

		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)
		attachSignalingRoutes({ middlewares: { use: vi.fn() } })
		await vi.waitFor(() => {
			expect(gstStart).toHaveBeenCalledTimes(1)
		})

		let stopCompleted = false
		const stopPromise = stopServer().then(() => {
			stopCompleted = true
		})

		await Promise.resolve()
		expect(stopCompleted).toBe(false)
		expect(gstStop).not.toHaveBeenCalled()

		resolveStart()
		await stopPromise

		expect(stopCompleted).toBe(true)
		expect(webrtcShutdown).toHaveBeenCalledTimes(1)
		expect(gstStop).toHaveBeenCalledTimes(1)
	})

	it("returns starting status immediately from POST /api/host/start and deduplicates concurrent starts", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)

		const httpServer = createServer()
		await new Promise<void>((resolve) => {
			httpServer.listen(0, "127.0.0.1", () => resolve())
		})
		const address = httpServer.address()
		if (!address || typeof address === "string") {
			throw new Error("Expected numeric port")
		}

		attachSignalingRoutes({ httpServer })
		await requestJson(address.port, "POST", "/api/host/stop")
		expect(gstStart).toHaveBeenCalledTimes(1)

		let resolveSecondStart!: () => void
		gstStart.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveSecondStart = resolve
				}),
		)

		const firstStart = await requestJson(
			address.port,
			"POST",
			"/api/host/start",
		)
		expect(firstStart.status).toBe(200)
		expect(firstStart.body).toEqual({ status: "starting" })

		const duplicateStart = await requestJson(
			address.port,
			"POST",
			"/api/host/start",
		)
		expect(duplicateStart.status).toBe(200)
		expect(duplicateStart.body).toEqual({ status: "starting" })

		resolveSecondStart()
		await stopServer()
		expect(gstStart).toHaveBeenCalledTimes(2)

		await new Promise<void>((resolve, reject) => {
			httpServer.close((err) => {
				if (err) reject(err)
				else resolve()
			})
		})
	})

	it("preserves a POST /api/host/start that follows a queued POST /api/host/stop", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		let resolveInitialStart!: () => void
		gstStart.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveInitialStart = resolve
				}),
		)

		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)

		const httpServer = createServer()
		await new Promise<void>((resolve) => {
			httpServer.listen(0, "127.0.0.1", () => resolve())
		})
		const address = httpServer.address()
		if (!address || typeof address === "string") {
			throw new Error("Expected numeric port")
		}

		attachSignalingRoutes({ httpServer })

		const stopReq = requestJson(address.port, "POST", "/api/host/stop")
		const statusWhileStopping = await requestJson(
			address.port,
			"GET",
			"/api/host/status",
		)
		expect(statusWhileStopping.body.status).toBe("stopped")

		const startRes = await requestJson(address.port, "POST", "/api/host/start")
		expect(startRes.status).toBe(200)
		expect(startRes.body).toEqual({ status: "starting" })

		resolveInitialStart()
		await stopReq
		await stopServer()
		expect(gstStart).toHaveBeenCalledTimes(2)

		await new Promise<void>((resolve, reject) => {
			httpServer.close((err) => {
				if (err) reject(err)
				else resolve()
			})
		})
	})

	it("retains manager references if stopServer() rejects so a retry can clean them up", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)
		attachSignalingRoutes({ middlewares: { use: vi.fn() } })

		webrtcShutdown.mockRejectedValueOnce(new Error("udp close failed"))
		await expect(stopServer()).rejects.toThrow("udp close failed")
		expect(gstStop).toHaveBeenCalledTimes(1)

		await stopServer()
		expect(webrtcShutdown).toHaveBeenCalledTimes(2)
		expect(gstStop).toHaveBeenCalledTimes(1)
	})

	it("rejects new SSE connections and host start/restart with 503 once stopServer() begins", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		let resolveStop!: () => void
		gstStop.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveStop = resolve
				}),
		)

		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)

		const httpServer = createServer()
		await new Promise<void>((resolve) => {
			httpServer.listen(0, "127.0.0.1", () => resolve())
		})
		const address = httpServer.address()
		if (!address || typeof address === "string") {
			throw new Error("Expected numeric port")
		}

		attachSignalingRoutes({ httpServer })
		await vi.waitFor(() => {
			expect(gstStart).toHaveBeenCalledTimes(1)
		})

		const stopPromise = stopServer()
		const logsRes = await requestJson(address.port, "GET", "/api/debug/logs")
		const filesRes = await requestJson(address.port, "GET", "/api/files/events")
		const startRes = await requestJson(address.port, "POST", "/api/host/start")
		const restartRes = await requestJson(
			address.port,
			"POST",
			"/api/host/restart",
		)

		expect(logsRes.status).toBe(503)
		expect(filesRes.status).toBe(503)
		expect(startRes.status).toBe(503)
		expect(restartRes.status).toBe(503)

		resolveStop()
		await stopPromise
		expect(gstStart).toHaveBeenCalledTimes(1)
		await new Promise<void>((resolve, reject) => {
			httpServer.close((err) => {
				if (err) reject(err)
				else resolve()
			})
		})
	})

	it("does not deduplicate a start request after a queued stop even if an earlier start enters starting", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		let resolveSecondStart!: () => void
		gstStart
			.mockResolvedValueOnce(undefined)
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveSecondStart = resolve
					}),
			)
			.mockResolvedValueOnce(undefined)

		let resolveFirstStop!: () => void
		gstStop
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveFirstStop = resolve
					}),
			)
			.mockResolvedValueOnce(undefined)

		const { attachSignalingRoutes, stopServer } = await import(
			"@/server/signalling/server.ts"
		)

		const httpServer = createServer()
		await new Promise<void>((resolve) => {
			httpServer.listen(0, "127.0.0.1", () => resolve())
		})
		const address = httpServer.address()
		if (!address || typeof address === "string") {
			throw new Error("Expected numeric port")
		}

		attachSignalingRoutes({ httpServer })
		await vi.waitFor(() => {
			expect(gstStart).toHaveBeenCalledTimes(1)
		})

		const firstStopReq = requestJson(address.port, "POST", "/api/host/stop")
		await vi.waitFor(() => {
			expect(gstStop).toHaveBeenCalledTimes(1)
		})

		// While Stop0 is in-flight, queue S1 (start) followed by Stop1 (stop).
		const s1Res = await requestJson(address.port, "POST", "/api/host/start")
		expect(s1Res.body).toEqual({ status: "starting" })
		const secondStopReq = requestJson(address.port, "POST", "/api/host/stop")
		await vi.waitFor(async () => {
			const statusBeforeRelease = await requestJson(
				address.port,
				"GET",
				"/api/host/status",
			)
			expect(statusBeforeRelease.body.status).toBe("stopped")
		})

		// Release Stop0 so S1 enters "starting" while Stop1 remains queued behind S1.
		resolveFirstStop()
		await firstStopReq
		await vi.waitFor(() => {
			expect(gstStart).toHaveBeenCalledTimes(2)
		})

		const statusDuringS1 = await requestJson(
			address.port,
			"GET",
			"/api/host/status",
		)
		expect(statusDuringS1.body.status).toBe("starting")

		// Final start arrives while hostStatus is "starting" (from S1) but Stop1 is still queued.
		const finalStartRes = await requestJson(
			address.port,
			"POST",
			"/api/host/start",
		)
		expect(finalStartRes.status).toBe(200)
		expect(finalStartRes.body).toEqual({ status: "starting" })

		resolveSecondStart()
		await secondStopReq
		await stopServer()
		expect(gstStart).toHaveBeenCalledTimes(3)

		await new Promise<void>((resolve, reject) => {
			httpServer.close((err) => {
				if (err) reject(err)
				else resolve()
			})
		})
	})

	it("rejects restartServer() during or after stopServer() without recreating managers", async () => {
		vi.spyOn(process, "once").mockReturnValue(process)
		let resolveStop!: () => void
		gstStop.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveStop = resolve
				}),
		)

		const { attachSignalingRoutes, restartServer, stopServer } = await import(
			"@/server/signalling/server.ts"
		)
		attachSignalingRoutes({ middlewares: { use: vi.fn() } })
		await vi.waitFor(() => {
			expect(gstStart).toHaveBeenCalledTimes(1)
		})

		const stopPromise = stopServer()
		await expect(restartServer()).rejects.toThrow("Server is shutting down")

		resolveStop()
		await stopPromise
		expect(gstStart).toHaveBeenCalledTimes(1)
	})
})
