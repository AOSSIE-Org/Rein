import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClientSession } from "@/server/signalling/handlers/sessionStore.ts"

const HANDSHAKE_TIMEOUT_MS = 30_000

const { logger, peers, localDescription } = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	peers: [] as unknown[],
	// Lets one test hold setLocalDescription pending and settle it by hand.
	localDescription: {
		controlled: false,
		resolve: null as (() => void) | null,
		reject: null as ((reason?: unknown) => void) | null,
	},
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

		constructor() {
			peers.push(this)
		}
		addTrack() {}
		createDataChannel() {
			return { readyState: "connecting", onMessage: new FakeEvent() }
		}
		async createOffer() {
			return { type: "offer", sdp: "v=0" }
		}
		setLocalDescription() {
			if (!localDescription.controlled) {
				this.setIce("checking")
				this.setIce("completed")
				return Promise.resolve()
			}
			return new Promise<void>((resolve, reject) => {
				localDescription.resolve = resolve
				localDescription.reject = reject
			})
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
	connect(): void
	close(): void
	onIceCandidate: { execute(candidate: unknown): void }
}

const timeoutWarning = (sessionId: string) =>
	`WebRTC handshake timed out for session: ${sessionId}`

async function openSession(manager: InstanceType<typeof WebRTCManager>) {
	const response = await manager.handleOffer("127.0.0.1", undefined, null)
	if (!response.ok) throw new Error("offer was rejected")
	return {
		sessionId: response.sessionId,
		offer: response.offer,
		peer: peers.at(-1) as FakePeer,
	}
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

describe("WebRTCManager handshake watchdog", () => {
	let manager: InstanceType<typeof WebRTCManager>

	beforeEach(() => {
		vi.useFakeTimers()
		peers.length = 0
		localDescription.controlled = false
		localDescription.resolve = null
		localDescription.reject = null
		logger.info.mockClear()
		logger.warn.mockClear()
		logger.error.mockClear()
		manager = new WebRTCManager()
	})

	afterEach(async () => {
		await manager.shutdown()
		vi.useRealTimers()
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

	it("returns the offer while the local description is pending, keeps candidates buffered for SSE, and cleans up when setting it later fails", async () => {
		localDescription.controlled = true

		// handleOffer must resolve although setLocalDescription has not settled:
		// ICE gathering is streamed over SSE and must not block the offer response.
		const { sessionId, offer, peer } = await openSession(manager)
		expect(offer).toEqual({ type: "offer", sdp: "v=0" })
		expect(localDescription.resolve).not.toBeNull()

		// A candidate gathered while the local description is pending still
		// reaches the session's SSE buffer instead of being dropped.
		peer.onIceCandidate.execute({
			toJSON: () => ({
				candidate: "candidate:1 1 UDP 1 127.0.0.1 5000 typ host",
				sdpMid: "0",
				sdpMLineIndex: 0,
			}),
		})
		const clients = (
			manager as unknown as { clients: Map<string, ClientSession> }
		).clients
		expect(clients.get(sessionId)?.pendingEvents).toEqual([
			{
				type: "ice",
				candidate: {
					candidate: "candidate:1 1 UDP 1 127.0.0.1 5000 typ host",
					sdpMid: "0",
					sdpMLineIndex: 0,
				},
			},
		])

		// A later rejection removes the session and clears the handshake timer.
		localDescription.reject?.(new Error("gathering failed"))
		await vi.advanceTimersByTimeAsync(0)

		expect(clients.has(sessionId)).toBe(false)
		expect(vi.getTimerCount()).toBe(0)
		expect(logger.error).toHaveBeenCalledWith(
			expect.stringContaining("Failed to set local description"),
		)
	})
})
