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
	onmessage: ((event: { data: string }) => Promise<void>) | null = null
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

	it.each([
		{ errorType: "GStreamer Pipeline Error", closes: 0 },
		{ errorType: "Input Driver Error", closes: 1 },
	])(
		"closes the peer $closes time(s) for a $errorType that arrives after hiding",
		async ({ errorType, closes }) => {
			vi.spyOn(console, "error").mockImplementation(() => {})
			const { rerender } = renderHook(
				({ mediaPaused }) =>
					useWebRtcStream({ token: "test-token", mediaPaused }),
				{ initialProps: { mediaPaused: false } },
			)
			await act(async () => {})
			const pc = lastCreatedPc

			rerender({ mediaPaused: true })
			await act(async () => {
				await lastCreatedEs?.onmessage?.({
					data: JSON.stringify({ type: "error", errorType, message: "failed" }),
				})
			})

			expect(pc?.close).toHaveBeenCalledTimes(closes)
		},
	)

	it("does not reconnect when video is hidden during a freeze check", async () => {
		vi.useFakeTimers()
		const { rerender } = renderHook(
			({ mediaPaused }) =>
				useWebRtcStream({ token: "test-token", mediaPaused }),
			{ initialProps: { mediaPaused: false } },
		)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})
		const pc = lastCreatedPc
		const stats = new Map([
			[
				"inbound-video",
				{ type: "inbound-rtp", kind: "video", bytesReceived: 1000 },
			],
		])
		pc?.getStats.mockResolvedValue(stats)
		await act(async () => {
			const ontrack = pc?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: { id: "video-1", kind: "video" },
				streams: [new MockMediaStream()],
			})
		})
		await act(async () => {
			await vi.advanceTimersByTimeAsync(16_000)
		})
		let finishStats = (_stats: typeof stats) => {}
		pc?.getStats.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishStats = resolve
				}),
		)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})

		rerender({ mediaPaused: true })
		await act(async () => finishStats(stats))
		rerender({ mediaPaused: false })
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})

		expect(pc?.close).not.toHaveBeenCalled()
	})

	it("keeps the freeze watchdog quiet while hidden and restarts its clock after", async () => {
		vi.useFakeTimers()
		const { rerender } = renderHook(
			({ mediaPaused }) =>
				useWebRtcStream({ token: "test-token", mediaPaused }),
			{ initialProps: { mediaPaused: false } },
		)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})
		const pc = lastCreatedPc
		pc?.getStats.mockResolvedValue(
			new Map([
				[
					"inbound-video",
					{ type: "inbound-rtp", kind: "video", bytesReceived: 1000 },
				],
			]),
		)
		await act(async () => {
			const ontrack = pc?.ontrack as (ev: unknown) => void
			ontrack?.({
				track: { id: "video-1", kind: "video" },
				streams: [new MockMediaStream()],
			})
		})
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})

		rerender({ mediaPaused: true })
		await act(async () => {
			await vi.advanceTimersByTimeAsync(60_000)
		})
		expect(pc?.close).not.toHaveBeenCalled()

		rerender({ mediaPaused: false })
		await act(async () => {
			await vi.advanceTimersByTimeAsync(14_000)
		})
		expect(pc?.close).not.toHaveBeenCalled()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(4000)
		})
		expect(pc?.close).toHaveBeenCalledTimes(1)
	})

	it("reports mediaPauseSupported based on offer response and resets on reconnect", async () => {
		let offerCalls = 0
		const fetchMock = vi.fn().mockImplementation(async (path: string) => {
			if (path === "/api/rtc/offer") {
				offerCalls += 1
				return Response.json(
					offerCalls === 1
						? {
								sessionId: "s-new",
								offer: { type: "offer", sdp: "mock-sdp" },
								supportsMediaPause: true,
							}
						: {
								sessionId: "s-old",
								offer: { type: "offer", sdp: "mock-sdp" },
							},
				)
			}
			return Response.json({ ok: true })
		})
		vi.stubGlobal("fetch", fetchMock)

		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token", mediaPaused: true }),
		)

		expect(result.current.mediaPauseSupported).toBeNull()

		await vi.waitFor(() => {
			expect(result.current.mediaPauseSupported).toBe(true)
		})
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/rtc/offer",
			expect.objectContaining({
				body: JSON.stringify({ mediaPaused: true }),
			}),
		)

		act(() => {
			result.current.reconnect()
		})
		expect(result.current.mediaPauseSupported).toBeNull()

		await vi.waitFor(() => {
			expect(result.current.mediaPauseSupported).toBe(false)
		})
	})

	it("cleans up resources, resets state on MAX_RETRIES exhaustion, and recovers on manual reconnect", async () => {
		vi.useFakeTimers()
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		const backoffDelays = [2000, 4000, 8000, 16_000, 30_000]

		for (const delay of backoffDelays) {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(0)
			})
			await act(async () => {
				const es = lastCreatedEs
				;(es?.onerror as (() => void) | null)?.()
			})
			await act(async () => {
				await vi.advanceTimersByTimeAsync(delay)
			})
		}

		// 6th failure reaches MAX_RETRIES (5)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})

		const finalPc = lastCreatedPc
		const finalEs = lastCreatedEs
		expect(finalPc).not.toBeNull()
		expect(finalEs).not.toBeNull()

		mockUnregisterDataChannels.mockClear()
		// Audio track: a video track would reset retryCountRef and block exhaustion.
		await act(async () => {
			;(lastCreatedPc?.ontrack as ((event: unknown) => void) | null)?.({
				track: { kind: "audio", id: "audio-track" },
				streams: [],
			})
		})
		expect(result.current.videoStream).not.toBeNull()

		await act(async () => {
			;(finalEs?.onerror as (() => void) | null)?.()
			await vi.advanceTimersByTimeAsync(0)
		})

		expect(finalPc?.close).toHaveBeenCalledTimes(1)
		expect(finalEs?.close).toHaveBeenCalledTimes(1)
		expect(mockUnregisterDataChannels).toHaveBeenCalled()
		expect(result.current.activeSessionId).toBeNull()
		expect(result.current.trackActive).toBe(false)
		expect(result.current.videoStream).toBeNull()
		expect(result.current.errorHandle).toBe("connectionFailedTitle")
		expect(result.current.error).toBe("connectionFailedBody")

		// Manual reconnect should recover cleanly
		await act(async () => {
			result.current.reconnect()
			await vi.advanceTimersByTimeAsync(0)
		})

		expect(lastCreatedPc).not.toBe(finalPc)
		expect(lastCreatedEs).not.toBe(finalEs)
		expect(result.current.error).toBeNull()
		const reconnectEs = lastCreatedEs
		const reconnectPc = lastCreatedPc

		await act(async () => {
			;(reconnectEs?.onerror as (() => void) | null)?.()
			await vi.advanceTimersByTimeAsync(2000)
		})

		expect(lastCreatedEs).not.toBe(reconnectEs)
		expect(lastCreatedPc).not.toBe(reconnectPc)
		expect(result.current.error).toBeNull()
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

	it("cancels pending retry timer when token changes", async () => {
		const { result, rerender } = renderHook(
			({ token }) => useWebRtcStream({ token }),
			{ initialProps: { token: "token-1" } },
		)

		failCurrentConnection()
		rerender({ token: "token-2" })
		const pc2 = lastCreatedPc

		expect(result.current.retryAttempt).toBe(0)
		expect(result.current.nextRetryAt).toBeNull()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2500)
		})
		expect(lastCreatedPc).toBe(pc2)
	})
})
