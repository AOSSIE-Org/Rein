import type { IncomingMessage, ServerResponse } from "node:http"
import { Transform } from "node:stream"
import logger from "../../utils/logger.ts"
import winston from "winston"
import { getOrCreateActiveToken } from "../tokenStore.ts"
import { CaptureController } from "../gstreamer/captureController.ts"
import { GstManager, probeGstreamer } from "../gstreamer/gstManager.ts"
import { WebRTCManager } from "./webRTC.ts"
import {
	probeInputInjector,
	clearInputInjectorProbeCache,
} from "../InputHandler.ts"
import { getLanIp, isLoopbackAddress } from "../../utils/net.ts"
import {
	requireAuth,
	enforceOriginAndHost,
	parseJsonBody,
	json,
	respondIfPayloadTooLarge,
	PayloadTooLargeError,
	parseRequestUrl,
	parseInputConfig,
} from "./utils.ts"
import {
	loadServerConfig,
	saveServerConfig,
	validateUploadDir,
	type ServerConfig,
} from "../../utils/configHelper.ts"
import { getSystemClipboard, setSystemClipboard } from "../clipboard.ts"
import { CAPTURE_STOP_DELAY_MS } from "../constants.ts"

//routes
import {
	closeDebugSseClients,
	handleSessions,
	handleLatency,
	handleLogs,
} from "./handlers/debug.ts"
import {
	handleOffer,
	handleAnswer,
	handleIce,
	handleSessionSSE,
	handleSessionDelete,
} from "./handlers/rtc.ts"
import {
	closeFileShareEventClients,
	handleFileUpload,
	uploaderLabel,
	handleFileBrowse,
	handleFileList,
	handleFileDownload,
	handleFileDelete,
	handleFileEvents,
} from "./handlers/fileShare.ts"
import type { DebugHandlerDeps } from "./handlers/debug.ts"
import type { RtcHandlerDeps } from "./handlers/rtc.ts"

let gstManager: GstManager | null = null
let webrtcManager: WebRTCManager | null = null
let hostStatus: "stopped" | "starting" | "running" | "error" = "stopped"
const lastReportedLatencyMs: { current: number | null } = { current: null }
let signalingAttached = false
let shuttingDown = false
let lifecycleEpoch = 0
let captureBlocked = false
const capture = new CaptureController({
	isWanted: () => !captureBlocked && (webrtcManager?.hasMediaDemand() ?? false),
	start: resumeCapture,
	suspend: suspendCapture,
	stopDelayMs: CAPTURE_STOP_DELAY_MS,
})

function rejectIfShuttingDown(res: ServerResponse): boolean {
	if (!shuttingDown) return false
	json(res, 503, { error: "Server is shutting down" })
	return true
}

// ---------------------------------------------------------------------------
// SSE log transport
const sseClients = new Set<ServerResponse>()
const LOG_BUFFER_MAX = 500
const logBuffer: string[] = []

class SseTransport extends winston.transports.Stream {
	constructor() {
		const passthrough = new Transform({
			objectMode: true,
			transform(chunk, _enc, cb) {
				this.push(chunk)
				cb()
			},
		})
		super({ stream: passthrough })
		passthrough.on("data", (info: Record<string, unknown>) => {
			const payload = `data: ${JSON.stringify({
				timestamp: info.timestamp ?? new Date().toISOString(),
				level: String(info.level ?? "info").toUpperCase(),
				message: String(info.message ?? ""),
			})}\n\n`
			// Push to replay buffer
			logBuffer.push(payload)
			if (logBuffer.length > LOG_BUFFER_MAX) logBuffer.shift()
			for (const res of sseClients) {
				try {
					res.write(payload)
				} catch {
					sseClients.delete(res)
				}
			}
		})
	}
}

logger.add(new SseTransport())

function getHostDiagnostics() {
	return {
		gstRunning: gstManager?.isRunning() ?? false,
		gstError: gstManager?.getLastError() ?? null,
		inputError: probeInputInjector().error ?? null,
		hostStatus: getEffectiveHostStatus(),
	}
}

