import { createServer } from "node:http"
import net from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import { attachSignalingRoutes } from "@/server/signalling/server.ts"
import { loadServerConfig, saveServerConfig } from "@/utils/configHelper.ts"

vi.mock("@/server/signalling/server.ts", () => ({
	attachSignalingRoutes: vi.fn(),
}))

vi.mock("@/utils/configHelper.ts", () => ({
	loadServerConfig: vi.fn(() => ({ frontendPort: 3000 })),
	saveServerConfig: vi.fn(),
}))

describe("Nitro signaling initialization", () => {
	const originalListen = net.Server.prototype.listen

	afterEach(() => {
		vi.restoreAllMocks()
		net.Server.prototype.listen = originalListen
		vi.clearAllMocks()
		vi.unstubAllGlobals()
		vi.unstubAllEnvs()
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

	async function listenOnFreePort() {
		const { default: initialize } = await import("@/server/nitro-plugin.ts")
		initialize({})
		const server = createServer()
		await new Promise<void>((resolve) =>
			server.listen({ port: 0, host: "127.0.0.1" }, resolve),
		)
		const { port } = server.address() as net.AddressInfo
		await new Promise((resolve) => server.close(resolve))
		return port
	}

	it("saves the real port to config once the server is listening", async () => {
		const port = await listenOnFreePort()
		expect(saveServerConfig).toHaveBeenCalledExactlyOnceWith({
			frontendPort: port,
		})
	})

	it("does not rewrite config when the port already matches", async () => {
		vi.spyOn(net.Server.prototype, "address").mockReturnValue({
			port: 3000,
			address: "127.0.0.1",
			family: "IPv4",
		})
		await listenOnFreePort()
		expect(loadServerConfig).toHaveBeenCalled()
		expect(saveServerConfig).not.toHaveBeenCalled()
	})

	it.each(["launch-1", undefined])(
		"answers with the launch ID only when it is set (%s)",
		async (launchId) => {
			vi.stubEnv("REIN_LAUNCH_ID", launchId)
			const { default: initialize } = await import("@/server/nitro-plugin.ts")
			initialize({})
			const server = createServer((_req, res) => res.writeHead(200).end())
			await new Promise<void>((resolve) =>
				server.listen({ port: 0, host: "127.0.0.1" }, resolve),
			)
			const { port } = server.address() as net.AddressInfo
			try {
				const res = await fetch(`http://127.0.0.1:${port}/`)
				expect(res.headers.get("x-rein-launch-id")).toBe(launchId ?? null)
			} finally {
				server.closeAllConnections()
				await new Promise((resolve) => server.close(resolve))
			}
		},
	)

	it("keeps the server running when config cannot be saved", async () => {
		vi.mocked(saveServerConfig).mockImplementationOnce(() => {
			throw new Error("read-only")
		})
		await expect(listenOnFreePort()).resolves.toBeGreaterThan(0)
	})
})
