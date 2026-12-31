import type { IncomingMessage, ServerResponse } from "node:http"
import { Transform } from "node:stream"
import logger from "../../utils/logger.ts"
import winston from "winston"
import { getOrCreateActiveToken } from "../tokenStore.ts"
import { GstManager, probeGstreamer } from "../gstreamer/gstManager.ts"
import {
	AutoQualityController,
	type StreamQuality,
} from "../gstreamer/autoQuality.ts"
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
	type ServerConfig,
} from "../../utils/configHelper.ts"
import { getSystemClipboard, setSystemClipboard } from "../clipboard.ts"

//routes
import { handleSessions, handleLatency, handleLogs } from "./handlers/debug.ts"
import {
	handleOffer,
	handleAnswer,
	handleIce,
	handleSessionSSE,
	handleSessionDelete,
} from "./handlers/rtc.ts"
import {
	handleFileUpload,
	handleFileBrowse,
	handleFileList,
	handleFileDownload,
	handleFileDelete,
	handleFileEvents,
} from "./handlers/fileShare.ts"
import type { DebugHandlerDeps } from "./handlers/debug.ts"
import type { RtcHandlerDeps } from "./handlers/rtc.ts"
import path from "node:path"

let gstManager: GstManager | null = null
let webrtcManager: WebRTCManager | null = null
let hostStatus: "stopped" | "starting" | "running" | "error" = "stopped"
const lastReportedLatencyMs: { current: number | null } = { current: null }
let signalingAttached = false
let lifecyclePromise: Promise<void> = Promise.resolve()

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

const AUTO_QUALITY_ENTRY_TTL_MS = 30 * 60 * 1000
const QUALITY_ORDER: StreamQuality[] = [
	"performance",
	"intermediate",
	"quality",
]
const autoQualityControllers = new Map<
	string,
	{ controller: AutoQualityController; lastSeen: number }
>()

function getConfiguredQuality(): StreamQuality {
	const cfg = loadServerConfig()
	return cfg.streamQuality === "intermediate" || cfg.streamQuality === "quality"
		? cfg.streamQuality
		: "performance"
}

function activeSessionKeys(): Set<string> {
	return new Set(
		(webrtcManager?.getSessions() ?? []).map((s) => `session:${s.id}`),
	)
}

function pruneAutoQualityControllers(now = Date.now()): void {
	const active = activeSessionKeys()
	for (const [source, entry] of autoQualityControllers) {
		const expired = now - entry.lastSeen > AUTO_QUALITY_ENTRY_TTL_MS
		const staleSession =
			source.startsWith("session:") &&
			!active.has(source) &&
			now - entry.lastSeen > 10_000
		if (expired || staleSession) {
			autoQualityControllers.delete(source)
		}
	}
}

function getAutoQualityController(source = "default"): AutoQualityController {
	pruneAutoQualityControllers()
	let entry = autoQualityControllers.get(source)
	if (!entry) {
		entry = {
			controller: new AutoQualityController({
				initial: getConfiguredQuality(),
			}),
			lastSeen: 0,
		}
		autoQualityControllers.set(source, entry)
	}
	entry.lastSeen = Date.now()
	return entry.controller
}

function getAggregatedRecommendation(): StreamQuality {
	pruneAutoQualityControllers()
	const active = activeSessionKeys()
	let lowestIndex = -1
	for (const [source, { controller }] of autoQualityControllers) {
		if (source.startsWith("session:") && !active.has(source)) continue
		const idx = QUALITY_ORDER.indexOf(controller.current())
		if (lowestIndex === -1 || idx < lowestIndex) lowestIndex = idx
	}
	return lowestIndex === -1
		? getConfiguredQuality()
		: QUALITY_ORDER[lowestIndex]
}

function resetAutoQualityControllers(): void {
	const initial = getConfiguredQuality()
	for (const { controller } of autoQualityControllers.values()) {
		controller.reset(initial)
	}
}

function getHostDiagnostics() {
	return {
		gstRunning: gstManager?.isRunning() ?? false,
		gstError: gstManager?.getLastError() ?? null,
		autoQuality: loadServerConfig().autoQuality ?? false,
		recommendedQuality: getAggregatedRecommendation(),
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
		webrtcManager?.broadcastError("GStreamer Pipeline Error", err)
	})
	return mgr
}

// ---------------------------------------------------------------------------

interface MinimalHttpServer {
	close?: (cb?: () => void) => void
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

