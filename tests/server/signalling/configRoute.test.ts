import type { IncomingMessage, ServerResponse } from "node:http"
import { PassThrough } from "node:stream"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { attachSignalingRoutes } from "@/server/signalling/server.ts"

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

vi.mock("@/utils/configHelper.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/utils/configHelper.ts")>()
	return {
		...actual,
		loadServerConfig: () => ({ frontendPort: 3000 }),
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
		start() {
			return Promise.resolve()
		}
		stop() {
			return Promise.resolve()
		}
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

beforeAll(() => {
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
