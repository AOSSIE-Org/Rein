import {
	MediaStreamTrack,
	RTCPeerConnection,
	RTCRtpCodecParameters,
	type RTCDataChannel,
} from "werift"
import crypto from "node:crypto"
import type { ServerResponse } from "node:http"
import { InputHandler } from "../InputHandler.ts"
import logger from "../../utils/logger.ts"
import type { InputMessage, InputConfig } from "../types.ts"
import { isKnownToken } from "../tokenStore.ts"
import { ICE_PORT_MAX, ICE_PORT_MIN, MAX_SESSIONS } from "../constants.ts"
import { loadServerConfig } from "../../utils/configHelper.ts"
import { isLoopbackAddress } from "../../utils/net.ts"
import { UdpSocketManager } from "./handlers/udpSocket.ts"
import {
	type ClientSession,
	type SessionSseEvent,
	type SessionSnapshot,
	pushSessionEvent,
	attachSessionSse,
	cleanupSession,
	snapshotSessions,
} from "./handlers/sessionStore.ts"

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function"
	)
}

function isAuthorized(
	remoteAddress: string | undefined,
	authHeader: string | undefined,
	queryToken: string | null,
): boolean {
	if (isLoopbackAddress(remoteAddress)) return true
	const bearer = authHeader?.startsWith("Bearer ")
		? authHeader.slice(7).trim()
		: null
	const token = bearer ?? queryToken
	return token !== null && isKnownToken(token)
}
export type { SessionSnapshot }

export interface HostDiagnostics {
	gstRunning: boolean
	gstError: string | null
	inputError: string | null
	hostStatus: string
}

export class WebRTCManager {
	private readonly clients = new Map<string, ClientSession>()
	private readonly pendingOffers = new Map<string, () => void>()
	private readonly evictingSessions = new Set<string>()
	private readonly closingSessions = new Map<string, Promise<void>>()
	private readonly closingNow = new Set<string>()
	private readonly shutdownWaiters = new Set<() => void>()
	private readonly udp: UdpSocketManager
	private readonly getHostDiagnostics?: () => HostDiagnostics
	private isShutdown = false

	constructor(getHostDiagnostics?: () => HostDiagnostics) {
		this.udp = new UdpSocketManager(this.clients)
		this.getHostDiagnostics = getHostDiagnostics
	}

	public broadcastError(errorType: string, message: string): void {
		for (const session of this.clients.values()) {
			pushSessionEvent(this.clients, session.sessionId, {
				type: "error",
				errorType,
				message,
			})
		}
	}

	public hasError(): boolean {
		return !this.udp.healthy()
	}

	public getInputHandler(sessionId?: string): InputHandler | null {
		if (sessionId) {
			return this.clients.get(sessionId)?.inputHandler ?? null
		}
		const firstClient = this.clients.values().next().value
		return firstClient?.inputHandler ?? null
	}

