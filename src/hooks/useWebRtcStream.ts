"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useConnection } from "../contexts/ConnectionProvider"
import { t } from "../utils/i18n"

interface UseWebRtcStreamOptions {
	token: string | null
	mirrorPaused?: boolean
}

const MAX_RETRIES = 5
// The Wayland portal can wait 30 s before capture starts. Allow another
// normal freeze interval for the first video packet on startup or resume.
const CAPTURE_START_GRACE_MS = 45_000
const WATCHING_RETRY_MS = 1000

// ---------------------------------------------------------------------------
// Signaling helpers
// ---------------------------------------------------------------------------

interface SignalingErrorResponse {
	error?: string
	errorType?: string
}

class SignalingError extends Error {
	constructor(
		public status: number,
		message: string,
		public errorType?: string,
	) {
		super(message)
		this.name = "SignalingError"
	}
}

/** POST helper that attaches the Bearer token and parses JSON response. */
async function signalingPost<T>(
	path: string,
	token: string,
	body: unknown,
	signal?: AbortSignal,
): Promise<T> {
	const res = await fetch(path, {
		method: "POST",
		signal,
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify(body),
	})
	if (!res.ok) {
		const err = (await res.json().catch(() => ({
			error: res.statusText,
		}))) as SignalingErrorResponse
		throw new SignalingError(
			res.status,
			err.error ?? res.statusText,
			err.errorType,
		)
	}
	return res.json() as Promise<T>
}

/** DELETE helper for session teardown. */
async function signalingDelete(path: string, token: string, body: unknown) {
	await fetch(path, {
		method: "DELETE",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify(body),
	}).catch(() => {
		/* best-effort teardown */
	})
}

