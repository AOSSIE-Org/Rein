// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useWebRtcStream } from "@/hooks/useWebRtcStream"

const mockRegisterDataChannel = vi.fn()
const mockUnregisterDataChannels = vi.fn()
const mockSend = vi.fn()

vi.mock("@/contexts/ConnectionProvider", () => ({
	useConnection: () => ({
		status: "connected",
		latency: null,
		send: mockSend,
		registerDataChannel: mockRegisterDataChannel,
		unregisterDataChannels: mockUnregisterDataChannels,
	}),
}))

vi.mock("@/utils/i18n", () => ({
	t: (_cat: string, key: string) => key,
}))

interface MockDataChannel {
	label: string
}

let lastCreatedPc: MockRTCPeerConnection | null = null
let lastCreatedEs: MockEventSource | null = null

class MockRTCPeerConnection {
	ontrack: unknown = null
	ondatachannel: ((event: { channel: MockDataChannel }) => void) | null = null
	onicecandidate: unknown = null
	connectionState = "new"
	onconnectionstatechange: (() => void) | null = null
	close = vi.fn()
	setRemoteDescription = vi.fn().mockResolvedValue(undefined)
	createAnswer = vi.fn().mockResolvedValue({ type: "answer", sdp: "" })
	setLocalDescription = vi.fn().mockResolvedValue(undefined)
	addIceCandidate = vi.fn().mockResolvedValue(undefined)
	getStats = vi.fn().mockResolvedValue(new Map())

	constructor() {
		lastCreatedPc = this
	}
}

class MockEventSource {
	onmessage: ((event: MessageEvent) => void) | null = null
	onerror: unknown = null
	close = vi.fn()

	constructor() {
		lastCreatedEs = this
	}
}

class MockMediaStream {
	getTracks = vi.fn().mockReturnValue([])
	addTrack = vi.fn()
}

beforeEach(() => {
	lastCreatedPc = null
	lastCreatedEs = null
	vi.clearAllMocks()
	vi.spyOn(console, "log").mockImplementation(() => {})
	vi.spyOn(console, "warn").mockImplementation(() => {})
	vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection)
	vi.stubGlobal("EventSource", MockEventSource)
	vi.stubGlobal("MediaStream", MockMediaStream)
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				sessionId: "mock-session",
				offer: { type: "offer", sdp: "mock-sdp" },
			}),
		}),
	)
})

