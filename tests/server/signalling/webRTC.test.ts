import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClientSession } from "@/server/signalling/handlers/sessionStore.ts"

const HANDSHAKE_TIMEOUT_MS = 30_000

const { logger, peers, handleMessage } = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	peers: [] as unknown[],
	handleMessage: vi.fn(async () => {}),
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
		handleMessage = handleMessage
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
		private readonly channels = new Map<string, FakeEvent<[string]>>()

		constructor() {
			peers.push(this)
		}
		addTrack() {}
		createDataChannel(label: string) {
			const onMessage = new FakeEvent<[string]>()
			this.channels.set(label, onMessage)
			return { readyState: "connecting", onMessage }
		}
		receive(label: string, message: unknown) {
			this.channels.get(label)?.execute(JSON.stringify(message))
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

	class MediaStreamTrack {
		notifySourceChanged = vi.fn()
	}
	class RTCRtpCodecParameters {}

	return { RTCPeerConnection, MediaStreamTrack, RTCRtpCodecParameters }
})

const { WebRTCManager } = await import("@/server/signalling/webRTC.ts")

function getClients(manager: InstanceType<typeof WebRTCManager>) {
	return (manager as unknown as { clients: Map<string, ClientSession> }).clients
}

function addSession(manager: InstanceType<typeof WebRTCManager>, id: string) {
	const updateConfig = vi.fn()
	getClients(manager).set(id, {
		inputHandler: { updateConfig },
	} as unknown as ClientSession)
	return updateConfig
}

type FakePeer = {
	connect(): void
	close(): void
	receive(label: string, message: unknown): void
}

const timeoutWarning = (sessionId: string) =>
	`WebRTC handshake timed out for session: ${sessionId}`

async function openSession(
	manager: InstanceType<typeof WebRTCManager>,
	wantsMedia?: boolean,
) {
	const offer = await manager.handleOffer(
		"127.0.0.1",
		undefined,
		null,
		wantsMedia,
	)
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

describe("WebRTCManager media demand", () => {
	const onDemandChange = vi.fn()
	const diagnostics = {
		gstRunning: true,
		gstError: null as string | null,
		inputError: null as string | null,
		hostStatus: "running",
	}
	let manager: InstanceType<typeof WebRTCManager>

	beforeEach(() => {
		vi.useFakeTimers()
		peers.length = 0
		handleMessage.mockClear()
		diagnostics.gstError = null
		diagnostics.inputError = null
		manager = new WebRTCManager(() => diagnostics, onDemandChange)
		onDemandChange.mockClear()
	})

	afterEach(async () => {
		await manager.shutdown()
		vi.useRealTimers()
	})

	const setDemand = (peer: FakePeer, wantsMedia: unknown) =>
		peer.receive("input-ordered", { type: "media-demand", wantsMedia })

	const eventsOf = (sessionId: string) =>
		getClients(manager).get(sessionId)?.pendingEvents

	it("follows connecting, changing the answer and disconnecting", async () => {
		expect(manager.hasMediaDemand()).toBe(false)

		const { sessionId, peer } = await openSession(manager)
		expect(manager.hasMediaDemand()).toBe(true)
		expect(onDemandChange).toHaveBeenCalledTimes(1)

		setDemand(peer, false)
		expect(manager.hasMediaDemand()).toBe(false)
		setDemand(peer, true)
		expect(manager.hasMediaDemand()).toBe(true)
		expect(onDemandChange).toHaveBeenCalledTimes(3)

		manager.handleDisconnect("127.0.0.1", undefined, null, sessionId)
		expect(manager.hasMediaDemand()).toBe(false)
		expect(onDemandChange).toHaveBeenCalledTimes(4)
	})

	it("drops the demand of a handshake that times out", async () => {
		await openSession(manager)
		onDemandChange.mockClear()

		await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS)

		expect(manager.hasMediaDemand()).toBe(false)
		expect(onDemandChange).toHaveBeenCalledTimes(1)
	})

	it("keeps demand while one of two clients is watching", async () => {
		const first = await openSession(manager)
		const second = await openSession(manager, false)
		expect(manager.hasMediaDemand()).toBe(true)

		setDemand(second.peer, true)
		setDemand(first.peer, false)
		expect(manager.hasMediaDemand()).toBe(true)

		setDemand(second.peer, false)
		expect(manager.hasMediaDemand()).toBe(false)
	})

	it("ignores invalid answers and never treats them as input", async () => {
		const { peer } = await openSession(manager)
		onDemandChange.mockClear()

		for (const value of ["false", 0, null, undefined]) setDemand(peer, value)
		peer.receive("input-unordered", { type: "media-demand", wantsMedia: false })

		expect(manager.hasMediaDemand()).toBe(true)
		expect(onDemandChange).not.toHaveBeenCalled()
		expect(handleMessage).not.toHaveBeenCalled()
	})

	it("reports a source change on both tracks only when media is shown again", async () => {
		const { sessionId, peer } = await openSession(manager)
		const session = getClients(manager).get(sessionId)

		setDemand(peer, false)
		expect(session?.videoTrack.notifySourceChanged).not.toHaveBeenCalled()

		setDemand(peer, true)
		expect(session?.videoTrack.notifySourceChanged).toHaveBeenCalledTimes(1)
		expect(session?.audioTrack.notifySourceChanged).toHaveBeenCalledTimes(1)
	})

	it("broadcasts capture errors only to clients that want media", async () => {
		const watching = await openSession(manager)
		const hidden = await openSession(manager, false)

		manager.broadcastCaptureError("GStreamer Pipeline Error", "crashed")

		expect(eventsOf(watching.sessionId)).toEqual([
			{
				type: "error",
				errorType: "GStreamer Pipeline Error",
				message: "crashed",
			},
		])
		expect(eventsOf(hidden.sessionId)).toEqual([])
	})

	it("reports an earlier capture failure once a hidden client wants media", async () => {
		diagnostics.gstError = "no encoder"
		diagnostics.inputError = "no input device"
		const { sessionId, peer } = await openSession(manager, false)
		const inputError = {
			type: "error",
			errorType: "Input Driver Error",
			message: "no input device",
		}
		expect(eventsOf(sessionId)).toEqual([inputError])

		setDemand(peer, true)

		expect(eventsOf(sessionId)).toEqual([
			inputError,
			{
				type: "error",
				errorType: "GStreamer Capture Error",
				message: "no encoder",
			},
		])
	})
})
