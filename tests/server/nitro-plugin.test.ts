import { createServer } from "node:http"
import net from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import { attachSignalingRoutes } from "@/server/signalling/server.ts"

vi.mock("@/server/signalling/server.ts", () => ({
	attachSignalingRoutes: vi.fn(),
}))

describe("Nitro signaling initialization", () => {
	const originalListen = net.Server.prototype.listen

	afterEach(() => {
		vi.restoreAllMocks()
		net.Server.prototype.listen = originalListen
		vi.clearAllMocks()
		vi.unstubAllGlobals()
	})

	it("leaves listen untouched for Vite's preview TCP probe", async () => {
		const listen = vi.spyOn(net.Server.prototype, "listen").mockReturnThis()
		vi.stubGlobal("__srvxLoader__", vi.fn())
		const { default: initialize } = await import("@/server/nitro-plugin.ts")
		initialize({})
		vi.unstubAllGlobals()

		expect(net.Server.prototype.listen).toBe(listen)
		new net.Server().listen(0)
		expect(listen).toHaveBeenCalledExactlyOnceWith(0)
		expect(attachSignalingRoutes).not.toHaveBeenCalled()
	})

	it("attaches and forwards standalone listen after preview initialization", async () => {
		const listen = vi.spyOn(net.Server.prototype, "listen").mockReturnThis()
		vi.stubGlobal("__srvxLoader__", vi.fn())
		const { default: initialize } = await import("@/server/nitro-plugin.ts")
		initialize({})
		vi.unstubAllGlobals()
		initialize({})

		const server = createServer()
		const options = { port: 0, host: "127.0.0.1" }
		const ready = vi.fn()
		expect(server.listen(options, ready)).toBe(server)
		expect(attachSignalingRoutes).toHaveBeenCalledExactlyOnceWith(server)
		expect(listen).toHaveBeenCalledExactlyOnceWith(options, ready)
		expect(listen.mock.contexts[0]).toBe(server)
		expect(net.Server.prototype.listen).toBe(listen)
	})
})
