import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_SESSIONS } from "@/server/constants.ts"
import type { ClientSession } from "@/server/signalling/handlers/sessionStore.ts"

const HANDSHAKE_TIMEOUT_MS = 30_000

const { logger, peers, inputDestroy } = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	peers: [] as unknown[],
	inputDestroy: vi.fn(),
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
		destroy() {
			inputDestroy()
		}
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

const { RTCPeerConnection: MockRTCPeerConnection } = await import("werift")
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
	iceConnectionState: string
	connectionState: string
	iceConnectionStateChange: { execute: (state: string) => void }
	connect(): void
	close(): void | Promise<void>
}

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

describe("WebRTCManager concurrent session cap", () => {
	let manager: InstanceType<typeof WebRTCManager>

	beforeEach(() => {
		vi.useFakeTimers()
		peers.length = 0
		logger.info.mockClear()
		logger.warn.mockClear()
		logger.error.mockClear()
		inputDestroy.mockClear()
		manager = new WebRTCManager()
	})

	afterEach(async () => {
		await manager.shutdown()
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it("allows up to MAX_SESSIONS concurrent connected sessions", async () => {
		for (let i = 0; i < MAX_SESSIONS; i++) {
			const { peer } = await openSession(manager)
			peer.connect()
		}

		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
		expect(peers).toHaveLength(MAX_SESSIONS)
	})

	it("rejects new offers with 429 when MAX_SESSIONS connected sessions are active", async () => {
		const closeSpies: ReturnType<typeof vi.spyOn>[] = []
		for (let i = 0; i < MAX_SESSIONS; i++) {
			const { peer } = await openSession(manager)
			peer.connect()
			closeSpies.push(vi.spyOn(peer, "close"))
		}

		const rejected = await manager.handleOffer("127.0.0.1", undefined, null)

		expect(rejected).toEqual({
			ok: false,
			status: 429,
			error: "Too many active sessions",
		})
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
		expect(peers).toHaveLength(MAX_SESSIONS)
		expect(inputDestroy).not.toHaveBeenCalled()
		for (const spy of closeSpies) {
			expect(spy).not.toHaveBeenCalled()
		}
		expect(logger.warn).toHaveBeenCalledWith(
			`WebRTC session cap (${MAX_SESSIONS}) reached with active connections — rejecting offer`,
		)
	})

	it("evicts the oldest stale unconnected session when at capacity and cleans it up", async () => {
		const opened: Awaited<ReturnType<typeof openSession>>[] = []
		for (let i = 0; i < MAX_SESSIONS; i++) {
			vi.advanceTimersByTime(10)
			opened.push(await openSession(manager))
		}
		const oldest = opened[0]
		const oldestClose = vi.spyOn(oldest.peer, "close")

		const replacement = await openSession(manager)
		const sessionIds = manager.getSessions().map((s) => s.id)

		expect(sessionIds).toHaveLength(MAX_SESSIONS)
		expect(sessionIds).not.toContain(oldest.sessionId)
		expect(sessionIds).toContain(replacement.sessionId)
		expect(oldestClose).toHaveBeenCalledTimes(1)
		expect(inputDestroy).toHaveBeenCalledTimes(1)
		expect(logger.warn).toHaveBeenCalledWith(
			`WebRTC session cap (${MAX_SESSIONS}) reached — evicting stale session: ${oldest.sessionId}`,
		)

		// Evicted session's handshake watchdog must not warn later.
		await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS)
		expect(logger.warn).not.toHaveBeenCalledWith(
			timeoutWarning(oldest.sessionId),
		)
	})

	it("evicts the earliest stale session in insertion order when timestamps match", async () => {
		const opened: Awaited<ReturnType<typeof openSession>>[] = []
		for (let i = 0; i < MAX_SESSIONS; i++) {
			opened.push(await openSession(manager))
		}

		const replacement = await openSession(manager)
		const sessionIds = manager.getSessions().map((s) => s.id)

		expect(sessionIds).toHaveLength(MAX_SESSIONS)
		expect(sessionIds).not.toContain(opened[0].sessionId)
		for (const later of opened.slice(1)) {
			expect(sessionIds).toContain(later.sessionId)
		}
		expect(sessionIds).toContain(replacement.sessionId)
	})

	it("preserves connected and connecting sessions while evicting older stale offers", async () => {
		const stale = await openSession(manager)
		const staleClose = vi.spyOn(stale.peer, "close")

		const protectedPeers: ReturnType<typeof vi.spyOn>[] = []
		for (let i = 1; i < MAX_SESSIONS - 1; i++) {
			const { peer } = await openSession(manager)
			peer.connect()
			protectedPeers.push(vi.spyOn(peer, "close"))
		}
		const connecting = await openSession(manager)
		connecting.peer.connectionState = "connecting"
		protectedPeers.push(vi.spyOn(connecting.peer, "close"))

		const replacement = await openSession(manager)
		const sessionIds = manager.getSessions().map((s) => s.id)

		expect(sessionIds).toHaveLength(MAX_SESSIONS)
		expect(sessionIds).not.toContain(stale.sessionId)
		expect(sessionIds).toContain(connecting.sessionId)
		expect(sessionIds).toContain(replacement.sessionId)
		expect(staleClose).toHaveBeenCalledTimes(1)
		for (const spy of protectedPeers) {
			expect(spy).not.toHaveBeenCalled()
		}

		// With only connected and connecting sessions remaining, new offers are rejected.
		replacement.peer.connect()
		const rejected = await manager.handleOffer("127.0.0.1", undefined, null)
		expect(rejected).toEqual({
			ok: false,
			status: 429,
			error: "Too many active sessions",
		})
	})

	it("does not evict a disconnected session during pending ICE recovery and preserves the 10s grace period", async () => {
		const opened: Awaited<ReturnType<typeof openSession>>[] = []
		for (let i = 0; i < MAX_SESSIONS; i++) {
			const entry = await openSession(manager)
			entry.peer.connect()
			opened.push(entry)
		}

		const recovering = opened[0]
		const recoveringClose = vi.spyOn(recovering.peer, "close")
		recovering.peer.connectionState = "disconnected"
		recovering.peer.iceConnectionState = "disconnected"
		recovering.peer.iceConnectionStateChange.execute("disconnected")

		// During the 10s grace period, capacity offers must be rejected rather than evicting.
		expect(await manager.handleOffer("127.0.0.1", undefined, null)).toEqual({
			ok: false,
			status: 429,
			error: "Too many active sessions",
		})
		expect(recoveringClose).not.toHaveBeenCalled()
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)

		// Once the 10s grace period elapses without recovery, cleanup still frees the slot.
		await vi.advanceTimersByTimeAsync(10_000)
		expect(recoveringClose).toHaveBeenCalledTimes(1)
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS - 1)
		expect(logger.warn).toHaveBeenCalledWith(
			`ICE stayed disconnected for 10 s — cleaning up session: ${recovering.sessionId}`,
		)

		const replacement = await openSession(manager)
		expect(replacement.sessionId).toBeTruthy()
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
	})

	it.each(["connected", "completed"] as const)(
		"does not evict an established session whose connectionState remains disconnected after ICE recovers to %s",
		async (recoveredIceState) => {
			const opened: Awaited<ReturnType<typeof openSession>>[] = []
			for (let i = 0; i < MAX_SESSIONS; i++) {
				const entry = await openSession(manager)
				entry.peer.connect()
				opened.push(entry)
			}

			const recovered = opened[0]
			const recoveredClose = vi.spyOn(recovered.peer, "close")
			recovered.peer.connectionState = "disconnected"
			recovered.peer.iceConnectionState = "disconnected"
			recovered.peer.iceConnectionStateChange.execute("disconnected")

			// ICE recovers while werift leaves connectionState at "disconnected".
			recovered.peer.iceConnectionState = recoveredIceState
			recovered.peer.iceConnectionStateChange.execute(recoveredIceState)

			expect(await manager.handleOffer("127.0.0.1", undefined, null)).toEqual({
				ok: false,
				status: 429,
				error: "Too many active sessions",
			})
			expect(recoveredClose).not.toHaveBeenCalled()

			// Grace timer was canceled on recovery, so advancing past 10s keeps the session.
			await vi.advanceTimersByTimeAsync(15_000)
			expect(recoveredClose).not.toHaveBeenCalled()
			expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
		},
	)

	it.each([
		["normal eviction", false],
		["concurrent DELETE before pc.close() finishes", true],
	] as const)(
		"awaits async pc.close() before reusing an evicted session's slot (%s)",
		async (_scenario, deleteDuringEviction) => {
			const opened: Awaited<ReturnType<typeof openSession>>[] = []
			for (let i = 0; i < MAX_SESSIONS; i++) {
				const entry = await openSession(manager)
				if (i > 0) entry.peer.connect()
				opened.push(entry)
			}

			const stale = opened[0]
			let resolveClose!: () => void
			const closeSpy = vi.spyOn(stale.peer, "close").mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveClose = () => {
							stale.peer.connectionState = "closed"
							resolve()
						}
					}),
			)

			const replacementPromise = manager.handleOffer(
				"127.0.0.1",
				undefined,
				null,
			)
			await Promise.resolve()

			// Replacement RTCPeerConnection is not created while stale ICE sockets are closing.
			expect(closeSpy).toHaveBeenCalledTimes(1)
			expect(peers).toHaveLength(MAX_SESSIONS)

			if (deleteDuringEviction) {
				// Concurrent DELETE removes the session from the registry without
				// calling pc.close() a second time or releasing its slot early.
				expect(
					manager.handleDisconnect(
						"127.0.0.1",
						undefined,
						null,
						stale.sessionId,
					),
				).toEqual({ ok: true })
				expect(inputDestroy).toHaveBeenCalledTimes(1)
				expect(manager.getSessions()).toHaveLength(MAX_SESSIONS - 1)
			}

			// A concurrent offer must not reclaim the in-progress eviction slot or double-evict.
			const concurrent = await manager.handleOffer("127.0.0.1", undefined, null)
			expect(concurrent).toEqual({
				ok: false,
				status: 429,
				error: "Too many active sessions",
			})
			expect(closeSpy).toHaveBeenCalledTimes(1)
			expect(peers).toHaveLength(MAX_SESSIONS)

			resolveClose()
			const replacement = await replacementPromise
			expect(replacement.ok).toBe(true)
			expect(peers).toHaveLength(MAX_SESSIONS + 1)
			expect(inputDestroy).toHaveBeenCalledTimes(1)
			expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
			expect(manager.getSessions().map((s) => s.id)).not.toContain(
				stale.sessionId,
			)
		},
	)

	it.each([
		["handleDisconnect", "resolve"],
		["handleDisconnect", "reject"],
		["iceFailed", "resolve"],
	] as const)(
		"retains slot during async pc.close() on %s until close %ss",
		async (removalTrigger, outcome) => {
			const opened: Awaited<ReturnType<typeof openSession>>[] = []
			for (let i = 0; i < MAX_SESSIONS; i++) {
				const entry = await openSession(manager)
				entry.peer.connect()
				opened.push(entry)
			}

			const target = opened[0]
			let settleClose!: () => void
			vi.spyOn(target.peer, "close").mockImplementationOnce(
				() =>
					new Promise<void>((resolve, reject) => {
						settleClose = () => {
							target.peer.connectionState = "closed"
							if (outcome === "resolve") {
								resolve()
							} else {
								reject(new Error("close failed"))
							}
						}
					}),
			)

			if (removalTrigger === "handleDisconnect") {
				expect(
					manager.handleDisconnect(
						"127.0.0.1",
						undefined,
						null,
						target.sessionId,
					),
				).toEqual({ ok: true })
			} else {
				target.peer.iceConnectionStateChange.execute("failed")
			}

			expect(manager.getSessions()).toHaveLength(MAX_SESSIONS - 1)
			expect(inputDestroy).toHaveBeenCalledTimes(1)

			// Slot stays reserved while peer close is still in progress.
			expect(await manager.handleOffer("127.0.0.1", undefined, null)).toEqual({
				ok: false,
				status: 429,
				error: "Too many active sessions",
			})
			expect(peers).toHaveLength(MAX_SESSIONS)

			settleClose()
			await Promise.resolve()

			const replacement = await openSession(manager)
			expect(replacement.sessionId).toBeTruthy()
			expect(peers).toHaveLength(MAX_SESSIONS + 1)
			expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
		},
	)

	it("accepts new offers again after a connected session disconnects or fails", async () => {
		const opened: Awaited<ReturnType<typeof openSession>>[] = []
		for (let i = 0; i < MAX_SESSIONS; i++) {
			const entry = await openSession(manager)
			entry.peer.connect()
			opened.push(entry)
		}

		expect(await manager.handleOffer("127.0.0.1", undefined, null)).toEqual({
			ok: false,
			status: 429,
			error: "Too many active sessions",
		})

		expect(
			manager.handleDisconnect(
				"127.0.0.1",
				undefined,
				null,
				opened[0].sessionId,
			),
		).toEqual({ ok: true })
		const afterDisconnect = await openSession(manager)
		afterDisconnect.peer.connect()
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)

		opened[1].peer.iceConnectionStateChange.execute("failed")
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS - 1)

		const afterFailure = await openSession(manager)
		expect(afterFailure.sessionId).toBeTruthy()
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
	})

	it("caps concurrent burst offers at MAX_SESSIONS without evicting in-flight offers", async () => {
		const results = await Promise.all(
			Array.from({ length: MAX_SESSIONS + 5 }, () =>
				manager.handleOffer("127.0.0.1", undefined, null),
			),
		)

		const accepted = results.filter((r) => r.ok)
		const rejected = results.filter((r) => !r.ok)

		expect(accepted).toHaveLength(MAX_SESSIONS)
		expect(rejected).toHaveLength(5)
		for (const item of rejected) {
			expect(item).toEqual({
				ok: false,
				status: 429,
				error: "Too many active sessions",
			})
		}
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
		expect(peers).toHaveLength(MAX_SESSIONS)
	})

	it("returns 401 for unauthorized offers without probing capacity or evicting sessions", async () => {
		const stale = await openSession(manager)
		for (let i = 1; i < MAX_SESSIONS; i++) {
			const { peer } = await openSession(manager)
			peer.connect()
		}

		const result = await manager.handleOffer("192.0.2.10", undefined, null)

		expect(result).toEqual({
			ok: false,
			status: 401,
			error: "Unauthorized",
		})
		expect(manager.getSessions().map((s) => s.id)).toContain(stale.sessionId)
		expect(inputDestroy).not.toHaveBeenCalled()
	})

	it("frees the session slot cleanly when createOffer rejects at capacity", async () => {
		for (let i = 0; i < MAX_SESSIONS - 1; i++) {
			const { peer } = await openSession(manager)
			peer.connect()
		}

		vi.spyOn(
			MockRTCPeerConnection.prototype,
			"createOffer",
		).mockRejectedValueOnce(new Error("sdp failure"))

		const failed = await manager.handleOffer("127.0.0.1", undefined, null)

		expect(failed).toEqual({
			ok: false,
			status: 500,
			error: "Failed to create WebRTC offer",
		})
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS - 1)
		expect(inputDestroy).toHaveBeenCalledTimes(1)

		const recovered = await openSession(manager)
		expect(recovered.sessionId).toBeTruthy()
		expect(manager.getSessions()).toHaveLength(MAX_SESSIONS)
	})

	it("returns 500, clears handshake timer, and recovers if session is removed while createOffer is pending", async () => {
		const origCreateOffer = MockRTCPeerConnection.prototype.createOffer
		let resolveOffer!: () => void
		vi.spyOn(
			MockRTCPeerConnection.prototype,
			"createOffer",
		).mockImplementationOnce(function (
			this: InstanceType<typeof MockRTCPeerConnection>,
		) {
			return new Promise((resolve) => {
				resolveOffer = () => resolve(origCreateOffer.call(this))
			})
		})
		const sldSpy = vi.spyOn(
			MockRTCPeerConnection.prototype,
			"setLocalDescription",
		)

		const pendingOffer = manager.handleOffer("127.0.0.1", undefined, null)
		const pendingId = manager.getSessions().at(-1)?.id
		expect(pendingId).toBeTruthy()

		expect(
			manager.handleDisconnect("127.0.0.1", undefined, null, pendingId ?? ""),
		).toEqual({ ok: true })
		resolveOffer()

		expect(await pendingOffer).toEqual({
			ok: false,
			status: 500,
			error: "Failed to create WebRTC offer",
		})
		expect(sldSpy).not.toHaveBeenCalled()
		expect(vi.getTimerCount()).toBe(0)

		await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS * 2)
		expect(logger.warn).not.toHaveBeenCalled()

		const replacement = await openSession(manager)
		expect(replacement.sessionId).toBeTruthy()
		expect(manager.getSessions()).toHaveLength(1)
	})

	it("returns 500, clears handshake timer, and recovers if session is removed while setLocalDescription is pending", async () => {
		const origSetLocal = MockRTCPeerConnection.prototype.setLocalDescription
		let resolveSld!: () => void
		let markSldEntered!: () => void
		const sldEntered = new Promise<void>((resolve) => {
			markSldEntered = resolve
		})
		vi.spyOn(
			MockRTCPeerConnection.prototype,
			"setLocalDescription",
		).mockImplementationOnce(function (
			this: InstanceType<typeof MockRTCPeerConnection>,
			desc,
		) {
			markSldEntered()
			return new Promise((resolve) => {
				resolveSld = () => resolve(origSetLocal.call(this, desc))
			})
		})

		const pendingOffer = manager.handleOffer("127.0.0.1", undefined, null)
		await sldEntered
		const pendingId = manager.getSessions().at(-1)?.id
		expect(pendingId).toBeTruthy()

		expect(
			manager.handleDisconnect("127.0.0.1", undefined, null, pendingId ?? ""),
		).toEqual({ ok: true })
		resolveSld()

		expect(await pendingOffer).toEqual({
			ok: false,
			status: 500,
			error: "Failed to create WebRTC offer",
		})
		expect(vi.getTimerCount()).toBe(0)

		await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS * 2)
		expect(logger.warn).not.toHaveBeenCalled()

		const replacement = await openSession(manager)
		expect(replacement.sessionId).toBeTruthy()
		expect(manager.getSessions()).toHaveLength(1)
	})

	it.each(["createOffer", "setLocalDescription"] as const)(
		"settles offer and releases pending tracking even when %s never settles after close",
		async (method) => {
			let markEntered!: () => void
			const entered = new Promise<void>((resolve) => {
				markEntered = resolve
			})
			vi.spyOn(MockRTCPeerConnection.prototype, method).mockImplementationOnce(
				() => {
					markEntered()
					return new Promise<never>(() => {})
				},
			)

			const pendingOffer = manager.handleOffer("127.0.0.1", undefined, null)
			await entered
			const pendingId = manager.getSessions().at(-1)?.id
			expect(pendingId).toBeTruthy()

			expect(
				manager.handleDisconnect("127.0.0.1", undefined, null, pendingId ?? ""),
			).toEqual({ ok: true })

			expect(await pendingOffer).toEqual({
				ok: false,
				status: 500,
				error: "Failed to create WebRTC offer",
			})
			expect(vi.getTimerCount()).toBe(0)

			const pendingOffers = (
				manager as unknown as { pendingOffers: Map<string, () => void> }
			).pendingOffers
			expect(pendingOffers.size).toBe(0)

			const replacement = await openSession(manager)
			expect(replacement.sessionId).toBeTruthy()
			expect(manager.getSessions()).toHaveLength(1)
		},
	)

	it("prevents a pending offer waiting on eviction from creating a session after shutdown", async () => {
		const opened: Awaited<ReturnType<typeof openSession>>[] = []
		for (let i = 0; i < MAX_SESSIONS; i++) {
			const entry = await openSession(manager)
			if (i > 0) entry.peer.connect()
			opened.push(entry)
		}

		const stale = opened[0]
		let resolveClose!: () => void
		vi.spyOn(stale.peer, "close").mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveClose = () => {
						stale.peer.connectionState = "closed"
						resolve()
					}
				}),
		)

		const pendingOffer = manager.handleOffer("127.0.0.1", undefined, null)
		await Promise.resolve()
		expect(peers).toHaveLength(MAX_SESSIONS)

		await manager.shutdown()
		expect(manager.getSessions()).toHaveLength(0)

		// Offer must settle on shutdown without waiting for pc.close(), while
		// closingSessions preserves the reservation until the original close completes.
		expect(await pendingOffer).toEqual({
			ok: false,
			status: 500,
			error: "Failed to create WebRTC offer",
		})
		const closingSessions = (
			manager as unknown as { closingSessions: Map<string, Promise<void>> }
		).closingSessions
		expect(closingSessions.has(stale.sessionId)).toBe(true)
		expect(peers).toHaveLength(MAX_SESSIONS)
		expect(manager.getSessions()).toHaveLength(0)
		expect(vi.getTimerCount()).toBe(0)

		resolveClose()
		await Promise.resolve()
		expect(closingSessions.size).toBe(0)
	})

	it("rejects new offers once shutdown starts before teardown finishes", async () => {
		const udp = (
			manager as unknown as { udp: { shutdown: () => Promise<void> } }
		).udp
		let resolveUdpShutdown!: () => void
		vi.spyOn(udp, "shutdown").mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveUdpShutdown = resolve
				}),
		)

		const shutdownPromise = manager.shutdown()
		const rejected = await manager.handleOffer("127.0.0.1", undefined, null)

		expect(rejected).toEqual({
			ok: false,
			status: 500,
			error: "Failed to create WebRTC offer",
		})
		expect(peers).toHaveLength(0)
		expect(manager.getSessions()).toHaveLength(0)

		resolveUdpShutdown()
		await shutdownPromise
	})
})
