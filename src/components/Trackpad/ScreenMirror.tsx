"use client"

import type React from "react"
import { useEffect, useRef, useState } from "react"
import {
	Lock,
	Maximize,
	Minimize,
	RefreshCw,
	ScreenShareOff,
} from "lucide-react"

import { t } from "../../utils/i18n"

declare global {
	interface Document {
		webkitFullscreenElement?: Element
		webkitExitFullscreen?: () => Promise<void>
	}
	interface HTMLElement {
		webkitRequestFullscreen?: () => Promise<void>
	}
}

interface ScreenMirrorProps {
	scrollMode: boolean
	isTracking: boolean
	handlers: React.HTMLAttributes<HTMLDivElement>
	videoStream: MediaStream | null
	trackActive: boolean
	connecting: boolean
	status: "connecting" | "connected" | "disconnected"
	mouseContainerRef?: React.RefObject<HTMLDivElement | null>
	onMouseClick?: (e: React.MouseEvent) => void
	isPointerLocked?: boolean
	showLockHint?: boolean
	disableFullscreen?: boolean
	paused?: boolean
	muted?: boolean
	retryAttempt?: number
	nextRetryAt?: number | null
	onRetryNow?: () => void
}

const RETRY_FEEDBACK_MS = 450

const TEXTS = {
	get AUTOMATIC() {
		return t("screenMirror", "establishingSecure")
	},
}

