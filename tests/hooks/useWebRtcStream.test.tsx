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

class MockRTCPeerConnection {
	ontrack: unknown = null
	ondatachannel: ((event: { channel: MockDataChannel }) => void) | null = null
	onicecandidate: unknown = null
	onconnectionstatechange: unknown = null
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
	onmessage: unknown = null
	onerror: unknown = null
	close = vi.fn()
}

class MockMediaStream {
	getTracks = vi.fn().mockReturnValue([])
	addTrack = vi.fn()
}

describe("useWebRtcStream cleanup lifecycle", () => {
	beforeEach(() => {
		lastCreatedPc = null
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
	it("retries the latest watching state and cancels superseded retries", async () => {
		vi.useFakeTimers()
		const requests: Array<{ watching: boolean; revision: number }> = []
		let fail = true
		vi.mocked(fetch).mockImplementation(async (path, init) => {
			if (path === "/api/rtc/watching") {
				const { watching, revision } = JSON.parse(String(init?.body))
				requests.push({ watching, revision })
				if (fail) throw new Error("network unavailable")
			}
			return new Response(
				JSON.stringify({
					sessionId: "mock-session",
					offer: { type: "offer", sdp: "mock-sdp" },
				}),
			)
		})
		const { rerender, unmount } = renderHook(
			({ paused }) =>
				useWebRtcStream({ token: "test-token", mirrorPaused: paused }),
			{ initialProps: { paused: false } },
		)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})
		expect(requests).toEqual([{ watching: true, revision: 1 }])
		await act(async () => {
			rerender({ paused: true })
		})
		expect(requests.at(-1)).toEqual({ watching: false, revision: 2 })
		fail = false
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(requests).toEqual([
			{ watching: true, revision: 1 },
			{ watching: false, revision: 2 },
			{ watching: false, revision: 2 },
		])
		unmount()
		await vi.advanceTimersByTimeAsync(5000)
		expect(requests).toHaveLength(3)
	})

	it.each([10_000, 32_000])(
		"allows capture resume after %i ms, then restores the normal video freeze watchdog",
		async (resumeDelay) => {
			vi.useFakeTimers()
			const { rerender } = renderHook(
				({ paused }) =>
					useWebRtcStream({ token: "test-token", mirrorPaused: paused }),
				{ initialProps: { paused: false } },
			)
			await act(async () => {
				await vi.advanceTimersByTimeAsync(0)
			})
			const pc = lastCreatedPc
			let bytes = 1000
			pc?.getStats.mockImplementation(
				async () =>
					new Map([
						[
							"inbound-video",
							{ type: "inbound-rtp", kind: "video", bytesReceived: bytes },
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
			bytes += 20 // Bytes from just before pause must not end resume grace.
			await act(async () => {
				rerender({ paused: true })
			})
			await act(async () => {
				await vi.advanceTimersByTimeAsync(20_000)
			})
			await act(async () => {
				rerender({ paused: false })
			})
			await act(async () => {
				await vi.advanceTimersByTimeAsync(resumeDelay)
			})
			expect(pc?.close).not.toHaveBeenCalled()
			bytes += 100
			await act(async () => {
				await vi.advanceTimersByTimeAsync(2000)
			})
			await act(async () => {
				await vi.advanceTimersByTimeAsync(16_000)
			})
			expect(pc?.close).toHaveBeenCalledTimes(1)
		},
	)
	it("allows a slow initial capture startup before recovering a frozen stream", async () => {
		vi.useFakeTimers()
		renderHook(() => useWebRtcStream({ token: "test-token" }))
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0)
		})
		const pc = lastCreatedPc
		let bytes = 0
		pc?.getStats.mockImplementation(
			async () =>
				new Map([
					[
						"inbound-video",
						{ type: "inbound-rtp", kind: "video", bytesReceived: bytes },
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
			await vi.advanceTimersByTimeAsync(32_000)
		})
		expect(pc?.close).not.toHaveBeenCalled()
		bytes = 1000
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})
		await act(async () => {
			await vi.advanceTimersByTimeAsync(16_000)
		})
		expect(pc?.close).toHaveBeenCalledTimes(1)
	})
})
