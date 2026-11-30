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
	onconnectionstatechange: (() => void) | null = null
	connectionState: RTCPeerConnectionState = "new"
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
		vi.unstubAllGlobals()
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
})

describe("useWebRtcStream retry exhaustion", () => {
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
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
		cleanup()
		vi.unstubAllGlobals()
	})

	/** Simulate a transient connection failure on the current peer connection. */
	function fireNetworkFailure() {
		const pc = lastCreatedPc
		if (!pc) throw new Error("expected an active peer connection")
		pc.connectionState = "failed"
		pc.onconnectionstatechange?.()
	}

	/** Drive the hook through 5 transient failures so the retry counter hits MAX_RETRIES. */
	async function exhaustRetries() {
		for (let i = 0; i < 5; i++) {
			fireNetworkFailure()
			// 30s covers every backoff step; the timer re-runs the signaling
			// effect and creates a fresh peer connection.
			await act(async () => {
				await vi.advanceTimersByTimeAsync(30_000)
			})
		}
	}

	it("closes the peer connection and surfaces the error when retries are exhausted", async () => {
		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		await exhaustRetries()
		// 6th consecutive failure hits the MAX_RETRIES early-return path.
		await act(async () => {
			fireNetworkFailure()
		})

		expect(result.current.error).toBe("connectionFailedBody")
		expect(result.current.errorHandle).toBe("connectionFailedTitle")
		expect(result.current.connecting).toBe(false)

		// Regression guard for #533: the exhausted connection must be torn down.
		expect(lastCreatedPc?.close).toHaveBeenCalled()
		expect(lastCreatedPc?.onconnectionstatechange).toBeNull()
	})

	it("ignores a late signaling rejection after exhaustion instead of re-running cleanup", async () => {
		// Keep every signaling POST pending so one is still in flight when
		// retries are exhausted.
		const pendingRejects: Array<(err: unknown) => void> = []
		vi.stubGlobal(
			"fetch",
			vi.fn(
				() =>
					new Promise((_resolve, reject) => {
						pendingRejects.push(reject)
					}),
			),
		)

		const { result } = renderHook(() =>
			useWebRtcStream({ token: "test-token" }),
		)

		await exhaustRetries()
		// 6th consecutive failure hits the MAX_RETRIES early-return path.
		await act(async () => {
			fireNetworkFailure()
		})

		expect(result.current.error).toBe("connectionFailedBody")
		expect(result.current.errorHandle).toBe("connectionFailedTitle")
		expect(lastCreatedPc?.close).toHaveBeenCalled()

		const unregisterCalls = mockUnregisterDataChannels.mock.calls.length
		const exhaustedPc = lastCreatedPc

		// The signaling request left pending through exhaustion now rejects.
		// The exhaustion branch must have marked the error terminal, so the
		// rejection's catch guard skips it: no second cleanup, no new peer
		// connection, and the connection-failed error stays surfaced.
		await act(async () => {
			pendingRejects[pendingRejects.length - 1](
				new Error("late signaling failure"),
			)
		})

		expect(mockUnregisterDataChannels.mock.calls.length).toBe(unregisterCalls)
		expect(lastCreatedPc).toBe(exhaustedPc)
		expect(result.current.error).toBe("connectionFailedBody")
		expect(result.current.errorHandle).toBe("connectionFailedTitle")
		expect(result.current.connecting).toBe(false)
	})
})