function getLocalizedErrorTitle(errorType?: string): string {
	switch (errorType) {
		case "GStreamer Capture Error":
			return t("errorComponent", "gstreamerCaptureError")
		case "Capture Engine Error":
			return t("errorComponent", "captureEngineError")
		case "Input Driver Error":
			return t("errorComponent", "inputDriverError")
		default:
			return t("errorComponent", "hostErrorTitle")
	}
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useWebRtcStream({
	token,
	mirrorPaused = false,
}: UseWebRtcStreamOptions) {
	const [trackActive, setTrackActive] = useState(false)
	const [videoStream, setVideoStream] = useState<MediaStream | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [errorHandle, setErrorHandle] = useState<string | null>(null)
	const [connecting, setConnecting] = useState(false)
	const [reconnectAttempt, setReconnectAttempt] = useState(0)
	const [activeSessionId, setActiveSessionId] = useState<string | null>(null)

	const {
		registerDataChannel,
		unregisterDataChannels,
		send: sendInputEvent,
	} = useConnection()

	const pcRef = useRef<RTCPeerConnection | null>(null)
	const sessionIdRef = useRef<string | null>(null)
	const iceSseRef = useRef<EventSource | null>(null)
	const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const trackActiveRef = useRef(false)
	const mirrorPausedRef = useRef(mirrorPaused)
	const lastBytesTimeRef = useRef(Date.now())
	const captureGraceUntilRef = useRef(0)
	const resumeBaselinePendingRef = useRef(false)
	const watchingRevisionRef = useRef(0)
	const retryCountRef = useRef(0)
	const isRetryingRef = useRef(false)
	const terminalErrorRef = useRef(false)

	const prevTokenRef = useRef(token)
	useEffect(() => {
		if (prevTokenRef.current !== token) {
			prevTokenRef.current = token
			terminalErrorRef.current = false
			retryCountRef.current = 0
			setError(null)
			setErrorHandle(null)
		}
	}, [token])

	useEffect(() => {
		trackActiveRef.current = trackActive
	}, [trackActive])

	useEffect(() => {
		const wasPaused = mirrorPausedRef.current
		mirrorPausedRef.current = mirrorPaused
		if (wasPaused && !mirrorPaused) {
			lastBytesTimeRef.current = Date.now()
			captureGraceUntilRef.current = Date.now() + CAPTURE_START_GRACE_MS
			resumeBaselinePendingRef.current = true
		}
		if (!activeSessionId || !token) return
		const revision = ++watchingRevisionRef.current
		const controller = new AbortController()
		let retryTimer: ReturnType<typeof setTimeout> | undefined
		const updateWatching = async () => {
			try {
				await signalingPost(
					"/api/rtc/watching",
					token,
					{ sessionId: activeSessionId, watching: !mirrorPaused, revision },
					controller.signal,
				)
			} catch (err) {
				if (controller.signal.aborted) return
				console.warn("[WebRTC] Failed to update watching state:", err)
				// Retry transient failures, but don't retry invalid or expired sessions.
				if (
					err instanceof SignalingError &&
					err.status < 500 &&
					err.status !== 429
				)
					return
				retryTimer = setTimeout(updateWatching, WATCHING_RETRY_MS)
			}
		}
		void updateWatching()
		return () => {
			controller.abort()
			clearTimeout(retryTimer)
		}
	}, [mirrorPaused, activeSessionId, token])

	useEffect(() => {
		return () => {
			if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
		}
	}, [])

	// -------------------------------------------------------------------------
	// Retry / reconnect
	// -------------------------------------------------------------------------

	const cleanup = useCallback(() => {
		setActiveSessionId(null)
		unregisterDataChannels()
		if (iceSseRef.current) {
			iceSseRef.current.close()
			iceSseRef.current = null
		}
		if (pcRef.current) {
			try {
				pcRef.current.onconnectionstatechange = null
				pcRef.current.ontrack = null
				pcRef.current.ondatachannel = null
				pcRef.current.onicecandidate = null
				pcRef.current.close()
			} catch {}
			pcRef.current = null
		}
	}, [unregisterDataChannels])

	const triggerRetry = useCallback(() => {
		if (
			terminalErrorRef.current ||
			retryTimerRef.current ||
			isRetryingRef.current
		) {
			return
		}
		isRetryingRef.current = true

		if (retryCountRef.current >= MAX_RETRIES) {
			console.warn(
				`[WebRTC] Max retry attempts (${MAX_RETRIES}) reached. Stopping retries.`,
			)
			setConnecting(false)
			setErrorHandle(t("errorComponent", "connectionFailedTitle"))
			setError(t("errorComponent", "connectionFailedBody"))
			return
		}

		cleanup()
		setActiveSessionId(null)
		setTrackActive(false)
		setVideoStream(null)

		const backoffDelay = Math.min(2000 * 2 ** retryCountRef.current, 30_000)
		console.log(
			`[WebRTC] Transient failure – retrying (attempt ${retryCountRef.current + 1}/${MAX_RETRIES}) in ${backoffDelay / 1000}s…`,
		)
		retryTimerRef.current = setTimeout(() => {
			retryTimerRef.current = null
			isRetryingRef.current = false
			retryCountRef.current += 1
			setReconnectAttempt((prev) => prev + 1)
		}, backoffDelay)
	}, [cleanup])

	const handleNetworkFailure = useCallback(() => {
		triggerRetry()
	}, [triggerRetry])

	const reconnect = useCallback(() => {
		terminalErrorRef.current = false
		if (retryTimerRef.current) {
			clearTimeout(retryTimerRef.current)
			retryTimerRef.current = null
		}
		isRetryingRef.current = false
		cleanup()
		setErrorHandle(null)
		setError(null)
		setConnecting(true)
		setTrackActive(false)
		setVideoStream(null)
		retryCountRef.current = 0
		setReconnectAttempt((prev) => prev + 1)
	}, [cleanup])

	// -------------------------------------------------------------------------
	// Main signaling effect
	// -------------------------------------------------------------------------

	useEffect(() => {
		if (!token) return

		let isDisposed = false

		setConnecting(true)

		if (reconnectAttempt > 0) {
			console.log(
				`[WebRTC] Re-establishing session (attempt ${reconnectAttempt})…`,
			)
		}

		const pc = new RTCPeerConnection({
			iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
			bundlePolicy: "max-bundle",
		})
		pcRef.current = pc

		let dcUnordered: RTCDataChannel | null = null
		let dcOrdered: RTCDataChannel | null = null

		// ICE candidates generated locally that arrived before we had a sessionId
		const localIceQueue: RTCIceCandidateInit[] = []
		// ICE candidates from the server buffered before remoteDescription is set
		const remoteIceQueue: RTCIceCandidateInit[] = []

		let sessionId: string | null = null

		// -------------------------------------------------------------------
		// 1. Track and data-channel handlers
		// -------------------------------------------------------------------

		let activeStream: MediaStream | null = null
		pc.ontrack = (event) => {
			if (isDisposed || isRetryingRef.current) return
			console.log(`[WebRTC] Received track: ${event.track.kind}`)

			// Instruct the browser's jitter buffer to bypass conversational delay
			// and render frames immediately for real-time remote desktop streaming.
			if (event.receiver) {
				if ("playoutDelayHint" in event.receiver) {
					try {
						;(
							event.receiver as unknown as { playoutDelayHint: number }
						).playoutDelayHint = 0
					} catch {}
				}
				if ("jitterBufferTarget" in event.receiver) {
					try {
						;(
							event.receiver as unknown as { jitterBufferTarget: number }
						).jitterBufferTarget = 0
					} catch {}
				}
			}

			if (!activeStream) {
				activeStream = event.streams[0] || new MediaStream()
				if (!activeStream.getTracks().some((t) => t.id === event.track.id)) {
					activeStream.addTrack(event.track)
				}
				setVideoStream(activeStream)
			} else if (
				!activeStream.getTracks().some((t) => t.id === event.track.id)
			) {
				// Attach new tracks to the existing stream without creating a new
				// MediaStream reference, preventing HTMLMediaElement pipeline reload.
				activeStream.addTrack(event.track)
			}

			if (event.track.kind === "video") {
				setTrackActive(true)
				setConnecting(false)
				retryCountRef.current = 0
			}
		}

		pc.ondatachannel = (event) => {
			if (isDisposed || isRetryingRef.current) return
			const channel = event.channel
			if (channel.label === "input-unordered") {
				dcUnordered = channel
			} else if (channel.label === "input-ordered") {
				dcOrdered = channel
			}
			if (dcUnordered && dcOrdered) {
				registerDataChannel(dcUnordered, dcOrdered)
			}
		}

		pc.onconnectionstatechange = () => {
			if (isDisposed || isRetryingRef.current || terminalErrorRef.current) {
				return
			}
			if (
				pc.connectionState === "failed" ||
				pc.connectionState === "disconnected"
			) {
				handleNetworkFailure()
			}
		}

		// -------------------------------------------------------------------
		// 2. Local ICE candidates → POST /api/rtc/ice
		// -------------------------------------------------------------------

		pc.onicecandidate = (event) => {
			if (
				isDisposed ||
				isRetryingRef.current ||
				terminalErrorRef.current ||
				!event.candidate
			) {
				return
			}
			const init = event.candidate.toJSON()
			if (!sessionId) {
				// Buffer until we receive the sessionId from the offer response
				localIceQueue.push(init)
				return
			}
			signalingPost("/api/rtc/ice", token, {
				sessionId,
				candidate: init,
			}).catch((err) => {
				if (
					!isDisposed &&
					!isRetryingRef.current &&
					!terminalErrorRef.current
				) {
					console.error("[WebRTC] Failed to send local ICE candidate:", err)
					handleNetworkFailure()
				}
			})
		}

		// -------------------------------------------------------------------
		// 3. Drain a queue of remote ICE candidates into the peer connection
		// -------------------------------------------------------------------

		const drainRemoteIceQueue = async () => {
			while (remoteIceQueue.length > 0) {
				const cand = remoteIceQueue.shift()
				if (cand) {
					await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {})
				}
			}
		}

		// -------------------------------------------------------------------
		// 4. Open session SSE stream: receives server ICE candidates + errors
		// -------------------------------------------------------------------

		const openSessionSse = (sid: string) => {
			const sseUrl = `/api/rtc/session-sse?sessionId=${encodeURIComponent(sid)}&token=${encodeURIComponent(token)}`
			const es = new EventSource(sseUrl)
			iceSseRef.current = es

			es.onmessage = async (event) => {
				if (isDisposed || isRetryingRef.current || terminalErrorRef.current) {
					return
				}
				try {
					const msg = JSON.parse(event.data) as {
						type: string
						candidate?: RTCIceCandidateInit
						errorType?: string
						message?: string
					}
					if (msg.type === "ice" && msg.candidate) {
						// Server ICE candidate — add immediately or buffer if not ready
						if (pc.remoteDescription) {
							await pc
								.addIceCandidate(new RTCIceCandidate(msg.candidate))
								.catch(() => {})
						} else {
							remoteIceQueue.push(msg.candidate)
						}
					} else if (msg.type === "error") {
						// A capture error may already be in flight when the viewer pauses.
						if (
							mirrorPausedRef.current &&
							(msg.errorType === "GStreamer Pipeline Error" ||
								msg.errorType === "GStreamer Capture Error" ||
								msg.errorType === "Capture Engine Error")
						)
							return
						// Error from the server — surface it in ErrorComponent
						console.error("[WebRTC] Server error:", msg)
						terminalErrorRef.current = true
						if (retryTimerRef.current) {
							clearTimeout(retryTimerRef.current)
							retryTimerRef.current = null
						}
						isRetryingRef.current = false
						if (sessionIdRef.current && token) {
							signalingDelete("/api/rtc/session", token, {
								sessionId: sessionIdRef.current,
							})
							sessionIdRef.current = null
						}
						cleanup()
						setActiveSessionId(null)
						setTrackActive(false)
						setVideoStream(null)
						setConnecting(false)
						setErrorHandle(getLocalizedErrorTitle(msg.errorType))
						setError(msg.message ?? t("errorComponent", "hostErrorFallback"))
					}
				} catch (err) {
					console.error("[WebRTC] Session SSE parse error:", err)
				}
			}

			es.onerror = () => {
				if (
					!isDisposed &&
					!isRetryingRef.current &&
					!terminalErrorRef.current
				) {
					console.warn(
						"[WebRTC] Session SSE stream error – retrying connection",
					)
					handleNetworkFailure()
				}
			}
		}

		// -------------------------------------------------------------------
		// 5. Kick off the handshake:
		//    POST /api/rtc/offer  →  open ICE SSE  →  POST /api/rtc/answer
		// -------------------------------------------------------------------
		;(async () => {
			try {
				// Step 1: request an offer from the server
				const offerPath = mirrorPausedRef.current
					? "/api/rtc/offer?watching=0"
					: "/api/rtc/offer"
				const { sessionId: sid, offer } = await signalingPost<{
					sessionId: string
					offer: RTCSessionDescriptionInit
				}>(offerPath, token, {})

				if (isDisposed || isRetryingRef.current || terminalErrorRef.current) {
					signalingDelete("/api/rtc/session", token, { sessionId: sid })
					return
				}

				sessionId = sid
				sessionIdRef.current = sid
				setActiveSessionId(sid)

				// Step 2: open the session SSE channel (ICE + errors)
				openSessionSse(sid)

				// Step 3: apply the offer and create an answer
				await pc.setRemoteDescription(offer)

				// Drain any remote ICE candidates that arrived before the offer
				await drainRemoteIceQueue()

				const answer = await pc.createAnswer()
				await pc.setLocalDescription(answer)

				// Step 4: send the answer
				await signalingPost("/api/rtc/answer", token, {
					sessionId: sid,
					sdp: answer,
				})

				if (isDisposed || isRetryingRef.current || terminalErrorRef.current) {
					signalingDelete("/api/rtc/session", token, { sessionId: sid })
					return
				}

				// Step 5: flush any local ICE candidates that arrived before sessionId
				for (const candidate of localIceQueue.splice(0)) {
					signalingPost("/api/rtc/ice", token, {
						sessionId: sid,
						candidate,
					}).catch(console.error)
				}

				console.log(`[WebRTC] Handshake complete – session ${sid}`)
			} catch (err) {
				if (
					!isDisposed &&
					!isRetryingRef.current &&
					!terminalErrorRef.current
				) {
					console.error("[WebRTC] Signaling handshake failed:", err)
					if (
						err instanceof SignalingError &&
						(err.errorType || err.status === 401 || err.status === 403)
					) {
						terminalErrorRef.current = true
						if (retryTimerRef.current) {
							clearTimeout(retryTimerRef.current)
							retryTimerRef.current = null
						}
						isRetryingRef.current = false
						if (sessionIdRef.current && token) {
							signalingDelete("/api/rtc/session", token, {
								sessionId: sessionIdRef.current,
							})
							sessionIdRef.current = null
						}
						cleanup()
						setActiveSessionId(null)
						setTrackActive(false)
						setVideoStream(null)
						setConnecting(false)
						if (err.status === 401 || err.status === 403) {
							setErrorHandle(t("errorComponent", "unauthorizedTitle"))
							setError(t("errorComponent", "unauthorizedBody"))
						} else {
							setErrorHandle(getLocalizedErrorTitle(err.errorType))
							setError(err.message)
						}
						return
					}
					handleNetworkFailure()
				}
			}
		})()

		// -------------------------------------------------------------------
		// 6. Throughput watchdog: reconnect if video freezes for 15 s
		// -------------------------------------------------------------------

		let lastBytesReceived = 0
		lastBytesTimeRef.current = Date.now()
		captureGraceUntilRef.current = Date.now() + CAPTURE_START_GRACE_MS
		resumeBaselinePendingRef.current = false

		const isWatchdogActive = () =>
			!isDisposed &&
			!isRetryingRef.current &&
			trackActiveRef.current &&
			!mirrorPausedRef.current &&
			!terminalErrorRef.current &&
			pcRef.current === pc

		const statsInterval = setInterval(async () => {
			if (!isWatchdogActive()) {
				return
			}
			try {
				const revision = watchingRevisionRef.current
				const stats = await pc.getStats()
				if (!isWatchdogActive() || revision !== watchingRevisionRef.current) {
					return
				}
				for (const report of stats.values()) {
					if (report.type === "inbound-rtp" && report.kind === "video") {
						const bytes = report.bytesReceived
						const now = Date.now()
						if (resumeBaselinePendingRef.current) {
							// Bytes accumulated just before pausing are not evidence of resumed capture.
							lastBytesReceived = bytes
							resumeBaselinePendingRef.current = false
						} else if (bytes > lastBytesReceived) {
							lastBytesReceived = bytes
							lastBytesTimeRef.current = now
							captureGraceUntilRef.current = 0
						} else if (
							now > captureGraceUntilRef.current &&
							now - lastBytesTimeRef.current > 15_000
						) {
							console.warn("[WebRTC] Video freeze detected – reconnecting…")
							handleNetworkFailure()
						}
						break
					}
				}
			} catch (err) {
				console.error("[WebRTC] Failed to fetch stats:", err)
			}
		}, 2000)

		// -------------------------------------------------------------------
		// Cleanup
		// -------------------------------------------------------------------

		return () => {
			isDisposed = true
			clearInterval(statsInterval)

			// Gracefully tell the server to close the session
			if (sessionIdRef.current && token) {
				signalingDelete("/api/rtc/session", token, {
					sessionId: sessionIdRef.current,
				})
				sessionIdRef.current = null
			}

			cleanup()
			setTrackActive(false)
			setVideoStream(null)
		}
	}, [
		token,
		registerDataChannel,
		handleNetworkFailure,
		reconnectAttempt,
		cleanup,
	])

	return {
		trackActive,
		videoStream,
		error,
		errorHandle,
		connecting,
		reconnect,
		sendInputEvent,
		activeSessionId,
	}
}
