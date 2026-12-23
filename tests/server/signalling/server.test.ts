import type { IncomingMessage, ServerResponse } from "node:http"
import { PassThrough } from "node:stream"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { saveServerConfig } = vi.hoisted(() => ({ saveServerConfig: vi.fn() }))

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
		stop = vi.fn(() => Promise.resolve())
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
		updateConfig() {}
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

describe("POST /api/config frontendPort", () => {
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
	})

	/** Sends a loopback POST /api/config and resolves with the status code. */
	function postConfig(body: unknown): Promise<number> {
		return new Promise((resolve) => {
			const req = Object.assign(new PassThrough(), {
				url: "/api/config",
				method: "POST",
				headers: { "content-type": "application/json" },
				socket: { remoteAddress: "127.0.0.1" },
			})
			let status = 0
			const res = {
				writeHead: (code: number) => {
					status = code
				},
				end: () => resolve(status),
			}
			handleApiRequest(
				req as unknown as IncomingMessage,
				res as unknown as ServerResponse,
			)
			req.end(JSON.stringify(body))
		})
	}

	it("saves a valid port", async () => {
		expect(await postConfig({ frontendPort: 3005 })).toBe(200)
		expect(saveServerConfig).toHaveBeenCalledWith({ frontendPort: 3005 })
	})

	it.each([0, 65536, 3000.5, "3005", null])(
		"ignores an invalid port: %s",
		async (frontendPort) => {
			expect(await postConfig({ frontendPort })).toBe(200)
			expect(saveServerConfig).not.toHaveBeenCalled()
		},
	)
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