function getEffectiveHostStatus():
	| "stopped"
	| "starting"
	| "running"
	| "error" {
	if (
		hostStatus === "running" &&
		(webrtcManager?.hasError() || !gstManager?.isRunning())
	) {
		return "error"
	}
	return hostStatus
}

function createGstManager(): GstManager {
	const mgr = new GstManager()
	mgr.setOnError((err) => {
		hostStatus = "error"
		webrtcManager?.broadcastCaptureError("GStreamer Pipeline Error", err)
	})
	return mgr
}

function createWebRtcManager(): WebRTCManager {
	return new WebRTCManager(getHostDiagnostics, () => capture.demandChanged())
}

async function launchCapture(): Promise<void> {
	const epoch = lifecycleEpoch
	hostStatus = "starting"
	if (!gstManager) gstManager = createGstManager()
	try {
		await gstManager.start()
		if (epoch === lifecycleEpoch) hostStatus = "running"
	} catch (err) {
		if (epoch === lifecycleEpoch) hostStatus = "error"
		throw err
	}
}

async function resumeCapture(): Promise<void> {
	// A failed capture stays failed until a restart, so it cannot retry in a loop.
	if (gstManager?.isRunning() || getEffectiveHostStatus() === "error") return
	await launchCapture()
	logger.info("Screen capture started for a watching client")
}

async function suspendCapture(): Promise<void> {
	if (!gstManager?.isRunning()) return
	if (!gstManager.canResumeSilently()) return
	// Set first: a stopped pipeline with status "running" is reported as an error.
	hostStatus = "stopped"
	await gstManager.stop()
	logger.info("Screen capture stopped, no client is watching")
}

// ---------------------------------------------------------------------------

interface MinimalHttpServer {
	close?: (cb?: () => void) => void
	closeIdleConnections?: () => void
}

let storedHttpServer: MinimalHttpServer | null = null

