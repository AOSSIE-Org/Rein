import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClientSession } from "@/server/signalling/handlers/sessionStore.ts"

const HANDSHAKE_TIMEOUT_MS = 30_000

const { logger, peers, inputInit } = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	peers: [] as unknown[],
	// When set, the fake InputHandler fails to build its devices with this message.
	inputInit: { error: null as string | null },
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
		constructor(
			_config: unknown,
			_throttleMs: number,
			onError?: (errorType: string, message: string) => void,
		) {
			if (inputInit.error) onError?.("Input Driver Error", inputInit.error)
		}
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
		const offer = await manager.handleOffer("127.0.0.1", undefined, null)
		if (!offer.ok) throw new Error("offer was rejected")
		expect(offer.supportsMediaPause).toBe(true)
		const peer = peers.at(-1) as FakePeer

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

	it("initializes mediaPaused from handleOffer and only logs on state transitions", async () => {
		const offer = await manager.handleOffer("127.0.0.1", undefined, null, true)
		if (!offer.ok) throw new Error("offer was rejected")
		const clients = (
			manager as unknown as { clients: Map<string, ClientSession> }
		).clients
		const session = clients.get(offer.sessionId)
		expect(session?.mediaPaused).toBe(true)

		logger.info.mockClear()
		const dc = session?.dcOrdered as unknown as {
			onMessage: { execute(msg: string): void }
		}
		dc.onMessage.execute(JSON.stringify({ type: "media", paused: true }))
		expect(logger.info).not.toHaveBeenCalled()

		dc.onMessage.execute(JSON.stringify({ type: "media", paused: false }))
		expect(session?.mediaPaused).toBe(false)
		expect(logger.info).toHaveBeenCalledTimes(1)
	})
})

describe("WebRTCManager input errors for a new session", () => {
	const healthyHost = () => ({
		gstRunning: true,
		gstError: null,
		hostStatus: "running",
	})
	let manager: InstanceType<typeof WebRTCManager>

	function pendingErrorTypes(sessionId: string) {
		const clients = (
			manager as unknown as { clients: Map<string, ClientSession> }
		).clients
		return (clients.get(sessionId)?.pendingEvents ?? []).map((event) =>
			event.type === "error" ? event.errorType : event.type,
		)
	}

	beforeEach(() => {
		vi.useFakeTimers()
		peers.length = 0
		inputInit.error = null
		manager = new WebRTCManager(healthyHost)
	})

	afterEach(async () => {
		inputInit.error = null
		await manager.shutdown()
		vi.useRealTimers()
	})

	it("forwards the session's own input driver error to the new session", async () => {
		inputInit.error = "Input injector initialization failed: no driver"

		const { sessionId } = await openSession(manager)

		expect(pendingErrorTypes(sessionId)).toEqual(["Input Driver Error"])
	})

	it("sends no input error when the session's input devices build", async () => {
		const { sessionId } = await openSession(manager)

		expect(pendingErrorTypes(sessionId)).toEqual([])
	})
})
