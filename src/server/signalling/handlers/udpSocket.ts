import dgram from "node:dgram"
import logger from "../../../utils/logger.ts"
import {
	RTP_HEADER_BYTES,
	RTP_HOST,
	RTP_PORT,
	RTP_PORT_AUDIO,
} from "../../constants.ts"
import type { ClientSession } from "./sessionStore.ts"

// ---------------------------------------------------------------------------
// UdpSocketManager — owns the UDP sockets that receive RTP from GStreamer
// ---------------------------------------------------------------------------

export interface RtpClientSession {
	pc: {
		connectionState?: ClientSession["pc"]["connectionState"]
		iceConnectionState?: ClientSession["pc"]["iceConnectionState"]
	}
	videoTrack: Pick<
		ClientSession["videoTrack"],
		"writeRtp" | "notifySourceChanged"
	>
	audioTrack: Pick<
		ClientSession["audioTrack"],
		"writeRtp" | "notifySourceChanged"
	>
	bytesSent: number
	mediaPaused?: boolean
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
	private videoSocket: dgram.Socket | null = null
	private audioSocket: dgram.Socket | null = null
	private videoListening = false
	private audioListening = false
	private isBound = false
	private hasError = false
	private isShutdown = false
	private shutdownGeneration = 0
	private rebindTimer: NodeJS.Timeout | null = null
	private rebindBackoffMs = 500
	private readonly maxBackoffMs = 10_000
	private setupPromise: { promise: Promise<void>; startGen: number } | null =
		null

	constructor(private readonly clients: ReadonlyMap<string, RtpClientSession>) {
		this.setup()
	}

	public healthy(): boolean {
		return !this.hasError && this.isBound
	}

	public async shutdown(): Promise<void> {
		this.isShutdown = true
		this.shutdownGeneration++
		this.videoListening = false
		this.audioListening = false
		this.isBound = false
		if (this.rebindTimer) {
			clearTimeout(this.rebindTimer)
			this.rebindTimer = null
		}
		await this.closeSockets()
	}

	public async recreateSockets(): Promise<void> {
		this.isShutdown = false
		await this.setup()
	}

	// -------------------------------------------------------------------------
	// Private
	// -------------------------------------------------------------------------

	private setup(): Promise<void> {
		if (this.setupPromise) {
			const { promise, startGen } = this.setupPromise
			return promise.then(() => {
				// Do not reuse a setup run invalidated by shutdown() before or after its body completed
				if (this.shutdownGeneration !== startGen && !this.isShutdown) {
					return this.setup()
				}
			})
		}
		const startGen = this.shutdownGeneration
		const run = (async () => {
			if (this.isShutdown || this.shutdownGeneration !== startGen) return

			if (this.rebindTimer) {
				clearTimeout(this.rebindTimer)
				this.rebindTimer = null
			}

			this.videoListening = false
			this.audioListening = false
			this.isBound = false

			await this.closeSockets()
			if (this.isShutdown || this.shutdownGeneration !== startGen) return

			try {
				this.createRtpSocket(RTP_PORT, "video")
				this.createRtpSocket(RTP_PORT_AUDIO, "audio")
			} catch (err) {
				logger.error(`Failed to create/bind UDP sockets: ${String(err)}`)
				this.onFailure()
			}
		})().finally(() => {
			if (this.setupPromise?.promise === run) {
				this.setupPromise = null
			}
		})
		this.setupPromise = { promise: run, startGen }
		return run
	}

	private static readonly RCVBUF_VIDEO = 4 * 1024 * 1024
	private static readonly RCVBUF_AUDIO = 512 * 1024

	private createRtpSocket(
		port: number,
		trackKind: "video" | "audio",
	): dgram.Socket {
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
			this.onFailure()
		})

		const isVideo = trackKind === "video"
		if (isVideo) {
			this.videoSocket = socket
		} else {
			this.audioSocket = socket
		}
		let lastSsrc: number | null = null

		socket.on("message", (msg) => {
			if (msg.length < RTP_HEADER_BYTES) return

			// A restarted encoder picks random numbers, which receivers may drop.
			const ssrc = msg.readUInt32BE(8)
			if (ssrc !== lastSsrc) {
				lastSsrc = ssrc
				for (const client of this.clients.values()) {
					const track = isVideo ? client.videoTrack : client.audioTrack
					track.notifySourceChanged({
						sequenceNumber: msg.readUInt16BE(2),
						timestamp: msg.readUInt32BE(4),
					})
				}
			}

			for (const client of this.clients.values()) {
				if (!isClientReadyForMedia(client) || client.mediaPaused) {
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
			if (this.isShutdown) return
			const activeSocket = isVideo ? this.videoSocket : this.audioSocket
			if (socket !== activeSocket) return

			if (isVideo) {
				this.videoListening = true
			} else {
				this.audioListening = true
			}
			if (this.videoListening && this.audioListening) {
				this.isBound = true
				this.hasError = false
				this.rebindBackoffMs = 500
			}
			logger.info(
				`UDP socket listening for ${trackKind} RTP packets on ${RTP_HOST}:${port}`,
			)
		})

		return socket
	}

	private onFailure(): void {
		if (this.isShutdown) return
		this.videoListening = false
		this.audioListening = false
		this.isBound = false
		this.hasError = true
		// Close sockets first; rebind timer fires after the close completes
		this.closeSockets()
			.then(() => {
				if (this.isShutdown || this.rebindTimer) return

				const delay = this.rebindBackoffMs
				logger.warn(`Scheduling UDP socket rebind in ${delay}ms`)
				this.rebindTimer = setTimeout(() => {
					this.rebindTimer = null
					if (!this.isShutdown) {
						this.setup()
					}
				}, delay)
				this.rebindTimer.unref?.()

				this.rebindBackoffMs = Math.min(
					this.rebindBackoffMs * 2,
					this.maxBackoffMs,
				)
			})
			.catch((err) => {
				logger.warn(
					`Error closing sockets during failure recovery: ${String(err)}`,
				)
			})
	}

	private closeSockets(): Promise<void> {
		const sockets = [this.videoSocket, this.audioSocket]
		this.videoSocket = null
		this.audioSocket = null
		const closes = sockets.map(
			(socket) =>
				new Promise<void>((resolve) => {
					if (!socket) return resolve()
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
				}),
		)
		return Promise.all(closes).then(() => {})
	}
}
