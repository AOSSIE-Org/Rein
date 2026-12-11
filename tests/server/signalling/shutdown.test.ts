import { afterEach, expect, it, vi } from "vitest"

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
		start = vi.fn()
		stop = vi.fn()
	},
}))
vi.mock("@/server/signalling/webRTC.ts", () => ({
	WebRTCManager: class {
		shutdown = vi.fn()
	},
}))

afterEach(() => {
	vi.restoreAllMocks()
})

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