afterEach(() => {
	cleanup()
	vi.useRealTimers()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

describe("useWebRtcStream cleanup lifecycle", () => {
	it("calls unregisterDataChannels when the hook unmounts immediately (cancellation)", () => {
		const { unmount } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		expect(mockUnregisterDataChannels).not.toHaveBeenCalled()

		unmount()

		expect(mockUnregisterDataChannels).toHaveBeenCalled()
	})

	it("calls unregisterDataChannels when reconnect() is invoked before connection is established", () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		expect(mockUnregisterDataChannels).not.toHaveBeenCalled()

		act(() => {
			result.current.reconnect()
		})

		expect(mockUnregisterDataChannels).toHaveBeenCalled()
	})

	it("calls unregisterDataChannels on unmount after data channels are established", async () => {
		const { unmount } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		expect(lastCreatedPc).not.toBeNull()

		const unorderedChannel = { label: "input-unordered" }
		const orderedChannel = { label: "input-ordered" }

		await act(async () => {
			lastCreatedPc?.ondatachannel?.({ channel: unorderedChannel })
			lastCreatedPc?.ondatachannel?.({ channel: orderedChannel })
		})

		expect(mockRegisterDataChannel).toHaveBeenCalledWith(
			unorderedChannel,
			orderedChannel,
		)
		expect(mockUnregisterDataChannels).not.toHaveBeenCalled()

		unmount()

		expect(mockUnregisterDataChannels).toHaveBeenCalledTimes(1)
	})

	it("calls unregisterDataChannels on reconnect() after data channels are established", async () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		expect(lastCreatedPc).not.toBeNull()

		const unorderedChannel = { label: "input-unordered" }
		const orderedChannel = { label: "input-ordered" }

		await act(async () => {
			lastCreatedPc?.ondatachannel?.({ channel: unorderedChannel })
			lastCreatedPc?.ondatachannel?.({ channel: orderedChannel })
		})

		expect(mockRegisterDataChannel).toHaveBeenCalledWith(
			unorderedChannel,
			orderedChannel,
		)
		expect(mockUnregisterDataChannels).not.toHaveBeenCalled()

		act(() => {
			result.current.reconnect()
		})

		expect(mockUnregisterDataChannels).toHaveBeenCalled()
	})

	it("sets playoutDelayHint and jitterBufferTarget to 0 on incoming track receivers", async () => {
		renderHook(() => useWebRtcStream({ token: "test-token" }))

		expect(lastCreatedPc).not.toBeNull()

		const mockReceiver = {
			playoutDelayHint: 1,
			jitterBufferTarget: 100,
		}
		const mockTrack = { id: "video-1", kind: "video" }
		const mockStream = new MockMediaStream()

		await act(async () => {
			const ontrack = lastCreatedPc?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: mockTrack,
				receiver: mockReceiver,
				streams: [mockStream],
			})
		})

		expect(mockReceiver.playoutDelayHint).toBe(0)
		expect(mockReceiver.jitterBufferTarget).toBe(0)
	})

	it("retains the same MediaStream instance when subsequent tracks are added", async () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		expect(lastCreatedPc).not.toBeNull()

		const videoTrack = { id: "video-1", kind: "video" }
		const audioTrack = { id: "audio-1", kind: "audio" }
		const initialStream = new MockMediaStream()

		await act(async () => {
			const ontrack = lastCreatedPc?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: videoTrack,
				streams: [initialStream],
			})
		})

		const streamAfterVideo = result.current.videoStream
		expect(streamAfterVideo).toBe(initialStream)

		await act(async () => {
			const ontrack = lastCreatedPc?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: audioTrack,
				streams: [initialStream],
			})
		})

		// Reference should not change to a new MediaStream instance
		expect(result.current.videoStream).toBe(streamAfterVideo)
		expect(initialStream.addTrack).toHaveBeenCalledWith(audioTrack)
	})

	it("ignores stale in-flight getStats() resolving after reconnect starts a new connection", async () => {
		vi.useFakeTimers()
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})

		const pc1 = lastCreatedPc
		expect(pc1).not.toBeNull()

		let resolveInFlightFreezeStats:
			| ((stats: Map<string, unknown>) => void)
			| null = null
		let calls = 0
		pc1?.getStats.mockImplementation(() => {
			calls += 1
			if (calls <= 8) {
				return Promise.resolve(
					new Map([
						[
							"inbound-video",
							{ type: "inbound-rtp", kind: "video", bytesReceived: 1000 },
						],
					]),
				)
			}
			return new Promise((resolve) => {
				resolveInFlightFreezeStats = resolve
			})
		})

		await act(async () => {
			const ontrack = pc1?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: { id: "video-1", kind: "video" },
				streams: [new MockMediaStream()],
			})
		})
		await act(async () => {
			await vi.advanceTimersByTimeAsync(16_000)
		})
		expect(pc1?.close).not.toHaveBeenCalled()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
			expect(resolveInFlightFreezeStats).not.toBeNull()
			result.current.reconnect()
			await vi.advanceTimersByTimeAsync(0)
		})

		const pc2 = lastCreatedPc
		expect(pc2).not.toBeNull()
		expect(pc2).not.toBe(pc1)

		await act(async () => {
			const ontrack = pc2?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: { id: "video-2", kind: "video" },
				streams: [new MockMediaStream()],
			})
		})
		expect(result.current.trackActive).toBe(true)

		await act(async () => {
			resolveInFlightFreezeStats?.(
				new Map([
					[
						"inbound-video",
						{ type: "inbound-rtp", kind: "video", bytesReceived: 1000 },
					],
				]),
			)
			await Promise.resolve()
		})

		expect(pc2?.close).not.toHaveBeenCalled()
		expect(result.current.trackActive).toBe(true)
	})

	it("triggers recovery on a genuine >15s video freeze on the active connection", async () => {
		vi.useFakeTimers()
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})

		const pc1 = lastCreatedPc
		expect(pc1).not.toBeNull()
		pc1?.getStats.mockImplementation(async () => {
			return new Map([
				[
					"inbound-video",
					{ type: "inbound-rtp", kind: "video", bytesReceived: 1000 },
				],
			])
		})

		await act(async () => {
			const ontrack = pc1?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: { id: "video-1", kind: "video" },
				streams: [new MockMediaStream()],
			})
		})

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})
		expect(pc1?.close).not.toHaveBeenCalled()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(16_000)
		})

		expect(console.warn).toHaveBeenCalledWith(
			"[WebRTC] Video freeze detected – reconnecting…",
		)
		expect(pc1?.close).toHaveBeenCalledTimes(1)
		expect(result.current.trackActive).toBe(false)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})
		expect(lastCreatedPc).not.toBe(pc1)
	})
})