	// -------------------------------------------------------------------------
	// POST /api/rtc/offer
	public async handleOffer(
		remoteAddress: string | undefined,
		authHeader: string | undefined,
		queryToken: string | null,
	): Promise<
		| { ok: true; sessionId: string; offer: RTCSessionDescriptionInit }
		| { ok: false; status: number; error: string }
	> {
		if (!isAuthorized(remoteAddress, authHeader, queryToken)) {
			return { ok: false, status: 401, error: "Unauthorized" }
		}

		if (this.isShutdown) {
			return {
				ok: false,
				status: 500,
				error: "Failed to create WebRTC offer",
			}
		}

		// Reclaim slots from unanswered/dead sessions before rejecting;
		// in-flight negotiations, connected sessions, and established sessions in
		// "disconnected" ICE recovery are never evicted. Await pc.close() before
		// releasing the slot so werift finishes closing ICE UDP sockets first.
		while (!this.isShutdown && this.activeSessionCount() >= MAX_SESSIONS) {
			const staleId = this.findOldestStaleSessionId()
			if (staleId === null) break
			const staleSession = this.clients.get(staleId)
			if (!staleSession) break
			logger.warn(
				`WebRTC session cap (${MAX_SESSIONS}) reached — evicting stale session: ${staleId}`,
			)
			const closePromise = this.closeSessionPeer(staleId, staleSession.pc)
			if (closePromise) {
				this.evictingSessions.add(staleId)
				let onShutdown!: () => void
				const abortedByShutdown = new Promise<void>((resolve) => {
					onShutdown = resolve
				})
				this.shutdownWaiters.add(onShutdown)
				try {
					await Promise.race([closePromise, abortedByShutdown])
				} finally {
					this.shutdownWaiters.delete(onShutdown)
					this.evictingSessions.delete(staleId)
				}
			}
			if (this.isShutdown) break
			const sizeBefore = this.clients.size
			cleanupSession(this.clients, staleId, false)
			if (this.clients.has(staleId) && this.clients.size >= sizeBefore) break
		}

		if (this.isShutdown) {
			return {
				ok: false,
				status: 500,
				error: "Failed to create WebRTC offer",
			}
		}

		if (this.activeSessionCount() >= MAX_SESSIONS) {
			logger.warn(
				`WebRTC session cap (${MAX_SESSIONS}) reached with active connections — rejecting offer`,
			)
			return { ok: false, status: 429, error: "Too many active sessions" }
		}

		const sessionId = crypto.randomUUID()

		const pc = new RTCPeerConnection({
			iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
			icePortRange: [ICE_PORT_MIN, ICE_PORT_MAX],
			codecs: {
				video: [
					new RTCRtpCodecParameters({
						mimeType: "video/H264",
						clockRate: 90000,
						payloadType: 96,
						rtcpFeedback: [
							{ type: "nack" },
							{ type: "nack", parameter: "pli" },
							{ type: "goog-remb" },
						],
					}),
				],
				audio: [
					new RTCRtpCodecParameters({
						mimeType: "audio/opus",
						clockRate: 48000,
						channels: 2,
						payloadType: 111,
					}),
				],
			},
		})

		const videoTrack = new MediaStreamTrack({ kind: "video" })
		pc.addTrack(videoTrack)

		const audioTrack = new MediaStreamTrack({ kind: "audio" })
		pc.addTrack(audioTrack)

		// Errors that fire synchronously during InputHandler construction or initial
		// health checks arrive before this session exists in this.clients.
		// Buffer them here and flush into pendingEvents after the session is registered.
		const preInitErrors: SessionSseEvent[] = []

		if (this.getHostDiagnostics) {
			const diag = this.getHostDiagnostics()
			if (diag.gstError) {
				preInitErrors.push({
					type: "error",
					errorType: "GStreamer Capture Error",
					message: diag.gstError,
				})
			} else if (!diag.gstRunning && diag.hostStatus === "error") {
				preInitErrors.push({
					type: "error",
					errorType: "Capture Engine Error",
					message: "GStreamer capture engine is not running on the host.",
				})
			}
			if (diag.inputError) {
				preInitErrors.push({
					type: "error",
					errorType: "Input Driver Error",
					message: diag.inputError,
				})
			}
		}

		const inputHandler = new InputHandler(
			this.loadConfig(),
			8,
			(errorType, message) => {
				logger.error(
					`InputHandler error [${sessionId}]: ${errorType} – ${message}`,
				)
				// If the session is already registered, push directly; otherwise
				// buffer so it's not lost before clients.set() is called below.
				if (this.clients.has(sessionId)) {
					pushSessionEvent(this.clients, sessionId, {
						type: "error",
						errorType,
						message,
					})
				} else {
					preInitErrors.push({ type: "error", errorType, message })
				}
			},
		)

		// input-unordered: motion/scroll/zoom : maxRetransmits:0 prevents HOL blocking
		const dcUnordered = pc.createDataChannel("input-unordered", {
			ordered: false,
			maxRetransmits: 0,
		})
		// input-ordered: keyboard/click
		const dcOrdered = pc.createDataChannel("input-ordered", { ordered: true })

		const handleDataMessage = (dc: RTCDataChannel, msg: Buffer | string) => {
			try {
				const raw = typeof msg === "string" ? msg : msg.toString()
				const session = this.clients.get(sessionId)
				if (session) session.bytesRecv += raw.length
				const parsed = JSON.parse(raw)
				if (parsed.type === "ping") {
					const pong = JSON.stringify({
						type: "pong",
						timestamp: parsed.timestamp,
					})
					if (dc.readyState === "open") dc.send(pong)
					return
				}
				inputHandler.handleMessage(parsed as InputMessage).catch((err) => {
					logger.error(`Input handler error [${sessionId}]: ${String(err)}`)
				})
			} catch (err) {
				logger.error(`Input parse error [${sessionId}]: ${String(err)}`)
			}
		}

		dcUnordered.onMessage.subscribe((msg) =>
			handleDataMessage(dcUnordered, msg),
		)
		dcOrdered.onMessage.subscribe((msg) => handleDataMessage(dcOrdered, msg))

		const session: ClientSession = {
			pc,
			videoTrack,
			audioTrack,
			inputHandler,
			sessionId,
			bytesRecv: 0,
			bytesSent: 0,
			dcUnordered,
			dcOrdered,
			sessionSseRes: null,
			pendingEvents: [],
			createdAt: Date.now(),
		}
		let abortOffer: (() => void) | null = null
		const offerAborted = new Promise<never>((_resolve, reject) => {
			abortOffer = () => reject(new Error("Session closed during offer setup"))
		})
		offerAborted.catch(() => {})

		this.clients.set(sessionId, session)
		this.pendingOffers.set(sessionId, () => abortOffer?.())

		session.handshakeTimer = setTimeout(() => {
			session.handshakeTimer = null
			if (!this.clients.has(sessionId)) return
			if (session.pc.connectionState !== "connected") {
				logger.warn(`WebRTC handshake timed out for session: ${sessionId}`)
				this.removeSession(sessionId)
			}
		}, 30_000)
		session.handshakeTimer.unref()

		// Flush errors that fired before the session was registered
		for (const ev of preInitErrors) {
			session.pendingEvents.push(ev)
		}

		pc.onIceCandidate.subscribe((candidate) => {
			if (!candidate) return
			pushSessionEvent(this.clients, sessionId, {
				type: "ice",
				candidate: candidate.toJSON() as RTCIceCandidateInit,
			})
		})
		session.disconnectTimer = null

		// werift reports ICE "completed" for an offer that was never answered, so
		// only connectionState separates a finished handshake from an abandoned
		// one. "closed" is emitted by pc.close(), which every session removal
		// goes through.
		pc.connectionStateChange.subscribe((state) => {
			if (
				(state === "connected" || state === "closed") &&
				session.handshakeTimer
			) {
				clearTimeout(session.handshakeTimer)
				session.handshakeTimer = null
			}
			if (state === "closed") {
				this.pendingOffers.get(sessionId)?.()
			}
		})

		pc.iceConnectionStateChange.subscribe((state) => {
			logger.info(`ICE state [${sessionId}]: ${state}`)

			if (state === "disconnected") {
				if (!session.disconnectTimer) {
					session.disconnectTimer = setTimeout(() => {
						session.disconnectTimer = null
						logger.warn(
							`ICE stayed disconnected for 10 s — cleaning up session: ${sessionId}`,
						)
						this.removeSession(sessionId)
					}, 10_000)
					session.disconnectTimer.unref()
				}
				return
			}

			// Connection recovered — cancel the grace-period timer.
			if (state === "connected" || state === "completed") {
				if (session.disconnectTimer) {
					clearTimeout(session.disconnectTimer)
					session.disconnectTimer = null
				}
				return
			}

			// "failed": immediate cleanup. "closed" is intentionally excluded —
			// werift only emits it when we call pc.close() from inside
			// cleanupSession itself, so handling it here would cause a
			// redundant double-cleanup.
			if (state === "failed") {
				this.removeSession(sessionId)
			}
		})

		let createOfferPromise:
			| ReturnType<RTCPeerConnection["createOffer"]>
			| undefined
		let setLocalPromise: Promise<unknown> | undefined
		try {
			createOfferPromise = pc.createOffer()
			const offer = await Promise.race([createOfferPromise, offerAborted])
			if (this.isShutdown || !this.clients.has(sessionId)) {
				throw new Error("Session closed before setLocalDescription")
			}
			setLocalPromise = pc.setLocalDescription(offer)
			await Promise.race([setLocalPromise, offerAborted])
			if (this.isShutdown || !this.clients.has(sessionId)) {
				throw new Error("Session closed after setLocalDescription")
			}
			logger.info(`Session created, offer sent: ${sessionId}`)
			return { ok: true, sessionId, offer: offer as RTCSessionDescriptionInit }
		} catch (err) {
			logger.error(`Failed to create offer [${sessionId}]: ${String(err)}`)
			if (session.handshakeTimer) {
				clearTimeout(session.handshakeTimer)
				session.handshakeTimer = null
			}
			this.removeSession(sessionId)
			return {
				ok: false,
				status: 500,
				error: "Failed to create WebRTC offer",
			}
		} finally {
			createOfferPromise?.catch(() => {})
			setLocalPromise?.catch(() => {})
			this.pendingOffers.delete(sessionId)
		}
	}

