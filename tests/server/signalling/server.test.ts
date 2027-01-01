import {
	createServer,
	request as httpRequest,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import { PassThrough } from "node:stream"
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest"

const mockState = vi.hoisted(() => ({
	saveServerConfig: vi.fn(),
	updateConfig: vi.fn(),
	gstStart: vi.fn<() => Promise<void>>(() => Promise.resolve()),
	gstStop: vi.fn<() => Promise<void>>(() => Promise.resolve()),
	webrtcConstructed: 0,
	webrtcShutdown: vi.fn<() => Promise<void>>(() => Promise.resolve()),
	webrtcHandleOffer: vi.fn(() =>
		Promise.resolve({
			ok: true,
			sessionId: "test-session",
			offer: { type: "offer", sdp: "v=0" },
		}),
	),
}))
const host = vi.hoisted(() => ({
	wanted: false,
	running: false,
	canResumeSilently: true,
	broadcastCaptureError: vi.fn(),
	demandChanged: () => {},
	failCapture: (_error: string) => {},
}))
const { saveServerConfig, updateConfig } = mockState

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
		setOnError(onError: (error: string) => void) {
			host.failCapture = (error) => {
				host.running = false
				onError(error)
			}
		}
		async start() {
			await mockState.gstStart()
			host.running = true
		}
		async stop() {
			await mockState.gstStop()
			host.running = false
		}
		isRunning() {
			return host.running
		}
		canResumeSilently() {
			return host.canResumeSilently
		}
		getLastError() {
			return null
		}
	},
	probeGstreamer: () => ({ ok: true }),
}))

vi.mock("@/server/signalling/webRTC.ts", () => ({
	WebRTCManager: class {
		constructor(_getDiagnostics: unknown, onDemandChange: () => void) {
			mockState.webrtcConstructed += 1
			host.demandChanged = onDemandChange
		}
		updateConfig = updateConfig
		handleOffer = mockState.webrtcHandleOffer
		broadcastCaptureError = host.broadcastCaptureError
		hasMediaDemand() {
			return host.wanted
		}
		hasError() {
			return false
		}
		shutdown = mockState.webrtcShutdown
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
	let server: typeof import("@/server/signalling/server.ts")

	beforeAll(async () => {
		server = await import("@/server/signalling/server.ts")
		server.attachSignalingRoutes({
			middlewares: {
				use: (fn: ApiHandler) => {
					handleApiRequest = fn
				},
			},
		})
	})

	afterAll(() => server.stopServer())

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

function createDeferred() {
	let resolve!: () => void
	let reject!: (err: unknown) => void
	const promise = new Promise<void>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

async function postJson(
	port: number,
	path: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
	return await new Promise((resolve, reject) => {
		const req = httpRequest(
			{ hostname: "127.0.0.1", port, path, method: "POST" },
			(res) => {
				const chunks: Buffer[] = []
				res.on("data", (c: Buffer) => chunks.push(c))
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						body: JSON.parse(Buffer.concat(chunks).toString("utf-8")),
					})
				})
			},
		)
		req.on("error", reject)
		req.end()
	})
}

async function openSse(
	port: number,
	path: string,
): Promise<{ status: number; ended: Promise<void> }> {
	return await new Promise((resolve, reject) => {
		const req = httpRequest(
			{ hostname: "127.0.0.1", port, path, method: "GET" },
			(res) => {
				const ended = new Promise<void>((r) => {
					res.on("end", () => r())
					res.on("close", () => r())
				})
				res.once("data", () => {
					resolve({ status: res.statusCode ?? 0, ended })
				})
			},
		)
		req.on("error", reject)
		req.end()
	})
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		await Promise.resolve()
	}
}

