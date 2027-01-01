import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	type RtpClientSession,
	UdpSocketManager,
	isClientReadyForMedia,
} from "../../../../src/server/signalling/handlers/udpSocket.ts"

const sockets = vi.hoisted(() => [] as FakeUdpSocket[])

class FakeUdpSocket extends EventEmitter {
	bind(_port: number, _host: string, callback?: () => void): this {
		callback?.()
		return this
	}
	unref = vi.fn((): this => this)
	setRecvBufferSize = vi.fn()
	close = vi.fn((callback?: () => void): this => {
		callback?.()
		return this
	})
}

vi.mock("node:dgram", () => {
	const createSocket = vi.fn(() => {
		const socket = new FakeUdpSocket()
		sockets.push(socket)
		return socket
	})
	return {
		default: { createSocket },
		createSocket,
	}
})

vi.mock("../../../../src/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))

function makeSession(
	connectionState: RtpClientSession["pc"]["connectionState"],
	iceConnectionState: RtpClientSession["pc"]["iceConnectionState"],
): RtpClientSession {
	return {
		pc: {
			connectionState,
			iceConnectionState,
		},
		videoTrack: {
			writeRtp: vi.fn(),
			notifySourceChanged: vi.fn(),
		},
		audioTrack: {
			writeRtp: vi.fn(),
			notifySourceChanged: vi.fn(),
		},
		bytesSent: 0,
	}
}

function makePacket(ssrc: number, sequenceNumber = 1, timestamp = 0): Buffer {
	const packet = Buffer.alloc(16)
	packet[0] = 0x80
	packet.writeUInt16BE(sequenceNumber, 2)
	packet.writeUInt32BE(timestamp, 4)
	packet.writeUInt32BE(ssrc, 8)
	return packet
}

describe("isClientReadyForMedia helper", () => {
	it("accepts fully connected clients", () => {
		expect(isClientReadyForMedia(makeSession("connected", "connected"))).toBe(
			true,
		)
		expect(isClientReadyForMedia(makeSession("connected", "completed"))).toBe(
			true,
		)
	})

	it("rejects clients still in initial handshake", () => {
		expect(isClientReadyForMedia(makeSession("new", "new"))).toBe(false)
		expect(isClientReadyForMedia(makeSession("connecting", "connected"))).toBe(
			false,
		)
	})

	it("rejects failed or closed sessions", () => {
		expect(isClientReadyForMedia(makeSession("failed", "failed"))).toBe(false)
		expect(isClientReadyForMedia(makeSession("closed", "closed"))).toBe(false)
	})

	it("handles Werift ICE recovery semantics", () => {
		// When Werift re-establishes ICE after a drop, iceConnectionState recovers to connected
		// while connectionState remains disconnected.
		expect(
			isClientReadyForMedia(makeSession("disconnected", "connected")),
		).toBe(true)
		expect(
			isClientReadyForMedia(makeSession("disconnected", "completed")),
		).toBe(true)
		expect(
			isClientReadyForMedia(makeSession("disconnected", "disconnected")),
		).toBe(false)
	})
})

describe("UdpSocketManager RTP forwarding", () => {
	let manager: UdpSocketManager | null = null

	beforeEach(() => {
		sockets.length = 0
	})

	afterEach(async () => {
		if (manager) {
			await manager.shutdown()
			manager = null
		}
		vi.clearAllMocks()
	})

	it("accepts packets while the clients map is empty", async () => {
		const emptyClients = new Map<string, RtpClientSession>()
		manager = new UdpSocketManager(emptyClients)
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		const [videoSocket] = sockets
		const packet = makePacket(1)

		expect(() => videoSocket.emit("message", packet)).not.toThrow()
	})

	it("forwards video and audio RTP only to ready peers and updates bytesSent", async () => {
		const connected = makeSession("connected", "connected")
		const completedIce = makeSession("connected", "completed")
		const preDtlsConnecting = makeSession("connecting", "connected")
		const fresh = makeSession("new", "new")
		const disconnected = makeSession("disconnected", "disconnected")
		const failed = makeSession("failed", "failed")

		const clients = new Map<string, RtpClientSession>([
			["connected-1", connected],
			["completed-1", completedIce],
			["connecting-1", preDtlsConnecting],
			["new-1", fresh],
			["disconnected-1", disconnected],
			["failed-1", failed],
		])

		manager = new UdpSocketManager(clients)
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		const [videoSocket, audioSocket] = sockets
		const videoPacket = makePacket(1)
		const audioPacket = makePacket(2)

		videoSocket.emit("message", videoPacket)
		audioSocket.emit("message", audioPacket)

		for (const active of [connected, completedIce]) {
			expect(active.videoTrack.writeRtp).toHaveBeenCalledTimes(1)
			expect(active.videoTrack.writeRtp).toHaveBeenCalledWith(videoPacket)
			expect(active.audioTrack.writeRtp).toHaveBeenCalledTimes(1)
			expect(active.audioTrack.writeRtp).toHaveBeenCalledWith(audioPacket)
			expect(active.bytesSent).toBe(videoPacket.length + audioPacket.length)
		}

		for (const inactive of [preDtlsConnecting, fresh, disconnected, failed]) {
			expect(inactive.videoTrack.writeRtp).not.toHaveBeenCalled()
			expect(inactive.audioTrack.writeRtp).not.toHaveBeenCalled()
			expect(inactive.bytesSent).toBe(0)
		}
	})

	it("handles individual track write errors gracefully without crashing", async () => {
		const throwingClient = makeSession("connected", "connected")
		const healthyClient = makeSession("connected", "connected")

		throwingClient.videoTrack.writeRtp = vi.fn(() => {
			throw new Error("Track write failed")
		})

		const clients = new Map<string, RtpClientSession>([
			["throwing-1", throwingClient],
			["healthy-1", healthyClient],
		])

		manager = new UdpSocketManager(clients)
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		const [videoSocket] = sockets
		const packet = makePacket(1)

		expect(() => videoSocket.emit("message", packet)).not.toThrow()
		expect(healthyClient.videoTrack.writeRtp).toHaveBeenCalledWith(packet)
		expect(healthyClient.bytesSent).toBe(packet.length)
		expect(throwingClient.bytesSent).toBe(0)
	})

	it("reports a new source once per SSRC, before its first packet", async () => {
		const client = makeSession("connected", "connected")
		const { notifySourceChanged, writeRtp } = client.videoTrack
		manager = new UdpSocketManager(new Map([["client-1", client]]))
		await vi.waitFor(() => expect(sockets).toHaveLength(2))
		const [videoSocket] = sockets

		videoSocket.emit("message", makePacket(1, 10))
		videoSocket.emit("message", makePacket(1, 11))
		expect(notifySourceChanged).toHaveBeenCalledTimes(1)

		videoSocket.emit("message", makePacket(2, 60_000, 90_000))
		videoSocket.emit("message", makePacket(2, 60_001, 90_000))
		expect(notifySourceChanged).toHaveBeenCalledTimes(2)
		expect(notifySourceChanged).toHaveBeenLastCalledWith({
			sequenceNumber: 60_000,
			timestamp: 90_000,
		})
		expect(
			vi.mocked(notifySourceChanged).mock.invocationCallOrder[1],
		).toBeLessThan(vi.mocked(writeRtp).mock.invocationCallOrder[2])
		expect(client.audioTrack.notifySourceChanged).not.toHaveBeenCalled()
	})

	it("notices a source change that happens while nobody is connected", async () => {
		const clients = new Map<string, RtpClientSession>()
		manager = new UdpSocketManager(clients)
		await vi.waitFor(() => expect(sockets).toHaveLength(2))
		const [videoSocket] = sockets

		videoSocket.emit("message", makePacket(1))
		const client = makeSession("connected", "connected")
		clients.set("client-1", client)
		videoSocket.emit("message", makePacket(1))

		expect(client.videoTrack.notifySourceChanged).not.toHaveBeenCalled()
		expect(client.videoTrack.writeRtp).toHaveBeenCalledTimes(1)
	})

	it("drops packets shorter than an RTP header", async () => {
		const client = makeSession("connected", "connected")
		manager = new UdpSocketManager(new Map([["client-1", client]]))
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		sockets[0].emit("message", Buffer.alloc(11))

		expect(client.videoTrack.writeRtp).not.toHaveBeenCalled()
	})

	it("skips RTP forwarding for mediaPaused sessions without affecting unpaused peers", async () => {
		const pausedClient = makeSession("connected", "connected")
		pausedClient.mediaPaused = true
		const activeClient = makeSession("connected", "connected")

		const clients = new Map<string, RtpClientSession>([
			["paused-1", pausedClient],
			["active-1", activeClient],
		])

		manager = new UdpSocketManager(clients)
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		const [videoSocket, audioSocket] = sockets
		const videoPacket = makePacket(1)
		const audioPacket = makePacket(2)

		videoSocket.emit("message", videoPacket)
		audioSocket.emit("message", audioPacket)

		expect(pausedClient.videoTrack.writeRtp).not.toHaveBeenCalled()
		expect(pausedClient.audioTrack.writeRtp).not.toHaveBeenCalled()
		expect(pausedClient.bytesSent).toBe(0)

		expect(activeClient.videoTrack.writeRtp).toHaveBeenCalledTimes(1)
		expect(activeClient.audioTrack.writeRtp).toHaveBeenCalledTimes(1)
		expect(activeClient.bytesSent).toBe(videoPacket.length + audioPacket.length)

		pausedClient.mediaPaused = false
		videoSocket.emit("message", videoPacket)
		expect(pausedClient.videoTrack.writeRtp).toHaveBeenCalledTimes(1)
		expect(pausedClient.bytesSent).toBe(videoPacket.length)
	})
})

describe("UdpSocketManager bind lifecycle and backoff", () => {
	let manager: UdpSocketManager | null = null

	beforeEach(() => {
		sockets.length = 0
		vi.useFakeTimers()
	})

	afterEach(async () => {
		vi.useRealTimers()
		if (manager) {
			await manager.shutdown()
			manager = null
		}
		vi.restoreAllMocks()
		vi.clearAllMocks()
	})

	it("reports healthy() only after both video and audio sockets finish binding", async () => {
		const bindCallbacks: Array<() => void> = []
		vi.spyOn(FakeUdpSocket.prototype, "bind").mockImplementation(function (
			this: FakeUdpSocket,
			_port: number,
			_host: string,
			callback?: () => void,
		) {
			if (callback) bindCallbacks.push(callback)
			return this
		})

		manager = new UdpSocketManager(new Map())
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		expect(manager.healthy()).toBe(false)

		// Video binds first; audio still pending
		bindCallbacks[0]?.()
		expect(manager.healthy()).toBe(false)

		// Audio binds; now both sockets are listening
		bindCallbacks[1]?.()
		expect(manager.healthy()).toBe(true)
	})

	it("preserves exponential backoff across repeated async bind failures and resets after recovery", async () => {
		const bindCallbacks: Array<() => void> = []
		vi.spyOn(FakeUdpSocket.prototype, "bind").mockImplementation(function (
			this: FakeUdpSocket,
			_port: number,
			_host: string,
			callback?: () => void,
		) {
			if (callback) bindCallbacks.push(callback)
			return this
		})

		manager = new UdpSocketManager(new Map())
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		// Attempt 1 fails with EADDRINUSE -> schedules rebind in 500ms
		sockets[0].emit("error", new Error("EADDRINUSE"))
		await vi.advanceTimersByTimeAsync(0)
		expect(manager.healthy()).toBe(false)
		expect(sockets).toHaveLength(2)

		// After 499ms, rebind has not fired yet
		await vi.advanceTimersByTimeAsync(499)
		expect(sockets).toHaveLength(2)

		// At 500ms, Attempt 2 starts
		await vi.advanceTimersByTimeAsync(1)
		await vi.waitFor(() => expect(sockets).toHaveLength(4))

		// Attempt 2 also fails -> backoff must double to 1000ms (not reset to 500ms)
		sockets[2].emit("error", new Error("EADDRINUSE"))
		await vi.advanceTimersByTimeAsync(0)

		await vi.advanceTimersByTimeAsync(500)
		expect(sockets).toHaveLength(4)

		await vi.advanceTimersByTimeAsync(500)
		await vi.waitFor(() => expect(sockets).toHaveLength(6))

		// Attempt 3 succeeds on both sockets -> healthy() becomes true and backoff resets to 500ms
		bindCallbacks.slice(-2).forEach((cb) => {
			cb()
		})
		expect(manager.healthy()).toBe(true)

		// Subsequent failure should start from 500ms again
		sockets[4].emit("error", new Error("EADDRINUSE"))
		await vi.advanceTimersByTimeAsync(0)
		await vi.advanceTimersByTimeAsync(500)
		await vi.waitFor(() => expect(sockets).toHaveLength(8))
	})

	it("serializes concurrent recreateSockets calls without leaking extra sockets", async () => {
		manager = new UdpSocketManager(new Map())
		await vi.waitFor(() => expect(sockets).toHaveLength(2))

		const p1 = manager.recreateSockets()
		const p2 = manager.recreateSockets()
		await Promise.all([p1, p2])

		// Initial 2 + one serialized recreate (2) = 4 sockets total
		expect(sockets).toHaveLength(4)
		expect(manager.healthy()).toBe(true)
	})

	it("starts fresh setup in recreateSockets when prior setup was aborted by unawaited shutdown", async () => {
		manager = new UdpSocketManager(new Map())

		// Abort in-flight initial setup without awaiting shutdown
		void manager.shutdown()
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()

		// Now recreateSockets clears isShutdown and must not join the aborted setup
		await manager.recreateSockets()

		expect(sockets).toHaveLength(2)
		expect(manager.healthy()).toBe(true)
	})

	it("starts fresh setup in recreateSockets when shutdown invalidates a setup whose body just completed", async () => {
		manager = new UdpSocketManager(new Map())

		// Let initial setup run through closeSockets() and create its 2 sockets,
		// before its .finally() clears setupPromise.
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()
		expect(sockets).toHaveLength(2)

		// Unawaited shutdown closes those sockets and increments shutdownGeneration
		void manager.shutdown()
		expect(manager.healthy()).toBe(false)

		// Recreation before finally runs must detect invalidation and create 2 fresh sockets
		await manager.recreateSockets()

		expect(sockets).toHaveLength(4)
		expect(manager.healthy()).toBe(true)
	})
})
