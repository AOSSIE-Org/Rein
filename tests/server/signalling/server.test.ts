import type { IncomingMessage, ServerResponse } from "node:http"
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

const { saveServerConfig, updateConfig, host } = vi.hoisted(() => ({
	saveServerConfig: vi.fn(),
	updateConfig: vi.fn(),
	host: {
		wanted: false,
		running: false,
		canResumeSilently: true,
		start: vi.fn(),
		broadcastCaptureError: vi.fn(),
		demandChanged: () => {},
		failCapture: (_error: string) => {},
	},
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
		setOnError(onError: (error: string) => void) {
			host.failCapture = (error) => {
				host.running = false
				onError(error)
			}
		}
		async start() {
			await host.start()
			host.running = true
		}
		async stop() {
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
			host.demandChanged = onDemandChange
		}
		updateConfig = updateConfig
		broadcastCaptureError = host.broadcastCaptureError
		hasMediaDemand() {
			return host.wanted
		}
		hasError() {
			return false
		}
		shutdown = vi.fn()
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
		host.start.mockReset()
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

		expect(host.start).not.toHaveBeenCalled()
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
		host.start.mockClear()

		host.failCapture("crashed")
		await setWanted(true)

		expect(host.broadcastCaptureError).toHaveBeenCalledWith(
			"GStreamer Pipeline Error",
			"crashed",
		)
		expect(host.start).not.toHaveBeenCalled()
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
		expect(host.start).not.toHaveBeenCalled()
		expect(await callHost("GET", "status")).toBe("stopped")

		await setWanted(true)
		expect(host.running).toBe(true)
	})

	it("waits for a capture that is still starting before it shuts down", async () => {
		let finishStart = () => {}
		host.start.mockImplementationOnce(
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
