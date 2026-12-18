import type { IncomingMessage, ServerResponse } from "node:http"
import { PassThrough } from "node:stream"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { attachSignalingRoutes } from "@/server/signalling/server.ts"
import {
	isValidFramerate,
	MAX_FRAMERATE,
	normalizeFramerate,
} from "@/utils/configHelper.ts"

const { loadServerConfig, saveServerConfig, updateConfig, gstStart, gstStop } =
	vi.hoisted(() => ({
		loadServerConfig: vi.fn<() => Record<string, unknown>>(() => ({
			frontendPort: 3000,
		})),
		saveServerConfig: vi.fn(),
		updateConfig: vi.fn(),
		gstStart: vi.fn(() => Promise.resolve()),
		gstStop: vi.fn(() => Promise.resolve()),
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

vi.mock("@/utils/configHelper.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/utils/configHelper.ts")>()
	return {
		...actual,
		loadServerConfig,
		saveServerConfig,
		getUploadDir: () => "uploads",
	}
})

vi.mock("@/server/tokenStore.ts", () => ({
	getOrCreateActiveToken: () => "token",
	isKnownToken: () => false,
}))

// Keep GStreamer, WebRTC, native input and the clipboard out of the test.
vi.mock("@/server/gstreamer/gstManager.ts", () => ({
	GstManager: class {
		setOnError() {}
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
		shutdown() {
			return Promise.resolve()
		}
		hasError() {
			return false
		}
	},
}))

vi.mock("@/server/InputHandler.ts", () => ({
	probeInputInjector: () => ({ ok: true }),
	clearInputInjectorProbeCache: () => {},
}))

vi.mock("@/server/clipboard.ts", () => ({
	getSystemClipboard: () => Promise.resolve(""),
	setSystemClipboard: () => Promise.resolve(),
}))

type ApiHandler = (req: IncomingMessage, res: ServerResponse) => void
let handleApiRequest: ApiHandler

beforeAll(async () => {
	attachSignalingRoutes({
		middlewares: {
			use: (fn: ApiHandler) => {
				handleApiRequest = fn
			},
		},
	})
	await new Promise((resolve) => setTimeout(resolve, 0))
})

beforeEach(() => {
	loadServerConfig.mockReturnValue({ frontendPort: 3000 })
	saveServerConfig.mockClear()
	updateConfig.mockClear()
	gstStart.mockClear()
	gstStop.mockClear()
})

/** Sends a loopback GET /api/config and resolves with status and parsed JSON body. */
function getConfig(): Promise<{
	status: number
	body: { ok?: boolean; config?: Record<string, unknown> }
}> {
	return new Promise((resolve) => {
		const req = Object.assign(new PassThrough(), {
			url: "/api/config",
			method: "GET",
			headers: {},
			socket: { remoteAddress: "127.0.0.1" },
		})
		let status = 0
		const res = {
			writeHead: (code: number) => {
				status = code
			},
			end: (payload?: string) =>
				resolve({
					status,
					body: payload
						? (JSON.parse(payload) as {
								ok?: boolean
								config?: Record<string, unknown>
							})
						: {},
				}),
		}
		handleApiRequest(
			req as unknown as IncomingMessage,
			res as unknown as ServerResponse,
		)
	})
}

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

describe("POST /api/config frontendPort", () => {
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

describe("isValidFramerate", () => {
	it("accepts null and positive integers up to MAX_FRAMERATE", () => {
		expect(isValidFramerate(null)).toBe(true)
		expect(isValidFramerate(1)).toBe(true)
		expect(isValidFramerate(24)).toBe(true)
		expect(isValidFramerate(60)).toBe(true)
		expect(isValidFramerate(MAX_FRAMERATE)).toBe(true)
	})

	it("rejects fractional, non-positive, out-of-range, and non-number values", () => {
		expect(isValidFramerate(30.5)).toBe(false)
		expect(isValidFramerate(0)).toBe(false)
		expect(isValidFramerate(-5)).toBe(false)
		expect(isValidFramerate(MAX_FRAMERATE + 1)).toBe(false)
		expect(isValidFramerate(Number.NaN)).toBe(false)
		expect(isValidFramerate(Number.POSITIVE_INFINITY)).toBe(false)
		expect(isValidFramerate("60")).toBe(false)
		expect(isValidFramerate(undefined)).toBe(false)
		expect(isValidFramerate({})).toBe(false)
	})

	it("normalizes unsupported values to null and preserves valid values", () => {
		expect(normalizeFramerate(60)).toBe(60)
		expect(normalizeFramerate(null)).toBeNull()
		expect(normalizeFramerate(0)).toBeNull()
		expect(normalizeFramerate(30.5)).toBeNull()
		expect(normalizeFramerate(MAX_FRAMERATE + 1)).toBeNull()
	})
})

describe("POST /api/config framerate and sessionId validation", () => {
	it.each([30.5, -5, 0, MAX_FRAMERATE + 1, "abc", true])(
		"rejects invalid framerate %j with 400 without mutating sessions or saving",
		async (framerate) => {
			expect(
				await postConfig({ framerate, sensitivity: 1.5, sessionId: "s1" }),
			).toBe(400)
			expect(updateConfig).not.toHaveBeenCalled()
			expect(saveServerConfig).not.toHaveBeenCalled()
			expect(gstStop).not.toHaveBeenCalled()
			expect(gstStart).not.toHaveBeenCalled()
		},
	)

	it("saves a valid framerate, restarts capture, and preserves sessionId scoping", async () => {
		expect(
			await postConfig({ framerate: 30, sensitivity: 2, sessionId: "s1" }),
		).toBe(200)
		expect(updateConfig).toHaveBeenCalledTimes(1)
		expect(updateConfig).toHaveBeenCalledWith({ sensitivity: 2 }, "s1")
		expect(saveServerConfig).toHaveBeenCalledWith({ framerate: 30 })
		expect(gstStart).toHaveBeenCalledTimes(1)
	})

	it("accepts null framerate to restore native rate", async () => {
		loadServerConfig.mockReturnValue({ frontendPort: 3000, framerate: 60 })
		expect(await postConfig({ framerate: null })).toBe(200)
		expect(saveServerConfig).toHaveBeenCalledWith({ framerate: null })
		expect(gstStart).toHaveBeenCalledTimes(1)
	})

	it("rejects malformed sessionId before mutating sessions or framerate", async () => {
		expect(await postConfig({ sessionId: "", framerate: 60 })).toBe(400)
		expect(updateConfig).not.toHaveBeenCalled()
		expect(saveServerConfig).not.toHaveBeenCalled()
	})

	it.each([0, -5, 30.5, MAX_FRAMERATE + 1])(
		"normalizes legacy unsupported stored framerate %j without restarting on unrelated save",
		async (legacyFramerate) => {
			loadServerConfig.mockReturnValue({
				frontendPort: 3000,
				framerate: legacyFramerate,
				streamQuality: "performance",
			})
			expect(
				await postConfig({
					framerate: null,
					streamQuality: "performance",
					uploadDir: "shared-dir",
				}),
			).toBe(200)
			expect(saveServerConfig).toHaveBeenCalledWith(
				expect.objectContaining({ framerate: null }),
			)
			expect(gstStop).not.toHaveBeenCalled()
			expect(gstStart).not.toHaveBeenCalled()
		},
	)
})

describe("GET /api/config framerate normalization", () => {
	it("normalizes legacy unsupported stored framerate to null", async () => {
		loadServerConfig.mockReturnValue({
			frontendPort: 3000,
			framerate: 30.5,
			streamQuality: "performance",
		})
		const { status, body } = await getConfig()
		expect(status).toBe(200)
		expect(body.config?.framerate).toBeNull()
	})

	it("preserves valid stored framerate", async () => {
		loadServerConfig.mockReturnValue({
			frontendPort: 3000,
			framerate: 60,
			streamQuality: "performance",
		})
		const { status, body } = await getConfig()
		expect(status).toBe(200)
		expect(body.config?.framerate).toBe(60)
	})
})