	// -------------------------------------------------------------------------
	// POST /api/rtc/answer
	public async handleAnswer(
		remoteAddress: string | undefined,
		authHeader: string | undefined,
		queryToken: string | null,
		sessionId: string,
		sdp: RTCSessionDescriptionInit,
	): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
		if (!isAuthorized(remoteAddress, authHeader, queryToken)) {
			return { ok: false, status: 401, error: "Unauthorized" }
		}
		const session = this.clients.get(sessionId)
		if (!session) return { ok: false, status: 404, error: "Session not found" }

		try {
			await session.pc.setRemoteDescription(sdp)
			logger.info(`Answer applied for session: ${sessionId}`)
			return { ok: true }
		} catch (err) {
			logger.error(`Failed to apply answer [${sessionId}]: ${String(err)}`)
			this.removeSession(sessionId)
			return { ok: false, status: 400, error: "Failed to apply SDP answer" }
		}
	}

	// -------------------------------------------------------------------------
	// POST /api/rtc/ice
	public async handleIceCandidate(
		remoteAddress: string | undefined,
		authHeader: string | undefined,
		queryToken: string | null,
		sessionId: string,
		candidate: RTCIceCandidateInit,
	): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
		if (!isAuthorized(remoteAddress, authHeader, queryToken)) {
			return { ok: false, status: 401, error: "Unauthorized" }
		}
		const session = this.clients.get(sessionId)
		if (!session) return { ok: false, status: 404, error: "Session not found" }

		try {
			await session.pc.addIceCandidate(candidate)
			return { ok: true }
		} catch (err) {
			logger.error(`Failed to add ICE candidate [${sessionId}]: ${String(err)}`)
			return { ok: false, status: 400, error: "Failed to add ICE candidate" }
		}
	}

	// -------------------------------------------------------------------------
	// GET /api/rtc/session-sse
	public handleSessionSse(
		remoteAddress: string | undefined,
		authHeader: string | undefined,
		queryToken: string | null,
		sessionId: string,
		res: ServerResponse,
	): boolean {
		if (!isAuthorized(remoteAddress, authHeader, queryToken)) return false
		const session = this.clients.get(sessionId)
		if (!session) return false
		attachSessionSse(session, res)
		return true
	}

	// -------------------------------------------------------------------------
	// DELETE /api/rtc/session
	public handleDisconnect(
		remoteAddress: string | undefined,
		authHeader: string | undefined,
		queryToken: string | null,
		sessionId: string,
	): { ok: true } | { ok: false; status: number; error: string } {
		if (!isAuthorized(remoteAddress, authHeader, queryToken)) {
			return { ok: false, status: 401, error: "Unauthorized" }
		}
		if (!this.clients.has(sessionId)) {
			return { ok: false, status: 404, error: "Session not found" }
		}
		this.removeSession(sessionId)
		logger.info(`Session cleanly disconnected: ${sessionId}`)
		return { ok: true }
	}

	// -------------------------------------------------------------------------
	// Public utilities
	public getSessions(): SessionSnapshot[] {
		return snapshotSessions(this.clients)
	}

	public updateConfig(config: Partial<InputConfig>, sessionId?: string) {
		if (sessionId !== undefined) {
			this.clients.get(sessionId)?.inputHandler.updateConfig(config)
			return
		}
		for (const client of this.clients.values()) {
			client.inputHandler.updateConfig(config)
		}
	}

	public async shutdown(): Promise<void> {
		this.isShutdown = true
		for (const wake of this.shutdownWaiters) {
			wake()
		}
		this.shutdownWaiters.clear()
		await this.udp.shutdown()
		for (const sessionId of [...this.clients.keys()]) {
			this.removeSession(sessionId)
		}
	}

	public async recreateUdpSockets(): Promise<void> {
		await this.udp.recreateSockets()
	}

	// Private helpers
	private activeSessionCount(): number {
		let count = this.clients.size
		for (const id of this.closingSessions.keys()) {
			if (!this.clients.has(id)) count++
		}
		return count
	}

	private closeSessionPeer(
		sessionId: string,
		pc: RTCPeerConnection,
	): Promise<void> | undefined {
		const existing = this.closingSessions.get(sessionId)
		if (existing) return existing
		if (this.closingNow.has(sessionId)) return undefined

		this.closingNow.add(sessionId)
		let result: unknown
		try {
			result = pc.close()
		} catch {
			return undefined
		} finally {
			this.closingNow.delete(sessionId)
		}

		if (!isPromiseLike(result)) {
			return undefined
		}

		// Clear the capacity reservation as soon as the original pc.close()
		// settles (fulfilled or rejected) so concurrent removal paths cannot
		// free the slot while werift is still closing ICE UDP sockets.
		const clearClosing = () => {
			this.closingSessions.delete(sessionId)
		}
		const closePromise = Promise.resolve(result).then(
			clearClosing,
			clearClosing,
		)
		this.closingSessions.set(sessionId, closePromise)
		return closePromise
	}

	private removeSession(sessionId: string): void {
		const session = this.clients.get(sessionId)
		if (session) {
			cleanupSession(this.clients, sessionId, false)
			this.closeSessionPeer(sessionId, session.pc)
		}
		this.pendingOffers.get(sessionId)?.()
	}

	private findOldestStaleSessionId(): string | null {
		let oldestId: string | null = null
		let oldestCreatedAt = Number.POSITIVE_INFINITY
		for (const [id, session] of this.clients) {
			if (
				this.pendingOffers.has(id) ||
				this.evictingSessions.has(id) ||
				this.closingSessions.has(id)
			) {
				continue
			}
			const state = session.pc?.connectionState
			// Preserve active sessions, established sessions in ICE recovery
			// ("disconnected" — werift can retain this state even after ICE
			// recovers), and accepted negotiations still completing handshake.
			if (
				state === "connected" ||
				state === "disconnected" ||
				state === "connecting"
			) {
				continue
			}
			const createdAt = session.createdAt ?? 0
			if (oldestId === null || createdAt < oldestCreatedAt) {
				oldestId = id
				oldestCreatedAt = createdAt
			}
		}
		return oldestId
	}

	private loadConfig(): Partial<InputConfig> {
		try {
			const cfg = loadServerConfig()
			return {
				sensitivity:
					typeof cfg.sensitivity === "number" ? cfg.sensitivity : 1.0,
				invertScroll:
					typeof cfg.invertScroll === "boolean" ? cfg.invertScroll : false,
			}
		} catch (e) {
			logger.warn(
				`Failed to read initial config from server-config.json: ${String(e)}`,
			)
		}
		return { sensitivity: 1.0, invertScroll: false }
	}
}
