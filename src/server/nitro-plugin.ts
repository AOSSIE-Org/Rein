import type { ServerResponse } from "node:http"
import net from "node:net"
import { loadServerConfig, saveServerConfig } from "../utils/configHelper"
import logger from "../utils/logger"
import { attachSignalingRoutes } from "./signalling/server"

// The server may not be on the configured port (e.g. it was already in use), so
// save the real one for the settings page to read.
function syncConfigPort(server: net.Server): void {
	const address = server.address()
	if (!address || typeof address === "string") return
	try {
		if (loadServerConfig().frontendPort === address.port) return
		saveServerConfig({ frontendPort: address.port })
	} catch (err) {
		logger.warn(`Failed to save the server port to config: ${String(err)}`)
	}
}

// Lets the desktop app confirm that a reply came from the server it started.
function sendLaunchId(server: net.Server): void {
	const launchId = process.env.REIN_LAUNCH_ID
	if (!launchId) return
	server.prependListener("request", (_req: unknown, res: ServerResponse) => {
		res.setHeader("X-Rein-Launch-Id", launchId)
	})
}

// Nitro server plugin – wires up signaling API routes in production.
// Runs inside the compiled .output/server/index.mjs.

// biome-ignore lint/suspicious/noExplicitAny: prototype patching requires any
export default function (_nitroApp: any) {
	// srvx sets this private loader while importing the bundle into Vite's
	// preview server, where configurePreviewServer already attached signaling.
	if (typeof Reflect.get(globalThis, "__srvxLoader__") === "function") return

	const origListen = net.Server.prototype.listen
	// biome-ignore lint/suspicious/noExplicitAny: prototype patching requires any
	net.Server.prototype.listen = function (this: any, ...args: any[]) {
		// Restore immediately — only intercept the first listen() (the srvx server)
		net.Server.prototype.listen = origListen
		// Attach all /api/* handlers + WebRTC + GStreamer to this server
		attachSignalingRoutes(this)
		sendLaunchId(this)
		this.once("listening", () => syncConfigPort(this))
		// biome-ignore lint/suspicious/noExplicitAny: forwarding variadic args
		return (origListen as any).apply(this, args)
	}
}
