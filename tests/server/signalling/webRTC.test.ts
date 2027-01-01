import { IncomingMessage, ServerResponse } from "node:http"
import { Socket } from "node:net"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClientSession } from "@/server/signalling/handlers/sessionStore.ts"

const HANDSHAKE_TIMEOUT_MS = 30_000

const { logger, peers, applyLocal } = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	peers: [] as FakePeer[],
	applyLocal: vi.fn<() => Promise<void>>(),
}))

vi.mock("@/utils/logger.ts", () => ({ default: logger }))

// The tests must not bind the RTP relay sockets or touch real input devices.
vi.mock("@/server/signalling/handlers/udpSocket.ts", () => ({
	UdpSocketManager: class {
		healthy() {
			return true
		}
		async shutdown() {}
		async recreateSockets() {}
	},
}))
vi.mock("@/server/InputHandler.ts", () => ({
	InputHandler: class {
		async handleMessage() {}
		updateConfig() {}
		destroy() {}
	},
}))
vi.mock("@/utils/configHelper.ts", () => ({ loadServerConfig: () => ({}) }))

// Minimal stand-in for werift's RTCPeerConnection that follows the behaviour
// of the installed version: once the local offer is set, the ICE state is
// already "completed" even though no answer has arrived, while connectionState
// stays "new" until the peer answers and the transport connects. close() moves
// both states to "closed" and notifies subscribers.
vi.mock("werift", () => {
	class FakeEvent<T extends unknown[]> {
		private readonly subscribers = new Set<(...args: T) => void>()
		subscribe(fn: (...args: T) => void) {
			this.subscribers.add(fn)
			return { unSubscribe: () => this.subscribers.delete(fn) }
		}
		execute(...args: T) {
			for (const fn of [...this.subscribers]) fn(...args)
		}
	}

	class RTCPeerConnection {
		iceConnectionState = "new"
		connectionState = "new"
		readonly iceConnectionStateChange = new FakeEvent<[string]>()
		readonly connectionStateChange = new FakeEvent<[string]>()
		readonly onIceCandidate = new FakeEvent<[unknown]>()

		constructor(readonly config: unknown) {
			peers.push(this)
		}
		addTrack() {}
		createDataChannel() {
			return { readyState: "connecting", onMessage: new FakeEvent() }
		}
		async createOffer() {
			return { type: "offer", sdp: "v=0" }
		}
		async setLocalDescription() {
			this.setIce("checking")
			await applyLocal()
			this.setIce("completed")
			this.onIceCandidate.execute(undefined)
		}
		close() {
			this.connectionState = "closed"
			this.connectionStateChange.execute("closed")
			this.setIce("closed")
		}
		connect() {
			this.setIce("connected")
			this.connectionState = "connected"
			this.connectionStateChange.execute("connected")
		}
		private setIce(state: string) {
			this.iceConnectionState = state
			this.iceConnectionStateChange.execute(state)
		}
	}

	class MediaStreamTrack {}
	class RTCRtpCodecParameters {}

	return { RTCPeerConnection, MediaStreamTrack, RTCRtpCodecParameters }
})

const { WebRTCManager } = await import("@/server/signalling/webRTC.ts")

function addSession(manager: InstanceType<typeof WebRTCManager>, id: string) {
	const updateConfig = vi.fn()
	const clients = (
		manager as unknown as { clients: Map<string, ClientSession> }
	).clients
	clients.set(id, {
		inputHandler: { updateConfig },
	} as unknown as ClientSession)
	return updateConfig
}

type FakePeer = {
	config: unknown
	connectionState: string
	onIceCandidate: { execute(candidate: unknown): void }
	connect(): void
	close(): void
}

const timeoutWarning = (sessionId: string) =>
	`WebRTC handshake timed out for session: ${sessionId}`

async function openSession(manager: InstanceType<typeof WebRTCManager>) {
	const offer = await manager.handleOffer("127.0.0.1", undefined, null)
	if (!offer.ok) throw new Error("offer was rejected")
	const peer = peers.at(-1)
	if (!peer) throw new Error("missing peer")
	return { sessionId: offer.sessionId, peer }
}