describe("signalling server lifecycle", () => {
	const servers: Server[] = []

	beforeEach(() => {
		vi.resetModules()
		mockState.gstStart.mockReset().mockResolvedValue(undefined)
		mockState.gstStop.mockReset().mockResolvedValue(undefined)
		host.wanted = false
		host.running = false
		mockState.webrtcConstructed = 0
		mockState.webrtcShutdown.mockReset().mockResolvedValue(undefined)
		mockState.webrtcHandleOffer.mockReset().mockResolvedValue({
			ok: true,
			sessionId: "test-session",
			offer: { type: "offer", sdp: "v=0" },
		})
	})

	afterEach(async () => {
		vi.useRealTimers()
		vi.restoreAllMocks()
		while (servers.length > 0) {
			const s = servers.pop()
			if (!s?.listening) continue
			await new Promise<void>((r) => s.close(() => r()))
		}
	})

	async function startHttpSignalingServer() {
		const server = createServer()
		servers.push(server)
		const mod = await import("@/server/signalling/server.ts")
		mod.attachSignalingRoutes(server)
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
		const port = (server.address() as AddressInfo).port
		// Nothing is captured at launch, so start it by hand.
		await postJson(port, "/api/host/start")
		await flushMicrotasks()
		return { server, port, ...mod }
	}

	it("registers shutdown handlers only on the first signaling attachment", async () => {
		const once = vi.spyOn(process, "once").mockReturnValue(process)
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
	})

	it("closes active debug and file-share SSE streams so httpServer.close completes promptly", async () => {
		const { server, port, stopServer } = await startHttpSignalingServer()

		const debugStream = await openSse(port, "/api/debug/logs")
		const fileStream = await openSse(port, "/api/files/events")
		expect(debugStream.status).toBe(200)
		expect(fileStream.status).toBe(200)

		await stopServer()
		await Promise.all([debugStream.ended, fileStream.ended])
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("server.close() timed out")),
				1000,
			)
			server.close((err) => {
				clearTimeout(timer)
				if (err) reject(err)
				else resolve()
			})
		})
	})

	it("returns 503 on start, restart, offer, and SSE routes while shutting down", async () => {
		const { port, stopServer, restartServer } = await startHttpSignalingServer()
		const shutdownGate = createDeferred()
		mockState.gstStop.mockReturnValueOnce(shutdownGate.promise)

		const stopping = stopServer()
		await flushMicrotasks()

		const [startRes, restartRes, offerRes, debugRes, fileRes, rtcSseRes] =
			await Promise.all([
				postJson(port, "/api/host/start"),
				postJson(port, "/api/host/restart"),
				postJson(port, "/api/rtc/offer"),
				new Promise<number>((resolve, reject) => {
					const req = httpRequest(
						{ hostname: "127.0.0.1", port, path: "/api/debug/logs" },
						(res) => {
							res.resume()
							resolve(res.statusCode ?? 0)
						},
					)
					req.on("error", reject)
					req.end()
				}),
				new Promise<number>((resolve, reject) => {
					const req = httpRequest(
						{ hostname: "127.0.0.1", port, path: "/api/files/events" },
						(res) => {
							res.resume()
							resolve(res.statusCode ?? 0)
						},
					)
					req.on("error", reject)
					req.end()
				}),
				new Promise<number>((resolve, reject) => {
					const req = httpRequest(
						{
							hostname: "127.0.0.1",
							port,
							path: "/api/rtc/session-sse?sessionId=test-session",
						},
						(res) => {
							res.resume()
							resolve(res.statusCode ?? 0)
						},
					)
					req.on("error", reject)
					req.end()
				}),
			])

		expect(startRes.status).toBe(503)
		expect(restartRes.status).toBe(503)
		expect(offerRes.status).toBe(503)
		expect(debugRes).toBe(503)
		expect(fileRes).toBe(503)
		expect(rtcSseRes).toBe(503)
		await expect(restartServer()).rejects.toThrow(/shutting down/i)

		shutdownGate.resolve()
		await stopping
	})

	it("still stops GStreamer when WebRTC shutdown throws and allows retry cleanup", async () => {
		const { stopServer } = await startHttpSignalingServer()
		mockState.webrtcShutdown
			.mockRejectedValueOnce(new Error("webrtc shutdown failed"))
			.mockResolvedValueOnce(undefined)

		await expect(stopServer()).rejects.toThrow("webrtc shutdown failed")
		expect(mockState.gstStop).toHaveBeenCalledTimes(1)

		// Retry should clean up the retained WebRTC manager without re-stopping GStreamer
		await stopServer()
		expect(mockState.webrtcShutdown).toHaveBeenCalledTimes(2)
		expect(mockState.gstStop).toHaveBeenCalledTimes(1)
	})

	it("returns starting synchronously on POST /api/host/start and deduplicates concurrent starts", async () => {
		const { port } = await startHttpSignalingServer()
		await postJson(port, "/api/host/stop")
		mockState.gstStart.mockClear()

		const startGate = createDeferred()
		mockState.gstStart.mockReturnValueOnce(startGate.promise)

		const first = await postJson(port, "/api/host/start")
		const second = await postJson(port, "/api/host/start")

		expect(first.body).toEqual({ status: "starting" })
		expect(second.body).toEqual({ status: "starting" })

		startGate.resolve()
		await flushMicrotasks()
		expect(mockState.gstStart).toHaveBeenCalledTimes(1)
	})

	it("preserves stop-then-start ordering and cancels queued start when stop follows", async () => {
		const { server, port } = await startHttpSignalingServer()

		const stopGate = createDeferred()
		mockState.gstStop.mockReturnValueOnce(stopGate.promise)
		mockState.gstStart.mockClear()

		const stopReq = postJson(port, "/api/host/stop")
		await vi.waitFor(() => expect(mockState.gstStop).toHaveBeenCalledTimes(1))
		const startRes = await postJson(port, "/api/host/start")
		expect(startRes.body).toEqual({ status: "starting" })

		stopGate.resolve()
		await stopReq
		await vi.waitFor(() => expect(mockState.gstStart).toHaveBeenCalledTimes(1))

		// Now queue start behind a pending stop, then cancel with another stop before it runs
		const stopGate2 = createDeferred()
		mockState.gstStop.mockReset().mockReturnValueOnce(stopGate2.promise)
		mockState.gstStart.mockClear()

		const stopReq2 = postJson(port, "/api/host/stop")
		await vi.waitFor(() => expect(mockState.gstStop).toHaveBeenCalledTimes(1))
		await postJson(port, "/api/host/start")
		const stop3Received = new Promise<void>((resolve) => {
			server.once("request", () => {
				queueMicrotask(resolve)
			})
		})
		const stopReq3 = postJson(port, "/api/host/stop")
		await stop3Received

		stopGate2.resolve()
		await Promise.all([stopReq2, stopReq3])
		await flushMicrotasks()
		expect(mockState.gstStart).not.toHaveBeenCalled()
	})

	it("preserves WebRTC availability when stop supersedes a restart during its pause", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
		const { server, port, restartServer } = await startHttpSignalingServer()
		expect(mockState.webrtcConstructed).toBe(1)

		const webrtcGate = createDeferred()
		mockState.webrtcShutdown.mockReturnValueOnce(webrtcGate.promise)

		const restarting = restartServer().catch((err: unknown) => err)
		while (mockState.webrtcShutdown.mock.calls.length === 0) {
			await new Promise((r) => setImmediate(r))
		}

		// Release WebRTC teardown so restart deterministically enters its faked 200ms pause
		webrtcGate.resolve()
		await flushMicrotasks()

		const stopReceived = new Promise<void>((resolve) => {
			server.once("request", () => {
				queueMicrotask(resolve)
			})
		})
		const stopReq = postJson(port, "/api/host/stop")
		await stopReceived

		// Advance past the 200ms pause only after stop has bumped lifecycleEpoch
		await vi.advanceTimersByTimeAsync(200)
		const [stopRes, restartError] = await Promise.all([stopReq, restarting])
		expect(stopRes.status).toBe(200)
		expect(restartError).toBeInstanceOf(Error)
		expect((restartError as Error).message).toMatch(/superseded/i)

		// Capture-only stop must restore WebRTC immediately without needing POST /api/host/start
		const offerAfterStop = await postJson(port, "/api/rtc/offer")
		expect(offerAfterStop.status).toBe(200)
		expect(offerAfterStop.body.sessionId).toBe("test-session")
		expect(mockState.webrtcConstructed).toBe(2)

		// Subsequent start brings GStreamer back without creating another WebRTC manager
		mockState.gstStart.mockClear()
		const startRes = await postJson(port, "/api/host/start")
		expect(startRes.body).toEqual({ status: "starting" })
		while (mockState.gstStart.mock.calls.length === 0) {
			await new Promise((r) => setImmediate(r))
		}
		expect(mockState.webrtcConstructed).toBe(2)
	})

	it("starts httpServer.close() before queued lifecycle work and waits for close on exit", async () => {
		let sigintHandler: (() => void) | undefined
		const onceSpy = vi.spyOn(process, "once").mockImplementation(((
			event: string,
			listener: () => void,
		) => {
			if (event === "SIGINT") sigintHandler = listener
			return process
		}) as typeof process.once)
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined) as never)

		const { server } = await startHttpSignalingServer()
		expect(onceSpy).toHaveBeenCalled()
		expect(sigintHandler).toBeDefined()

		const originalClose = server.close.bind(server)
		let finishClose!: () => void
		const closeSpy = vi.spyOn(server, "close").mockImplementation(((
			cb?: (err?: Error) => void,
		) => {
			originalClose(() => {
				finishClose = () => cb?.()
			})
			return server
		}) as typeof server.close)
		const closeIdleSpy = vi.spyOn(server, "closeIdleConnections")

		const stopGate = createDeferred()
		mockState.gstStop.mockReturnValueOnce(stopGate.promise)

		sigintHandler?.()

		// close() must start immediately, without waiting for gstStop to settle
		expect(closeSpy).toHaveBeenCalledTimes(1)
		expect(closeIdleSpy).toHaveBeenCalled()
		expect(server.listening).toBe(false)
		await vi.waitFor(() => expect(finishClose).toBeDefined())
		expect(exitSpy).not.toHaveBeenCalled()

		stopGate.reject(new Error("stop failed"))
		await flushMicrotasks()
		expect(exitSpy).not.toHaveBeenCalled()

		finishClose()
		await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0))
	})

	it("bounds HTTP connection drain wait before exiting on stalled responses", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
		let sigintHandler: (() => void) | undefined
		vi.spyOn(process, "once").mockImplementation(((
			event: string,
			listener: () => void,
		) => {
			if (event === "SIGINT") sigintHandler = listener
			return process
		}) as typeof process.once)
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined) as never)

		const { server } = await startHttpSignalingServer()
		const originalClose = server.close.bind(server)
		// Never invoke the close callback to simulate a stalled HTTP download socket
		vi.spyOn(server, "close").mockImplementation((() => {
			originalClose(() => undefined)
			return server
		}) as typeof server.close)

		sigintHandler?.()
		await flushMicrotasks()
		expect(exitSpy).not.toHaveBeenCalled()

		await vi.advanceTimersByTimeAsync(5_000)
		expect(exitSpy).toHaveBeenCalledWith(0)
	})

	it("bounds shutdown wait when startup is still pending when SIGINT arrives", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
		let sigintHandler: (() => void) | undefined
		vi.spyOn(process, "once").mockImplementation(((
			event: string,
			listener: () => void,
		) => {
			if (event === "SIGINT") sigintHandler = listener
			return process
		}) as typeof process.once)
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined) as never)

		const startupGate = createDeferred()
		mockState.gstStart.mockReturnValueOnce(startupGate.promise)

		const { server } = await startHttpSignalingServer()
		expect(mockState.gstStart).toHaveBeenCalledTimes(1)

		sigintHandler?.()
		expect(server.listening).toBe(false)
		await flushMicrotasks()
		// Cleanup is still queued behind the pending startup (e.g. Wayland portal prompt).
		expect(mockState.gstStop).not.toHaveBeenCalled()
		expect(exitSpy).not.toHaveBeenCalled()

		await vi.advanceTimersByTimeAsync(4_999)
		expect(exitSpy).not.toHaveBeenCalled()

		await vi.advanceTimersByTimeAsync(1)
		expect(exitSpy).toHaveBeenCalledWith(0)

		startupGate.resolve()
		await flushMicrotasks()
	})
})