// Route attachment
// biome-ignore lint/suspicious/noExplicitAny: Vite server instance
export function attachSignalingRoutes(server: any): void {
	if (signalingAttached) {
		logger.warn("Signaling routes already attached, skipping")
		return
	}

	const httpServer = server.httpServer || server
	if (!storedHttpServer) registerShutdownHandlers()
	storedHttpServer = httpServer
	shuttingDown = false

	try {
		// Run initial health probes to log any setup issues upfront
		const inputProbe = probeInputInjector()
		if (!inputProbe.ok) {
			logger.warn(
				`[HealthCheck] Input device initialization warning: ${inputProbe.error}`,
			)
		}
		const gstProbe = probeGstreamer(true)
		if (!gstProbe.ok) {
			logger.warn(`[HealthCheck] GStreamer binary warning: ${gstProbe.error}`)
		}

		captureBlocked = false
		if (!webrtcManager) {
			webrtcManager = createWebRtcManager()
		}

		const handleApiRequest = (
			req: IncomingMessage,
			res: ServerResponse,
			next?: () => void,
		) => {
			const url = parseRequestUrl(req)
			if (!url) {
				json(res, 400, { error: "Invalid request URL" })
				return
			}
			const { pathname } = url

			if (!pathname.startsWith("/api/")) {
				next?.()
				return
			}

			const remoteAddr = req.socket.remoteAddress

			// ------------------------------------------------------------------

			// Host lifecycle  GET/POST /api/host/*
			if (pathname === "/api/host/start" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				if (rejectIfShuttingDown(res)) return
				if (hostStatus === "running" || hostStatus === "starting") {
					json(res, 200, { status: getEffectiveHostStatus() })
					return
				}
				const epoch = ++lifecycleEpoch
				captureBlocked = false
				hostStatus = "starting"
				capture
					.run(async () => {
						if (shuttingDown || epoch !== lifecycleEpoch) return
						if (!webrtcManager) webrtcManager = createWebRtcManager()
						await launchCapture()
					})
					.catch((err) => {
						logger.error(`Failed to start GStreamer: ${err}`)
					})
				capture.demandChanged()
				json(res, 200, { status: getEffectiveHostStatus() })
				return
			}

			if (pathname === "/api/host/stop" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				const epoch = ++lifecycleEpoch
				captureBlocked = true
				capture.cancelStop()
				hostStatus = "stopped"
				capture
					.run(async () => {
						if (!shuttingDown && !webrtcManager) {
							webrtcManager = createWebRtcManager()
						}
						if (gstManager) {
							await gstManager.stop()
							gstManager = null
						}
						if (epoch === lifecycleEpoch) {
							hostStatus = "stopped"
						}
					})
					.then(() => {
						json(res, 200, { status: hostStatus })
					})
					.catch((err) => {
						logger.error(`Error stopping GStreamer: ${err}`)
						json(res, 500, { error: "Failed to stop host engine" })
					})
				return
			}

			if (pathname === "/api/host/restart" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				if (rejectIfShuttingDown(res)) return
				restartServer()
					.then(() =>
						json(res, 200, { ok: true, status: getEffectiveHostStatus() }),
					)
					.catch((err) =>
						json(res, shuttingDown ? 503 : 500, {
							ok: false,
							error: shuttingDown
								? "Server is shutting down"
								: `Failed to restart server: ${String(err)}`,
						}),
					)
				return
			}

			if (pathname === "/api/host/status" && req.method === "GET") {
				if (!requireAuth(req, res)) return
				// The gamepad is optional, so it is reported but not part of "healthy".
				const { gamepad, ...inputHealth } = probeInputInjector()
				const gstProbe = probeGstreamer()
				const gstError = gstManager?.getLastError() ?? null
				const isGstRunning = gstManager?.isRunning() ?? false
				const gstOk =
					gstProbe.ok &&
					!gstError &&
					hostStatus !== "error" &&
					(hostStatus !== "running" || isGstRunning)
				const udpOk = webrtcManager ? !webrtcManager.hasError() : true

				json(res, 200, {
					status: getEffectiveHostStatus(),
					healthy: inputHealth.ok && gstOk && udpOk,
					checks: {
						inputDevice: inputHealth,
						...(gamepad ? { gamepad } : {}),
						gstreamer: {
							ok: gstOk,
							error: gstError || gstProbe.error,
						},
						udpRelay: { ok: udpOk },
					},
				})
				return
			}

			if (pathname === "/api/host/ip" && req.method === "GET") {
				if (!requireAuth(req, res)) return
				json(res, 200, { ip: getLanIp() })
				return
			}

			// ------------------------------------------------------------------

			// Auth  POST /api/auth/token  (localhost only)
			if (pathname === "/api/auth/token" && req.method === "POST") {
				if (!enforceOriginAndHost(req, res)) return
				if (!isLoopbackAddress(remoteAddr)) {
					json(res, 403, { error: "Localhost only" })
					return
				}
				json(res, 200, { token: getOrCreateActiveToken() })
				return
			}

			const rtcDeps: RtcHandlerDeps = { webrtcManager }

			if (pathname === "/api/rtc/offer" && req.method === "POST") {
				if (rejectIfShuttingDown(res)) return
				handleOffer(req, res, rtcDeps)
				return
			}

			if (pathname === "/api/rtc/answer" && req.method === "POST") {
				handleAnswer(req, res, rtcDeps)
				return
			}

			if (pathname === "/api/rtc/ice" && req.method === "POST") {
				handleIce(req, res, rtcDeps)
				return
			}

			if (pathname === "/api/rtc/session-sse" && req.method === "GET") {
				if (rejectIfShuttingDown(res)) return
				handleSessionSSE(req, res, rtcDeps)
				return
			}

			if (pathname === "/api/rtc/session" && req.method === "DELETE") {
				handleSessionDelete(req, res, rtcDeps)
				return
			}

			// ------------------------------------------------------------------
			// Clipboard  POST /api/clipboard/*
			if (pathname === "/api/clipboard/copy" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				parseJsonBody<{ sessionId?: string }>(req)
					.catch((err) => {
						if (err instanceof PayloadTooLargeError) throw err
						return {} as { sessionId?: string }
					})
					.then(async (body) => {
						try {
							const handler = webrtcManager?.getInputHandler(body.sessionId)
							if (!handler) {
								json(res, 400, { ok: false, error: "Active session required" })
								return
							}

							await handler.handleMessage({ type: "copy" })
							// Wait 100ms for OS clipboard to populate after Ctrl+C
							await new Promise((r) => setTimeout(r, 100))

							const text = await getSystemClipboard()
							json(res, 200, { ok: true, text })
						} catch (err) {
							logger.error(`Error in /api/clipboard/copy: ${String(err)}`)
							json(res, 500, { ok: false, error: "Failed to copy clipboard" })
						}
					})
					.catch((err) => {
						if (respondIfPayloadTooLarge(res, err)) return
						logger.error(`Error in /api/clipboard/copy: ${String(err)}`)
						json(res, 400, { ok: false, error: "Failed to copy clipboard" })
					})
				return
			}

			if (pathname === "/api/clipboard/paste" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				parseJsonBody<{ sessionId?: string; text?: string }>(req)
					.then(async (body) => {
						try {
							const handler = webrtcManager?.getInputHandler(body.sessionId)
							if (!handler) {
								json(res, 400, { ok: false, error: "Active session required" })
								return
							}

							// If client sent text, write it to host clipboard first
							if (typeof body.text === "string") {
								await setSystemClipboard(body.text)
								await new Promise((r) => setTimeout(r, 50))
							}

							// Trigger paste on host (either pasting the new text or existing host clipboard)
							await handler.handleMessage({ type: "paste" })
							json(res, 200, { ok: true })
						} catch (err) {
							logger.error(`Error in /api/clipboard/paste: ${String(err)}`)
							json(res, 500, { ok: false, error: "Failed to paste clipboard" })
						}
					})
					.catch((err) => {
						if (respondIfPayloadTooLarge(res, err)) return
						json(res, 400, { ok: false, error: String(err) })
					})
				return
			}

			// ------------------------------------------------------------------
			// Config  POST /api/config
			if (pathname === "/api/config" && req.method === "GET") {
				if (!requireAuth(req, res)) return
				const { framerate, streamQuality, frontendPort, uploadDir } =
					loadServerConfig()
				json(res, 200, {
					ok: true,
					config: {
						framerate: framerate ?? null,
						streamQuality: streamQuality ?? "performance",
						frontendPort: frontendPort ?? null,
						uploadDir: uploadDir ?? null,
					},
				})
				return
			}

			if (pathname === "/api/config" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				parseJsonBody<
					Record<string, unknown> & {
						framerate?: number | null
						streamQuality?: string
						frontendPort?: number
						uploadDir?: string
						sessionId?: string
					}
				>(req)
					.then(async (config) => {
						const {
							framerate,
							streamQuality,
							frontendPort,
							uploadDir,
							sessionId,
							...rest
						} = config
						// With a sessionId, only that session's input settings change, so a
						// malformed one must not fall through to updating every session.
						if (
							"sessionId" in config &&
							(typeof sessionId !== "string" || sessionId === "")
						) {
							json(res, 400, { ok: false, error: "Invalid sessionId" })
							return
						}
						const parsedInput = parseInputConfig(rest)
						if (!parsedInput.ok) {
							json(res, 400, { ok: false, error: parsedInput.error })
							return
						}
						if (Object.keys(parsedInput.config).length > 0) {
							webrtcManager?.updateConfig(parsedInput.config, sessionId)
						}
						// GStreamer and server fields are persisted to writable config and take effect on restart
						const gstFields: Partial<ServerConfig> = {}
						if ("framerate" in config) gstFields.framerate = framerate ?? null
						if ("uploadDir" in config && typeof uploadDir === "string") {
							const uploadDirCheck = validateUploadDir(uploadDir)
							if (!uploadDirCheck.ok) {
								json(res, 400, { ok: false, error: uploadDirCheck.error })
								return
							}
							gstFields.uploadDir = uploadDirCheck.value
						}
						if ("streamQuality" in config) {
							const q = streamQuality
							if (
								q === "performance" ||
								q === "intermediate" ||
								q === "quality"
							) {
								gstFields.streamQuality = q
							}
						}
						if (
							typeof frontendPort === "number" &&
							Number.isInteger(frontendPort) &&
							frontendPort >= 1 &&
							frontendPort <= 65535
						) {
							gstFields.frontendPort = frontendPort
						}
						const currentCfg = loadServerConfig()
						const hasGstChange =
							("framerate" in config &&
								(framerate ?? null) !== (currentCfg.framerate ?? null)) ||
							("streamQuality" in config &&
								streamQuality !== undefined &&
								streamQuality !== (currentCfg.streamQuality ?? "performance"))

						if (Object.keys(gstFields).length > 0) {
							saveServerConfig(gstFields)
							if (hasGstChange) {
								try {
									await restartServer()
									json(res, 200, { ok: true })
									return
								} catch (err) {
									logger.error(
										`Failed to restart server after config update: ${err}`,
									)
									json(res, 500, {
										ok: false,
										error: `Failed to restart server: ${String(err)}`,
									})
									return
								}
							}
						}
						json(res, 200, { ok: true })
					})
					.catch((err) => {
						if (respondIfPayloadTooLarge(res, err)) return
						json(res, 400, { ok: false, error: String(err) })
					})
				return
			}

			// ------------------------------------------------------------------
			// Debug  GET /api/debug/*
			const debugDeps: DebugHandlerDeps = {
				webrtcManager,
				getEffectiveHostStatus,
				lastReportedLatencyMs,
				sseClients,
				logBuffer,
			}

			if (pathname === "/api/debug/sessions" && req.method === "GET") {
				handleSessions(req, res, debugDeps)
				return
			}

			if (pathname === "/api/debug/report-latency" && req.method === "POST") {
				handleLatency(req, res, debugDeps)
				return
			}

			if (pathname === "/api/debug/logs" && req.method === "GET") {
				if (rejectIfShuttingDown(res)) return
				handleLogs(req, res, debugDeps)
				return
			}

			// ------------------------------------------------------------------
			// File sharing  /api/files/*
			if (pathname === "/api/files/browse" && req.method === "GET") {
				handleFileBrowse(req, res).catch((err) => {
					logger.error(`File browse handler error: ${err}`)
				})
				return
			}

			if (pathname === "/api/files/upload" && req.method === "POST") {
				handleFileUpload(
					req,
					res,
					uploaderLabel(req.socket.remoteAddress),
				).catch((err) => {
					logger.error(`File upload handler error: ${err}`)
				})
				return
			}

			if (pathname === "/api/files/list" && req.method === "GET") {
				handleFileList(req, res)
				return
			}

			if (pathname === "/api/files/download" && req.method === "GET") {
				handleFileDownload(req, res)
				return
			}

			if (pathname === "/api/files" && req.method === "DELETE") {
				handleFileDelete(req, res).catch((err) => {
					logger.error(`File delete handler error: ${String(err)}`)
				})
				return
			}

			if (pathname === "/api/files/events" && req.method === "GET") {
				if (rejectIfShuttingDown(res)) return
				handleFileEvents(req, res)
				return
			}

			json(res, 404, { error: "API endpoint not found" })
		}

		// Vite dev: inject into its connect middleware stack.
		// Production / Nitro: wire directly onto the raw HTTP server.
		if (server.middlewares) {
			server.middlewares.use(handleApiRequest)
		} else if (httpServer && typeof httpServer.on === "function") {
			const existingListeners = httpServer.listeners("request") as ((
				req: IncomingMessage,
				res: ServerResponse,
			) => void)[]
			httpServer.removeAllListeners("request")
			httpServer.on("request", (req: IncomingMessage, res: ServerResponse) => {
				const next = () => {
					for (const listener of existingListeners) {
						listener.call(httpServer, req, res)
					}
				}
				handleApiRequest(req, res, next)
			})
		}

		signalingAttached = true
		logger.info("HTTP REST signaling routes attached")
	} catch (err) {
		signalingAttached = false
		throw err
	}
}