export const ScreenMirror = ({
	scrollMode,
	isTracking,
	handlers,
	videoStream,
	trackActive,
	connecting,
	status,
	mouseContainerRef,
	onMouseClick,
	isPointerLocked,
	showLockHint,
	disableFullscreen = false,
	paused = false,
	muted: audioMuted = false,
	retryAttempt = 0,
	nextRetryAt = null,
	onRetryNow,
}: ScreenMirrorProps) => {
	const videoElementRef = useRef<HTMLVideoElement | null>(null)
	const [isFullscreen, setIsFullscreen] = useState(false)
	const [, setTick] = useState(0)
	const [isRetryingNow, setIsRetryingNow] = useState(false)
	const [manualRetryPending, setManualRetryPending] = useState(false)
	const [holdReconnectText, setHoldReconnectText] = useState(false)
	const retryFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	)
	const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const prevNextRetryAtRef = useRef<number | null>(nextRetryAt)
	const prevRetryAttemptRef = useRef<number>(retryAttempt)
	const pointerTypeRef = useRef<string>("mouse")
	const pausedRef = useRef(paused)

	useEffect(() => {
		if (!nextRetryAt) return
		const id = setInterval(() => setTick((n) => n + 1), 250)
		return () => clearInterval(id)
	}, [nextRetryAt])

	useEffect(() => {
		const prevNextRetryAt = prevNextRetryAtRef.current
		prevNextRetryAtRef.current = nextRetryAt

		if (trackActive || retryAttempt === 0) {
			if (holdTimerRef.current) {
				clearTimeout(holdTimerRef.current)
				holdTimerRef.current = null
			}
			setHoldReconnectText(false)
			return
		}

		// Hold the reconnecting state briefly so fast failures don't flicker back to the countdown.
		if (prevNextRetryAt !== null && nextRetryAt === null) {
			setHoldReconnectText(true)
			if (holdTimerRef.current) {
				clearTimeout(holdTimerRef.current)
			}
			holdTimerRef.current = setTimeout(() => {
				holdTimerRef.current = null
				setHoldReconnectText(false)
			}, RETRY_FEEDBACK_MS)
		}
	}, [nextRetryAt, retryAttempt, trackActive])

	useEffect(() => {
		const prevRetryAttempt = prevRetryAttemptRef.current
		prevRetryAttemptRef.current = retryAttempt

		if (
			manualRetryPending &&
			(trackActive ||
				!connecting ||
				(prevRetryAttempt === 0 && retryAttempt > 0))
		) {
			setManualRetryPending(false)
		}
	}, [connecting, manualRetryPending, retryAttempt, trackActive])

	useEffect(() => {
		return () => {
			if (retryFeedbackTimerRef.current) {
				clearTimeout(retryFeedbackTimerRef.current)
			}
			if (holdTimerRef.current) {
				clearTimeout(holdTimerRef.current)
			}
		}
	}, [])

	// Compute from Date.now() on render so attempt changes never flash a stale countdown.
	const retryInSeconds = nextRetryAt
		? Math.max(0, Math.ceil((nextRetryAt - Date.now()) / 1000))
		: 0
	const showRetryStatus =
		retryAttempt > 0 || isRetryingNow || manualRetryPending
	const isReconnecting =
		isRetryingNow ||
		manualRetryPending ||
		holdReconnectText ||
		!nextRetryAt ||
		retryInSeconds <= 0

	const handleRetryNow = (e: React.MouseEvent) => {
		e.stopPropagation()
		if (!onRetryNow || isRetryingNow) return
		setIsRetryingNow(true)
		setManualRetryPending(true)
		if (retryFeedbackTimerRef.current) {
			clearTimeout(retryFeedbackTimerRef.current)
		}
		retryFeedbackTimerRef.current = setTimeout(() => {
			retryFeedbackTimerRef.current = null
			setIsRetryingNow(false)
		}, RETRY_FEEDBACK_MS)
		onRetryNow()
	}

	useEffect(() => {
		pausedRef.current = paused
	}, [paused])

	useEffect(() => {
		const video = videoElementRef.current
		if (!video) return

		if (video.srcObject !== videoStream) {
			video.srcObject = videoStream
		}

		// Mobile browsers (Chrome, iOS Safari) silently pause the mirror on
		// big frame changes (e.g. window switches); restart playback when
		// that happens instead of holding the last frame forever, unless paused.
		const forcePlay = () => {
			if (pausedRef.current || !video?.paused) return
			// Respect the current mute state: try unmuted first (a user gesture
			// may have enabled audio), and only fall back to muted playback if
			// the browser rejects unmuted autoplay.
			video.play().catch((err) => {
				if (err.name === "AbortError") return
				video.muted = true
				video.play().catch(() => {})
			})
		}

		if (videoStream && videoStream.getTracks().length > 0) {
			// Start muted: mobile autoplay policies (Chrome, iOS Safari) block
			// unmuted playback without a user gesture, so always begin silent.
			video.muted = true
			if (pausedRef.current) {
				video.pause()
			} else {
				video.play().catch((e) => {
					if (e.name !== "AbortError") {
						console.error("[ScreenMirror] Muted autoplay failed:", e)
					}
				})
			}
		}

		video.addEventListener("pause", forcePlay)
		video.addEventListener("stalled", forcePlay)

		return () => {
			video.removeEventListener("pause", forcePlay)
			video.removeEventListener("stalled", forcePlay)
			if (!videoStream && video) {
				video.srcObject = null
			}
		}
	}, [videoStream])

	useEffect(() => {
		const video = videoElementRef.current
		if (!video) return
		if (paused) {
			video.pause()
		} else if (videoStream && videoStream.getTracks().length > 0) {
			video.play().catch((err) => {
				if (err.name === "AbortError") return
				video.muted = true
				video.play().catch(() => {})
			})
		}
	}, [paused, videoStream])

	useEffect(() => {
		const video = videoElementRef.current
		if (!video) return
		video.muted = paused || audioMuted
	}, [audioMuted, paused])

	const handleInteraction = () => {
		if (pausedRef.current) return
		const video = videoElementRef.current
		if (video?.muted && !audioMuted) {
			console.log("[ScreenMirror] User interaction detected, unmuting audio.")
			video.muted = false
			if (video.paused) {
				video.play().catch((err) => {
					if (err.name !== "AbortError") {
						console.error("[ScreenMirror] Failed to play after unmuting:", err)
					}
				})
			}
		}
	}

	const handleFullscreenToggle = (e: React.MouseEvent) => {
		e.stopPropagation()
		const container =
			mouseContainerRef?.current || videoElementRef.current?.parentElement
		if (!container) return

		const isFull = !!(
			document.fullscreenElement || document.webkitFullscreenElement
		)

		if (!isFull) {
			if (container.requestFullscreen) {
				container.requestFullscreen().catch((err) => {
					console.warn("[ScreenMirror] Fullscreen request failed:", err)
				})
			} else if (container.webkitRequestFullscreen) {
				container.webkitRequestFullscreen()
			}
		} else {
			if (document.exitFullscreen) {
				document.exitFullscreen().catch((err) => {
					console.warn("[ScreenMirror] Exit fullscreen failed:", err)
				})
			} else if (document.webkitExitFullscreen) {
				document.webkitExitFullscreen().catch((err) => {
					console.warn("[ScreenMirror] WebKit exit fullscreen failed:", err)
				})
			}
		}
	}

	useEffect(() => {
		const handleFullscreenChange = () => {
			setIsFullscreen(
				!!(document.fullscreenElement || document.webkitFullscreenElement),
			)
		}
		document.addEventListener("fullscreenchange", handleFullscreenChange)
		document.addEventListener("webkitfullscreenchange", handleFullscreenChange)
		return () => {
			document.removeEventListener("fullscreenchange", handleFullscreenChange)
			document.removeEventListener(
				"webkitfullscreenchange",
				handleFullscreenChange,
			)
		}
	}, [])

	const getWaitingText = () => {
		if (connecting) return t("screenMirror", "establishingConnection")
		switch (status) {
			case "disconnected":
				return t("screenMirror", "disconnected")
			case "connected":
				return t("screenMirror", "connectedButNoVideo")
			default:
				return t("screenMirror", "connecting")
		}
	}

	const getSubText = () => {
		if (connecting) return t("screenMirror", "negotiatingWebRtc")
		switch (status) {
			case "disconnected":
				return t("screenMirror", "checkNetwork")
			case "connected":
				return t("screenMirror", "settingUpScreen")
			default:
				return TEXTS.AUTOMATIC
		}
	}

	return (
		<section
			role="application"
			ref={mouseContainerRef}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: mouse container receives focus for physical keyboard shortcuts
			tabIndex={0}
			aria-label={t("screenMirror", "ariaLabel")}
			onPointerDown={handleInteraction}
			onTouchStart={handleInteraction}
			onClick={onMouseClick}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault()
					handleInteraction()
				}
			}}
			className="absolute inset-0 flex items-center justify-center bg-black overflow-hidden select-none touch-none focus:outline-none focus:ring-2 focus:ring-primary"
		>
			{/* biome-ignore lint/a11y/useMediaCaption: screen mirror stream does not contain timed text track */}
			<video
				ref={videoElementRef}
				aria-label={t("screenMirror", "ariaLabel")}
				autoPlay
				playsInline
				controls={false}
				className={`w-full h-full object-contain transition-opacity duration-500 ${
					trackActive ? "opacity-100" : "opacity-0"
				}`}
				id="screenMirror"
			/>

			{/* Standby Loading UI */}
			{!trackActive && (
				<div className="absolute inset-0 flex flex-col items-center justify-center text-gray-400 gap-4 bg-base-300">
					<div className="loading loading-spinner loading-lg text-primary" />
					<div className="text-center px-6">
						<p className="font-semibold text-lg">{getWaitingText()}</p>
						<p className="text-sm opacity-60">{getSubText()}</p>
					</div>
					{showRetryStatus && (
						// Keep the button above the z-10 gesture overlay so taps reach it.
						<div className="relative z-20 flex flex-col items-center gap-2.5 mt-1">
							{onRetryNow && (
								<button
									type="button"
									disabled={isReconnecting}
									className="btn btn-sm btn-primary gap-1.5 active:scale-95 transition-transform duration-150 disabled:opacity-80"
									onPointerDown={(e) => e.stopPropagation()}
									onTouchStart={(e) => e.stopPropagation()}
									onKeyDown={(e) => e.stopPropagation()}
									onClick={handleRetryNow}
								>
									<RefreshCw
										size={14}
										className={
											isReconnecting ? "motion-safe:animate-spin" : undefined
										}
									/>
									{t("screenMirror", "retryNow")}
								</button>
							)}
							<p
								className="min-h-5 min-w-[14ch] text-center text-sm text-primary font-medium tabular-nums"
								aria-live="polite"
							>
								{!isReconnecting &&
									t("screenMirror", "retryCountdown", {
										seconds: retryInSeconds,
									})}
							</p>
						</div>
					)}
				</div>
			)}
			{paused && trackActive && (
				<div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-base-200 transition-opacity duration-300">
					<span className="text-base-content">
						<ScreenShareOff className="size-12" />
					</span>
					<p className="text-sm font-medium text-base-content/40 select-none">
						{t("screenMirror", "disabled")}
					</p>
				</div>
			)}
			{/* Mouse Lock Notification Popup */}
			{isPointerLocked && showLockHint && (
				<div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 bg-base-100/90 backdrop-blur-md px-4 py-2 rounded-full border border-base-300 shadow-xl text-xs md:text-sm text-base-content pointer-events-none transition-all duration-300 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-2">
					<Lock size={14} className="text-primary shrink-0" />
					<span>{t("screenMirror", "mouseLockedHint", { key: "Esc" })}</span>
				</div>
			)}

			{/* Toggleable Fullscreen Button in Lower Right Corner */}
			{!disableFullscreen && (
				<button
					type="button"
					onClick={handleFullscreenToggle}
					onPointerDown={(e) => e.stopPropagation()}
					onTouchStart={(e) => e.stopPropagation()}
					className="absolute bottom-4 right-4 z-30 flex items-center justify-center w-10 h-10 bg-base-100/80 hover:bg-base-100 active:scale-95 text-base-content backdrop-blur-md border border-base-300 shadow-xl rounded-full transition-all duration-200"
					aria-label={
						isFullscreen
							? t("screenMirror", "exitFullscreen")
							: t("screenMirror", "enterFullscreen")
					}
					title={
						isFullscreen
							? t("screenMirror", "exitFullscreen")
							: t("screenMirror", "enterFullscreen")
					}
				>
					{isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
				</button>
			)}

			{/* Gesture Event Interaction Overlay */}
			<div
				className="absolute inset-0 z-10"
				{...handlers}
				onPointerDown={(e) => {
					pointerTypeRef.current = e.pointerType
				}}
				onClickCapture={(e) => {
					if (pointerTypeRef.current !== "mouse") {
						e.stopPropagation()
					}
				}}
				style={{
					cursor: scrollMode
						? "ns-resize"
						: isTracking || isPointerLocked
							? "none"
							: "pointer",
				}}
			/>
		</section>
	)
}