	try {
		// Run initial health probes to log any setup issues upfront
		const inputProbe = probeInputInjector()
		if (!inputProbe.ok) {
			logger.warn(
				`[HealthCheck] Input device initialization warning: ${inputProbe.error}`,
			)
		}
		const gstProbe = probeGstreamer()
		if (!gstProbe.ok) {
			logger.warn(`[HealthCheck] GStreamer binary warning: ${gstProbe.error}`)
		}

		if (!webrtcManager) {
			webrtcManager = new WebRTCManager(getHostDiagnostics)
		}

		if (!gstManager) {
			gstManager = createGstManager()
			hostStatus = "starting"
			lifecyclePromise = lifecyclePromise
				.then(async () => {
					if (!gstManager) return
					await gstManager.start()
					hostStatus = "running"
					logger.info("GStreamer capture engine started")
				})
				.catch((err) => {
					logger.error(`Failed to start GStreamer capture engine: ${err}`)
					hostStatus = "error"
				})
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
				if (hostStatus === "running") {
					json(res, 200, { status: getEffectiveHostStatus() })
					return
				}
				lifecyclePromise = lifecyclePromise
					.then(async () => {
						hostStatus = "starting"
						if (!gstManager) gstManager = createGstManager()
						await gstManager.start()
						hostStatus = "running"
					})
					.catch((err) => {
						logger.error(`Failed to start GStreamer: ${err}`)
						hostStatus = "error"
					})
				json(res, 200, { status: getEffectiveHostStatus() })
				return
			}

			if (pathname === "/api/host/stop" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				lifecyclePromise = lifecyclePromise
					.then(async () => {
						hostStatus = "stopped"
						if (gstManager) {
							await gstManager.stop()
							gstManager = null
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
				restartServer()
					.then(() =>
						json(res, 200, { ok: true, status: getEffectiveHostStatus() }),
					)
					.catch((err) =>
						json(res, 500, {
							ok: false,
							error: `Failed to restart server: ${String(err)}`,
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
				const {
					framerate,
					streamQuality,
					frontendPort,
					uploadDir,
					autoQuality,
				} = loadServerConfig()
				json(res, 200, {
					ok: true,
					config: {
						framerate: framerate ?? null,
						streamQuality: streamQuality ?? "performance",
						autoQuality: autoQuality ?? false,
						recommendedQuality: getAggregatedRecommendation(),
						frontendPort: frontendPort ?? null,
						uploadDir: uploadDir ?? null,
					},
				})
				return
			}

			if (pathname === "/api/rtc/quality-stats" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				parseJsonBody<{
					packetsLost?: unknown
					packetsReceived?: unknown
					sessionId?: unknown
				}>(req)
					.then((body) => {
						if (!loadServerConfig().autoQuality) {
							json(res, 200, {
								ok: true,
								quality: getAggregatedRecommendation(),
								enabled: false,
							})
							return
						}
						const packetsLost =
							typeof body.packetsLost === "number" ? body.packetsLost : NaN
						const packetsReceived =
							typeof body.packetsReceived === "number"
								? body.packetsReceived
								: NaN
						if (
							!Number.isFinite(packetsLost) ||
							!Number.isFinite(packetsReceived) ||
							packetsReceived < 0
						) {
							json(res, 400, { ok: false, error: "Invalid quality stats" })
							return
						}
						const source =
							typeof body.sessionId === "string" && body.sessionId
								? `session:${body.sessionId}`
								: "default"
						if (
							source.startsWith("session:") &&
							!activeSessionKeys().has(source)
						) {
							json(res, 200, {
								ok: true,
								quality: getAggregatedRecommendation(),
								enabled: true,
								ignored: true,
							})
							return
						}
						const controller = getAutoQualityController(source)
						const decision = controller.sample({
							packetsLost,
							packetsReceived,
							now: Date.now(),
						})
						if (decision) {
							logger.info(
								`Auto quality recommends ${decision.quality}: ${decision.reason}`,
							)
						}
						json(res, 200, {
							ok: true,
							enabled: true,
							quality: controller.current(),
							decision,
						})
					})
					.catch((err) => {
						if (respondIfPayloadTooLarge(res, err)) return
						json(res, 400, { ok: false, error: String(err) })
					})
				return
			}

			if (pathname === "/api/config" && req.method === "POST") {
				if (!requireAuth(req, res)) return
				parseJsonBody<
					Record<string, unknown> & {
						framerate?: number | null
						streamQuality?: string
						autoQuality?: unknown
						frontendPort?: number
						uploadDir?: string
						sessionId?: string
					}
				>(req)
					.then(async (config) => {
						const {
							framerate,
							streamQuality,
							autoQuality,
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
							const trimmedDir = uploadDir.trim()
							if (trimmedDir && !trimmedDir.includes("\0")) {
								gstFields.uploadDir = path.resolve(trimmedDir)
							}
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
						if ("autoQuality" in config && typeof autoQuality === "boolean") {
							gstFields.autoQuality = autoQuality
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
							if ("streamQuality" in gstFields || "autoQuality" in gstFields) {
								resetAutoQualityControllers()
							}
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
				handleFileUpload(req, res, "host").catch((err) => {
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
				handleFileDelete(req, res)
				return
			}

			if (pathname === "/api/files/events" && req.method === "GET") {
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

export async function stopServer() {
	signalingAttached = false
	autoQualityControllers.clear()
	if (webrtcManager) await webrtcManager.shutdown()
	if (gstManager) await gstManager.stop()
}

export async function restartServer(): Promise<void> {
	const restart = lifecyclePromise.then(async () => {
		logger.info("Executing full server engine restart...")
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

		try {
			webrtcManager = new WebRTCManager(getHostDiagnostics)
			gstManager = createGstManager()
			await gstManager.start()
			hostStatus = "running"
			logger.info("Server engine successfully restarted")
		} catch (err) {
			hostStatus = "error"
			logger.error(`Failed to start server engine during restart: ${err}`)
			throw err
		}
	})
	lifecyclePromise = restart.catch(() => undefined)
	return restart
}

function registerShutdownHandlers(): void {
	const handleExitSignal = async (signal: string) => {
		logger.info(`Received ${signal}, shutting down server...`)
		try {
			await stopServer()
			if (storedHttpServer && typeof storedHttpServer.close === "function") {
				const serverInstance = storedHttpServer
				await new Promise<void>((resolve) => {
					serverInstance.close?.(() => resolve())
				})
			}
		} catch (err) {
			logger.error(`Error shutting down server on ${signal}: ${err}`)
		} finally {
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