export async function stopServer(): Promise<void> {
	shuttingDown = true
	signalingAttached = false
	const epoch = ++lifecycleEpoch
	// Clients reconnect while the server closes, which must not restart capture.
	captureBlocked = true
	capture.cancelStop()
	hostStatus = "stopped"

	// Close SSE streams immediately so httpServer.close() is not blocked behind queued lifecycle work.
	closeDebugSseClients(sseClients)
	closeFileShareEventClients()

	return capture.run(async () => {
		if (epoch === lifecycleEpoch) {
			hostStatus = "stopped"
		}
		closeDebugSseClients(sseClients)
		closeFileShareEventClients()

		const errors: unknown[] = []
		if (webrtcManager) {
			try {
				await webrtcManager.shutdown()
				webrtcManager = null
			} catch (err) {
				errors.push(err)
			}
		}
		if (gstManager) {
			try {
				await gstManager.stop()
				gstManager = null
			} catch (err) {
				errors.push(err)
			}
		}
		if (errors.length === 1) throw errors[0]
		if (errors.length > 1) {
			throw new AggregateError(errors, "Failed to stop server cleanly")
		}
	})
}

export async function restartServer(): Promise<void> {
	if (shuttingDown) {
		throw new Error("Server is shutting down")
	}
	const epoch = ++lifecycleEpoch
	captureBlocked = false
	capture.cancelStop()
	const restart = capture.run(async () => {
		if (shuttingDown) {
			throw new Error("Server is shutting down")
		}
		if (epoch !== lifecycleEpoch) {
			throw new Error("Server restart superseded")
		}
		logger.info("Executing full server engine restart...")
		const wasWatched = webrtcManager?.hasMediaDemand() ?? false
		hostStatus = "starting"
		clearInputInjectorProbeCache()

		if (gstManager) {
			try {
				await gstManager.stop()
			} catch (err) {
				logger.warn(`Error stopping GStreamer during restart: ${err}`)
			}
			gstManager = null
		}

		if (webrtcManager) {
			try {
				await webrtcManager.shutdown()
			} catch (err) {
				logger.warn(`Error shutting down WebRTC during restart: ${err}`)
			}
			webrtcManager = null
		}

		// 200ms pause ensures OS releases bound UDP sockets (5004/5005) completely
		await new Promise((resolve) => setTimeout(resolve, 200))

		if (shuttingDown) {
			throw new Error("Server is shutting down")
		}
		if (epoch !== lifecycleEpoch) {
			throw new Error("Server restart superseded")
		}

		try {
			webrtcManager = createWebRtcManager()
			// Watching clients reconnect in a moment. Without any, stay idle.
			if (wasWatched) await launchCapture()
			else hostStatus = "stopped"
			logger.info("Server engine successfully restarted")
		} catch (err) {
			if (epoch === lifecycleEpoch && !shuttingDown) {
				hostStatus = "error"
			}
			logger.error(`Failed to start server engine during restart: ${err}`)
			throw err
		}
	})
	const followDemand = () => capture.demandChanged()
	restart.then(followDemand, followDemand)
	return restart
}

