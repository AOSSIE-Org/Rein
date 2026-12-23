import { createServer, request as httpRequest, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockState = vi.hoisted(() => ({
	gstStart: vi.fn<() => Promise<void>>(),
	gstStop: vi.fn<() => Promise<void>>(),
	webrtcConstructed: 0,
	webrtcShutdown: vi.fn<() => Promise<void>>(),
	webrtcHandleOffer: vi.fn(),
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { add: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/server/InputHandler.ts", () => ({
	probeInputInjector: () => ({ ok: true }),
	clearInputInjectorProbeCache: vi.fn(),
}))
vi.mock("@/server/gstreamer/gstManager.ts", () => ({
	probeGstreamer: () => ({ ok: true }),
	GstManager: class {
		setOnError = vi.fn()
		start = mockState.gstStart
		stop = mockState.gstStop
		isRunning = () => true
		getLastError = () => null
	},
}))
vi.mock("@/server/signalling/webRTC.ts", () => ({
	WebRTCManager: class {
		constructor() {
			mockState.webrtcConstructed += 1
		}
		shutdown = mockState.webrtcShutdown
		handleOffer = mockState.webrtcHandleOffer
		hasError = () => false
		broadcastError = vi.fn()
	},
}))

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
		mockState.webrtcConstructed = 0
		mockState.webrtcShutdown.mockReset().mockResolvedValue(undefined)
		mockState.webrtcHandleOffer.mockReset().mockResolvedValue({
			ok: true,
			sessionId: "test-session",
			offer: { type: "offer", sdp: "v=0" },
		})
	})

	afterEach(async () => {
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
		// Let the initial GStreamer startup settle.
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

	it("returns 503 on start, restart, and SSE routes while shutting down", async () => {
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

	it("recreates WebRTC manager when POST /api/host/start follows a stop-superseded restart", async () => {
		const { port, restartServer } = await startHttpSignalingServer()
		expect(mockState.webrtcConstructed).toBe(1)

		const restarting = restartServer().catch((err: unknown) => err)
		await vi.waitFor(() =>
			expect(mockState.webrtcShutdown).toHaveBeenCalledTimes(1),
		)

		// Stop during the 200ms restart sleep so restart exits before recreating WebRTC
		const stopRes = await postJson(port, "/api/host/stop")
		expect(stopRes.status).toBe(200)
		const restartError = await restarting
		expect(restartError).toBeInstanceOf(Error)
		expect((restartError as Error).message).toMatch(/superseded/i)

		const degradedOffer = await postJson(port, "/api/rtc/offer")
		expect(degradedOffer.status).toBe(503)

		mockState.gstStart.mockClear()
		const startRes = await postJson(port, "/api/host/start")
		expect(startRes.body).toEqual({ status: "starting" })
		await vi.waitFor(() => expect(mockState.gstStart).toHaveBeenCalledTimes(1))

		const recoveredOffer = await postJson(port, "/api/rtc/offer")
		expect(recoveredOffer.status).toBe(200)
		expect(recoveredOffer.body.sessionId).toBe("test-session")
		expect(mockState.webrtcConstructed).toBe(2)
	})

	it("starts httpServer.close() before awaiting queued lifecycle work and waits for close on exit", async () => {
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
})