describe("retry visibility", () => {
	function failCurrentConnection() {
		const pc = lastCreatedPc
		expect(pc).not.toBeNull()
		act(() => {
			if (!pc) return
			pc.connectionState = "failed"
			pc.onconnectionstatechange?.()
		})
	}

	beforeEach(() => {
		vi.useFakeTimers()
	})

	it("exposes attempt and countdown, then clears nextRetryAt when backoff fires", async () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)
		const pc1 = lastCreatedPc
		const before = Date.now()

		failCurrentConnection()
		expect(result.current.retryAttempt).toBe(1)
		expect(result.current.nextRetryAt).toBeGreaterThan(before)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})
		expect(result.current.nextRetryAt).toBeNull()
		expect(lastCreatedPc).not.toBe(pc1)
	})

	it("clears retry state and sets final error once retries are exhausted", async () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		for (const delay of [2000, 4000, 8000, 16_000, 30_000]) {
			failCurrentConnection()
			await act(async () => {
				await vi.advanceTimersByTimeAsync(delay)
			})
		}

		failCurrentConnection()
		expect(result.current.retryAttempt).toBe(0)
		expect(result.current.nextRetryAt).toBeNull()
		expect(result.current.errorHandle).toBe("connectionFailedTitle")
		expect(result.current.error).toBe("connectionFailedBody")
	})

	it("clears retry state on manual reconnect", () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)
		const pc1 = lastCreatedPc

		failCurrentConnection()
		expect(result.current.retryAttempt).toBe(1)
		expect(result.current.nextRetryAt).not.toBeNull()

		act(() => {
			result.current.reconnect()
		})
		expect(result.current.retryAttempt).toBe(0)
		expect(result.current.nextRetryAt).toBeNull()
		expect(lastCreatedPc).not.toBe(pc1)
	})

	it("cancels pending retry timer and resets retry state when token changes", async () => {
		const { result, rerender } = renderHook(
			({ token }) => useWebRtcStream({ token }),
			{ initialProps: { token: "token-1" } },
		)

		failCurrentConnection()
		expect(result.current.retryAttempt).toBe(1)
		expect(result.current.nextRetryAt).not.toBeNull()

		rerender({ token: "token-2" })
		const pcAfterTokenChange = lastCreatedPc

		expect(result.current.retryAttempt).toBe(0)
		expect(result.current.nextRetryAt).toBeNull()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2500)
		})

		expect(lastCreatedPc).toBe(pcAfterTokenChange)
	})

	it("clears retry state on host SSE error message", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		failCurrentConnection()
		expect(result.current.retryAttempt).toBe(1)
		expect(result.current.nextRetryAt).not.toBeNull()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
			for (let i = 0; i < 6; i++) {
				await Promise.resolve()
			}
		})

		expect(result.current.retryAttempt).toBe(1)
		expect(lastCreatedEs).not.toBeNull()

		act(() => {
			lastCreatedEs?.onmessage?.({
				data: JSON.stringify({
					type: "error",
					errorType: "Host Error",
					message: "capture failed",
				}),
			} as MessageEvent)
		})

		expect(result.current.retryAttempt).toBe(0)
		expect(result.current.nextRetryAt).toBeNull()
		expect(result.current.error).toBe("capture failed")
	})

	it("clears retry state on 401/403 signaling failure", async () => {
		let offerCalls = 0
		const fetchMock = vi.fn().mockImplementation(async (url: string) => {
			if (url === "/api/rtc/offer") {
				offerCalls += 1
				if (offerCalls >= 2) {
					return {
						ok: false,
						status: 401,
						json: async () => ({ error: "Unauthorized" }),
					}
				}
			}
			return {
				ok: true,
				json: async () => ({
					sessionId: "mock-session",
					offer: { type: "offer", sdp: "mock-sdp" },
				}),
			}
		})
		vi.stubGlobal("fetch", fetchMock)
		vi.spyOn(console, "error").mockImplementation(() => {})

		const { result } = renderHook(() => useWebRtcStream({ token: "bad-token" }))

		failCurrentConnection()
		expect(result.current.retryAttempt).toBe(1)
		expect(result.current.nextRetryAt).not.toBeNull()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
			for (let i = 0; i < 6; i++) {
				await Promise.resolve()
			}
		})

		expect(result.current.retryAttempt).toBe(0)
		expect(result.current.nextRetryAt).toBeNull()
		expect(result.current.errorHandle).toBe("unauthorizedTitle")
		expect(result.current.error).toBe("unauthorizedBody")
	})
})