describe("WebRTCManager.updateConfig", () => {
	it("updates only the given session", () => {
		const manager = new WebRTCManager()
		const a = addSession(manager, "a")
		const b = addSession(manager, "b")

		manager.updateConfig({ sensitivity: 0.5 }, "b")

		expect(a).not.toHaveBeenCalled()
		expect(b).toHaveBeenCalledWith({ sensitivity: 0.5 })
	})

	it("does not fall back to every session for an empty sessionId", () => {
		const manager = new WebRTCManager()
		const a = addSession(manager, "a")

		manager.updateConfig({ sensitivity: 0.5 }, "")

		expect(a).not.toHaveBeenCalled()
	})

	it("updates every session when no sessionId is given", () => {
		const manager = new WebRTCManager()
		const a = addSession(manager, "a")
		const b = addSession(manager, "b")

		manager.updateConfig({ invertScroll: true })

		expect(a).toHaveBeenCalledWith({ invertScroll: true })
		expect(b).toHaveBeenCalledWith({ invertScroll: true })
	})
})

describe("WebRTCManager handshake", () => {
	let manager: InstanceType<typeof WebRTCManager>

	beforeEach(() => {
		vi.useFakeTimers()
		peers.length = 0
		applyLocal.mockReset()
		logger.info.mockClear()
		logger.warn.mockClear()
		logger.error.mockClear()
		manager = new WebRTCManager()
	})

	afterEach(async () => {
		await manager.shutdown()
		vi.useRealTimers()
	})

	it("bounds STUN gathering while preserving the STUN server and ICE ports", async () => {
		const { peer } = await openSession(manager)
		expect(peer.config).toMatchObject({
			iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
			iceStunGatherTimeout: 0.5,
			icePortRange: [4000, 4050],
		})
	})

	it("waits for the local description before returning the offer", async () => {
		let release!: () => void
		applyLocal.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				release = resolve
			}),
		)
		const settled = vi.fn()
		const offer = manager.handleOffer("127.0.0.1", undefined, null)
		void offer.then(settled)
		await vi.advanceTimersByTimeAsync(0)
		expect(applyLocal).toHaveBeenCalledOnce()
		expect(settled).not.toHaveBeenCalled()

		release()
		await expect(offer).resolves.toMatchObject({ ok: true })
	})

	it("closes the session and clears the watchdog if the local description fails", async () => {
		applyLocal.mockRejectedValueOnce(new Error("invalid SDP"))
		const result = await manager.handleOffer("127.0.0.1", undefined, null)
		expect(result).toEqual({
			ok: false,
			status: 500,
			error: "Failed to create WebRTC offer",
		})
		expect(peers[0].connectionState).toBe("closed")
		expect(manager.getSessions()).toHaveLength(0)
		expect(vi.getTimerCount()).toBe(0)
	})

	it("forwards a late server-reflexive candidate over SSE after gathering completes", async () => {
		const { sessionId, peer } = await openSession(manager)
		const socket = new Socket()
		const res = new ServerResponse(new IncomingMessage(socket))
		const write = vi.spyOn(res, "write")
		try {
			manager.handleSessionSse("127.0.0.1", undefined, null, sessionId, res)
			const candidate = {
				candidate: "candidate:1 1 udp 100 192.0.2.1 4000 typ srflx",
				sdpMid: "0",
			}
			peer.onIceCandidate.execute({ toJSON: () => candidate })
			expect(write).toHaveBeenCalledWith(
				`data: ${JSON.stringify({ type: "ice", candidate })}\n\n`,
			)
		} finally {
			write.mockRestore()
			res.emit("close")
			socket.destroy()
		}
	})

	it("removes an offer that is never answered and logs the timeout", async () => {
		const { sessionId } = await openSession(manager)
		expect(manager.getSessions()).toHaveLength(1)

		await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS)

		expect(manager.getSessions()).toHaveLength(0)
		expect(logger.warn).toHaveBeenCalledWith(timeoutWarning(sessionId))
	})

	it("keeps a session that connects before the timeout and clears the timer", async () => {
		const { peer } = await openSession(manager)

		peer.connect()
		expect(vi.getTimerCount()).toBe(0)

		await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS * 2)

		expect(manager.getSessions()).toHaveLength(1)
		expect(logger.warn).not.toHaveBeenCalled()
	})

	it.each([
		["the peer reports it closed", false],
		["the peer stays silent on close", true],
	])(
		"does not warn when the session was deleted first and %s",
		async (_name, silentClose) => {
			const { sessionId, peer } = await openSession(manager)
			if (silentClose) peer.close = () => {}

			const result = manager.handleDisconnect(
				"127.0.0.1",
				undefined,
				null,
				sessionId,
			)
			expect(result).toEqual({ ok: true })
			expect(manager.getSessions()).toHaveLength(0)

			await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS * 2)

			expect(logger.warn).not.toHaveBeenCalled()
		},
	)
})