function registerShutdownHandlers(): void {
	const handleExitSignal = async (signal: string) => {
		logger.info(`Received ${signal}, shutting down server...`)
		let closeTimer: ReturnType<typeof setTimeout> | undefined
		try {
			const serverInstance = storedHttpServer
			// Stop accepting new connections before waiting on queued lifecycle work.
			const closePromise =
				serverInstance && typeof serverInstance.close === "function"
					? new Promise<void>((resolve) => {
							serverInstance.close?.(() => resolve())
						})
					: Promise.resolve()
			const stopPromise = stopServer().catch((err) => {
				logger.error(`Error shutting down server on ${signal}: ${err}`)
			})
			if (
				serverInstance &&
				typeof serverInstance.closeIdleConnections === "function"
			) {
				serverInstance.closeIdleConnections()
			}
			// Bound both queued lifecycle work (e.g. pending Wayland portal setup)
			// and HTTP connection drain so a stalled operation cannot block exit.
			await Promise.race([
				Promise.all([stopPromise, closePromise]),
				new Promise<void>((resolve) => {
					closeTimer = setTimeout(resolve, 5_000)
					closeTimer.unref?.()
				}),
			])
		} catch (err) {
			logger.error(`Error shutting down server on ${signal}: ${err}`)
		} finally {
			if (closeTimer) clearTimeout(closeTimer)
			process.exit(0)
		}
	}
	process.once("SIGINT", () => {
		handleExitSignal("SIGINT")
	})
	process.once("SIGTERM", () => {
		handleExitSignal("SIGTERM")
	})
}
