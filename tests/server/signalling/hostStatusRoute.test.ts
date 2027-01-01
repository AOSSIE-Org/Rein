import type { IncomingMessage, ServerResponse } from "node:http"
import { PassThrough } from "node:stream"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { attachSignalingRoutes } from "@/server/signalling/server.ts"

const { probeInputInjector } = vi.hoisted(() => ({
	probeInputInjector: vi.fn(),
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
		loadServerConfig: () => ({ frontendPort: 3000 }),
		saveServerConfig: vi.fn(),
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
	probeInputInjector,
	clearInputInjectorProbeCache: () => {},
}))

vi.mock("@/server/clipboard.ts", () => ({
	getSystemClipboard: () => Promise.resolve(""),
	setSystemClipboard: () => Promise.resolve(),
}))

type ApiHandler = (req: IncomingMessage, res: ServerResponse) => void
let handleApiRequest: ApiHandler

interface StatusBody {
	healthy: boolean
	checks: {
		inputDevice: Record<string, unknown>
		gamepad?: { ok: boolean; error?: string }
	}
}

beforeAll(() => {
	probeInputInjector.mockReturnValue({ ok: true })
	attachSignalingRoutes({
		middlewares: {
			use: (fn: ApiHandler) => {
				handleApiRequest = fn
			},
		},
	})
})

beforeEach(() => {
	probeInputInjector.mockReset()
})

/** Sends a loopback GET /api/host/status and resolves with the parsed body. */
function getStatus(): Promise<StatusBody> {
	return new Promise((resolve) => {
		const req = Object.assign(new PassThrough(), {
			url: "/api/host/status",
			method: "GET",
			headers: {},
			socket: { remoteAddress: "127.0.0.1" },
		})
		const res = {
			writeHead: () => {},
			end: (payload: string) => resolve(JSON.parse(payload)),
		}
		handleApiRequest(
			req as unknown as IncomingMessage,
			res as unknown as ServerResponse,
		)
		req.end()
	})
}

describe("GET /api/host/status gamepad check", () => {
	it("reports a failed gamepad without touching inputDevice", async () => {
		probeInputInjector.mockReturnValue({
			ok: true,
			gamepad: { ok: false, error: "Install the ViGEmBus driver" },
		})
		const body = await getStatus()
		expect(body.checks.gamepad).toEqual({
			ok: false,
			error: "Install the ViGEmBus driver",
		})
		expect(body.checks.inputDevice).toEqual({ ok: true })
		expect("gamepad" in body.checks.inputDevice).toBe(false)
	})

	it("leaves healthy unchanged when the gamepad is missing", async () => {
		probeInputInjector.mockReturnValue({ ok: true, gamepad: { ok: true } })
		const working = await getStatus()
		probeInputInjector.mockReturnValue({
			ok: true,
			gamepad: { ok: false, error: "Install the ViGEmBus driver" },
		})
		const failing = await getStatus()
		expect(failing.healthy).toBe(working.healthy)
		expect(failing.healthy).toBe(true)
	})

	it("omits checks.gamepad when the probe has no gamepad result", async () => {
		probeInputInjector.mockReturnValue({ ok: true })
		const body = await getStatus()
		expect("gamepad" in body.checks).toBe(false)
	})
})
