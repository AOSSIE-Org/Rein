import dgram from "node:dgram"
import logger from "../../../utils/logger.ts"
import { RTP_HOST, RTP_PORT, RTP_PORT_AUDIO } from "../../constants.ts"
import type { ClientSession } from "./sessionStore.ts"

// ---------------------------------------------------------------------------
// UdpSocketManager — owns the UDP sockets that receive RTP from GStreamer
// ---------------------------------------------------------------------------

export interface RtpClientSession {
	pc: {
		connectionState?: ClientSession["pc"]["connectionState"]
		iceConnectionState?: ClientSession["pc"]["iceConnectionState"]
	}
	videoTrack: Pick<ClientSession["videoTrack"], "writeRtp">
	audioTrack: Pick<ClientSession["audioTrack"], "writeRtp">
	bytesSent: number
}

type TrackKind = "video" | "audio"

const TRACK_PORT: Record<TrackKind, number> = {
	video: RTP_PORT,
	audio: RTP_PORT_AUDIO,
}

/**
 * Verifies whether a client session is actively ready to receive and process RTP media packets.
 *
 * Excludes sessions before DTLS/SRTP handshake completion ('new', 'connecting') and terminal states ('failed', 'closed').
 * Accurately handles Werift's ICE reconnection semantics where iceConnectionState recovers to 'connected'/'completed'.
 */
export function isClientReadyForMedia(client: RtpClientSession): boolean {
	const connectionState = client.pc?.connectionState
	const iceConnectionState = client.pc?.iceConnectionState

	const pastInitialHandshake =
		connectionState === "connected" || connectionState === "disconnected"
	const iceConnected =
		iceConnectionState === "connected" || iceConnectionState === "completed"

	return pastInitialHandshake && iceConnected
}

export class UdpSocketManager {
	private readonly sockets: Record<TrackKind, dgram.Socket | null> = {
		video: null,
		audio: null,
	}
	private readonly bound: Record<TrackKind, boolean> = {
		video: false,
		audio: false,
	}
	private readonly rebindTimers: Record<TrackKind, NodeJS.Timeout | null> = {
		video: null,
		audio: null,
	}
	private readonly rebindBackoffMs: Record<TrackKind, number> = {
		video: 500,
		audio: 500,
	}
	private readonly initialBackoffMs = 500
	private readonly maxBackoffMs = 10_000
	private hasError = false
	private isShutdown = false

	constructor(private readonly clients: ReadonlyMap<string, RtpClientSession>) {
		this.setup()
	}

	public healthy(): boolean {
		return !this.hasError && this.bound.video && this.bound.audio
	}

	public async shutdown(): Promise<void> {
		this.isShutdown = true
		this.clearAllRebindTimers()
		await this.closeSockets()
	}

	public async recreateSockets(): Promise<void> {
		this.isShutdown = false
		await this.setup()
	}

	// -------------------------------------------------------------------------
	// Private
	// -------------------------------------------------------------------------

	private async setup(): Promise<void> {
		if (this.isShutdown) return

		this.clearAllRebindTimers()
		await this.closeSockets()
		if (this.isShutdown) return

		this.bindSocket("video")
		this.bindSocket("audio")
	}

	private bindSocket(trackKind: TrackKind): void {
		if (this.isShutdown) return
		const port = TRACK_PORT[trackKind]
		try {
			const socket = this.createRtpSocket(port, trackKind)
			this.sockets[trackKind] = socket
		} catch (err) {
			logger.error(
				`Failed to create/bind ${trackKind} UDP socket: ${String(err)}`,
			)
			this.onFailure(trackKind)
		}
	}

	private static readonly RCVBUF_VIDEO = 4 * 1024 * 1024
	private static readonly RCVBUF_AUDIO = 512 * 1024

	private createRtpSocket(port: number, trackKind: TrackKind): dgram.Socket {
		const socket = dgram.createSocket({ type: "udp4", reuseAddr: true })
		socket.once("listening", () => {
			const bufSize =
				trackKind === "video"
					? UdpSocketManager.RCVBUF_VIDEO
					: UdpSocketManager.RCVBUF_AUDIO
			try {
				socket.setRecvBufferSize(bufSize)
			} catch (e) {
				logger.warn(
					`Could not set UDP recv buffer to ${bufSize} for ${trackKind}: ${String(e)}`,
				)
			}
		})

		socket.on("error", (err) => {
			if (this.isShutdown) return
			logger.error(
				`UDP socket error on port ${port} (${trackKind}):\n${err.stack ?? err}`,
			)
			// Only the failed socket is closed and retried, so the other track
			// keeps forwarding RTP to connected viewers while one port is busy.
			this.onFailure(trackKind)
		})

		const isVideo = trackKind === "video"

		socket.on("message", (msg) => {
			if (this.clients.size === 0) return

			for (const client of this.clients.values()) {
				if (!isClientReadyForMedia(client)) {
					continue
				}

				try {
					const track = isVideo ? client.videoTrack : client.audioTrack
					track.writeRtp(msg)
					client.bytesSent += msg.length
				} catch {
					// Individual track write errors are non-fatal
				}
			}
		})

		socket.bind(port, RTP_HOST, () => {
			// unref so the socket does not prevent the process from exiting cleanly,
			// which ensures the OS port is released promptly on restart.
			socket.unref()
			this.bound[trackKind] = true
			if (this.bound.video && this.bound.audio) {
				this.hasError = false
				this.rebindBackoffMs.video = this.initialBackoffMs
				this.rebindBackoffMs.audio = this.initialBackoffMs
			}
			logger.info(
				`UDP socket listening for ${trackKind} RTP packets on ${RTP_HOST}:${port}`,
			)
		})

		return socket
	}

	private onFailure(trackKind: TrackKind): void {
		if (this.isShutdown || this.rebindTimers[trackKind]) return
		this.bound[trackKind] = false
		this.hasError = true

		void this.closeSocket(trackKind).then(() => {
			if (this.isShutdown || this.rebindTimers[trackKind]) return

			const delay = this.rebindBackoffMs[trackKind]
			logger.warn(`Scheduling ${trackKind} UDP socket rebind in ${delay}ms`)
			this.rebindTimers[trackKind] = setTimeout(() => {
				this.rebindTimers[trackKind] = null
				this.bindSocket(trackKind)
			}, delay)

			this.rebindBackoffMs[trackKind] = Math.min(
				this.rebindBackoffMs[trackKind] * 2,
				this.maxBackoffMs,
			)
		})
	}

	private clearRebindTimer(trackKind: TrackKind): void {
		const timer = this.rebindTimers[trackKind]
		if (timer) {
			clearTimeout(timer)
			this.rebindTimers[trackKind] = null
		}
	}

	private clearAllRebindTimers(): void {
		this.clearRebindTimer("video")
		this.clearRebindTimer("audio")
	}

	private closeSocket(trackKind: TrackKind): Promise<void> {
		const socket = this.sockets[trackKind]
		this.sockets[trackKind] = null
		this.bound[trackKind] = false
		if (!socket) return Promise.resolve()
		return new Promise<void>((resolve) => {
			let done = false
			const finish = () => {
				if (!done) {
					done = true
					resolve()
				}
			}
			const timer = setTimeout(finish, 300)
			try {
				socket.removeAllListeners()
				socket.on("error", () => {})
				socket.close(() => {
					clearTimeout(timer)
					finish()
				})
			} catch {
				clearTimeout(timer)
				finish()
			}
		})
	}

	private closeSockets(): Promise<void> {
		return Promise.all([
			this.closeSocket("video"),
			this.closeSocket("audio"),
		]).then(() => {})
	}
}
