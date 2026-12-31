import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClientSession } from "@/server/signalling/handlers/sessionStore.ts"

const HANDSHAKE_TIMEOUT_MS = 30_000

const { logger, peers } = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	peers: [] as unknown[],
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
		async setLocalDescription() {
			this.setIce("checking")
			this.setIce("completed")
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

type FakePeer = { connect(): void; close(): void }

const timeoutWarning = (sessionId: string) =>
	`WebRTC handshake timed out for session: ${sessionId}`

async function openSession(manager: InstanceType<typeof WebRTCManager>) {
	const offer = await manager.handleOffer("127.0.0.1", undefined, null)
	if (!offer.ok) throw new Error("offer was rejected")
	return { sessionId: offer.sessionId, peer: peers.at(-1) as FakePeer }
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
})

describe("WebRTCManager watching count lifecycle", () => {
	let manager: InstanceType<typeof WebRTCManager>

	beforeEach(() => {
		peers.length = 0
	})

	afterEach(async () => {
		if (manager) await manager.shutdown()
	})

	it("tracks watching clients across connect, pause/resume, and disconnect", async () => {
		const counts: number[] = []
		manager = new WebRTCManager(undefined, (count) => counts.push(count))

		// Client 1 connects with watching = false (no capture needed yet)
		const s1 = await manager.handleOffer("127.0.0.1", undefined, null, false)
		expect(s1.ok).toBe(true)
		expect(manager.getWatchingCount()).toBe(0)
		expect(counts).toEqual([])

		// Client 2 connects with watching = true -> count becomes 1
		const s2 = await manager.handleOffer("127.0.0.1", undefined, null, true)
		expect(s2.ok).toBe(true)
		expect(manager.getWatchingCount()).toBe(1)
		expect(counts).toEqual([1])

		// Client 1 unpauses -> count becomes 2
		if (s1.ok) {
			expect(
				manager.setSessionWatching(
					"127.0.0.1",
					undefined,
					null,
					s1.sessionId,
					true,
				),
			).toEqual({ ok: true })
		}
		expect(counts).toEqual([1, 2])

		// Client 2 pauses while Client 1 is still watching -> count becomes 1
		if (s2.ok) {
			expect(
				manager.setSessionWatching(
					"127.0.0.1",
					undefined,
					null,
					s2.sessionId,
					false,
				),
			).toEqual({ ok: true })
		}
		expect(counts).toEqual([1, 2, 1])

		// Client 1 disconnects -> count becomes 0 (capture can stop)
		if (s1.ok) {
			expect(
				manager.handleDisconnect("127.0.0.1", undefined, null, s1.sessionId),
			).toEqual({ ok: true })
		}
		expect(manager.getWatchingCount()).toBe(0)
		expect(counts).toEqual([1, 2, 1, 0])
	})
	it("keeps the latest watching state when requests arrive out of order", async () => {
		const counts: number[] = []
		manager = new WebRTCManager(undefined, (count) => counts.push(count))
		const { sessionId } = await openSession(manager)
		const update = (watching: boolean, revision: number) =>
			manager.setSessionWatching(
				"127.0.0.1",
				undefined,
				null,
				sessionId,
				watching,
				revision,
			)
		expect(update(false, 2)).toEqual({ ok: true })
		expect(update(true, 1)).toEqual({ ok: true })
		expect(update(false, 2)).toEqual({ ok: true })
		expect(manager.getWatchingCount()).toBe(0)
		expect(counts).toEqual([1, 0])
		expect(update(true, 3)).toEqual({ ok: true })
		expect(counts).toEqual([1, 0, 1])
	})

	it("does not send capture-only errors to input-only sessions", async () => {
		manager = new WebRTCManager(() => ({
			gstRunning: false,
			gstError: "capture failed",
			inputError: "input failed",
			hostStatus: "error",
		}))
		const paused = await manager.handleOffer(
			"127.0.0.1",
			undefined,
			null,
			false,
		)
		const watching = await manager.handleOffer("127.0.0.1", undefined, null)
		if (!paused.ok || !watching.ok) throw new Error("offer rejected")
		const clients = (
			manager as unknown as { clients: Map<string, ClientSession> }
		).clients
		const pausedEvents = clients.get(paused.sessionId)?.pendingEvents
		const watchingEvents = clients.get(watching.sessionId)?.pendingEvents
		manager.broadcastError("GStreamer Pipeline Error", "restart failed", true)
		manager.broadcastError("Input Driver Error", "fatal input failure")
		expect(pausedEvents).toEqual([
			{
				type: "error",
				errorType: "Input Driver Error",
				message: "input failed",
			},
			{
				type: "error",
				errorType: "Input Driver Error",
				message: "fatal input failure",
			},
		])
		expect(watchingEvents).toContainEqual({
			type: "error",
			errorType: "GStreamer Capture Error",
			message: "capture failed",
		})
		expect(watchingEvents).toContainEqual({
			type: "error",
			errorType: "GStreamer Pipeline Error",
			message: "restart failed",
		})
	})
})