describe("capture follows media demand", () => {
	type ApiHandler = (req: IncomingMessage, res: ServerResponse) => void
	let handleApiRequest: ApiHandler
	let server: typeof import("@/server/signalling/server.ts")

	beforeEach(async () => {
		vi.resetModules()
		vi.spyOn(process, "once").mockReturnValue(process)
		host.wanted = false
		host.running = false
		host.canResumeSilently = true
		mockState.gstStart.mockReset().mockResolvedValue(undefined)
		mockState.gstStop.mockReset().mockResolvedValue(undefined)
		host.broadcastCaptureError.mockReset()
		server = await import("@/server/signalling/server.ts")
		vi.useFakeTimers()
		server.attachSignalingRoutes({
			middlewares: {
				use: (fn: ApiHandler) => {
					handleApiRequest = fn
				},
			},
		})
		await vi.advanceTimersByTimeAsync(0)
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	const setWanted = async (wanted: boolean) => {
		host.wanted = wanted
		host.demandChanged()
		await vi.advanceTimersByTimeAsync(0)
	}

	/** Sends a loopback request to a host route and resolves with its status field. */
	async function callHost(method: string, action: string): Promise<string> {
		const response = new Promise<string>((resolve) => {
			const req = Object.assign(new PassThrough(), {
				url: `/api/host/${action}`,
				method,
				headers: {},
				socket: { remoteAddress: "127.0.0.1" },
			})
			const res = {
				writeHead: () => {},
				end: (payload: string) => resolve(JSON.parse(payload).status),
			}
			handleApiRequest(
				req as unknown as IncomingMessage,
				res as unknown as ServerResponse,
			)
		})
		await vi.advanceTimersByTimeAsync(0)
		return response
	}

	it("does not capture until a client wants media", async () => {
		await vi.advanceTimersByTimeAsync(10_000)

		expect(mockState.gstStart).not.toHaveBeenCalled()
		expect(await callHost("GET", "status")).toBe("stopped")
	})

	it("starts at once for a client and stops after the last one leaves", async () => {
		await setWanted(true)
		expect(host.running).toBe(true)
		expect(await callHost("GET", "status")).toBe("running")

		await setWanted(false)
		await vi.advanceTimersByTimeAsync(5000)
		expect(host.running).toBe(false)
	})

	it("stays off after a manual stop until a manual start", async () => {
		await setWanted(true)

		expect(await callHost("POST", "stop")).toBe("stopped")
		await setWanted(true)
		expect(host.running).toBe(false)

		await callHost("POST", "start")
		expect(host.running).toBe(true)
	})

	it("honours a manual start sent while a stop is still queued", async () => {
		await setWanted(true)

		await Promise.all([callHost("POST", "stop"), callHost("POST", "start")])

		expect(host.running).toBe(true)
	})

	it("does not retry a failed capture until a restart", async () => {
		await setWanted(true)
		mockState.gstStart.mockClear()

		host.failCapture("crashed")
		await setWanted(true)

		expect(host.broadcastCaptureError).toHaveBeenCalledWith(
			"GStreamer Pipeline Error",
			"crashed",
		)
		expect(mockState.gstStart).not.toHaveBeenCalled()
		expect(await callHost("GET", "status")).toBe("error")

		const restart = server.restartServer()
		await vi.advanceTimersByTimeAsync(200)
		await restart
		expect(host.running).toBe(true)
	})

	it("keeps capturing when resuming would ask for permission", async () => {
		host.canResumeSilently = false
		await setWanted(true)

		await setWanted(false)
		await vi.advanceTimersByTimeAsync(10_000)

		expect(host.running).toBe(true)
		expect(await callHost("GET", "status")).toBe("running")
	})

	it("stays idle after a restart until a client wants media", async () => {
		await callHost("POST", "stop")
		const restart = server.restartServer()
		await vi.advanceTimersByTimeAsync(200)
		await restart
		expect(mockState.gstStart).not.toHaveBeenCalled()
		expect(await callHost("GET", "status")).toBe("stopped")

		await setWanted(true)
		expect(host.running).toBe(true)
	})

	it("waits for a capture that is still starting before it shuts down", async () => {
		let finishStart = () => {}
		mockState.gstStart.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishStart = resolve
				}),
		)
		await setWanted(true)

		let stopped = false
		const stopping = server.stopServer().then(() => {
			stopped = true
		})
		await vi.advanceTimersByTimeAsync(0)
		expect(stopped).toBe(false)

		finishStart()
		await stopping
		expect(host.running).toBe(false)
	})

	it("does not restart capture for a client that reconnects during shutdown", async () => {
		await server.stopServer()

		await setWanted(true)

		expect(host.running).toBe(false)
	})
})
