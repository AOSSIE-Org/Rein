import { BufferBar } from "@/components/Trackpad/Buffer"
import type { ModifierState } from "@/types"
import { createFileRoute } from "@tanstack/react-router"
import { useRef, useState, useEffect, useCallback, useMemo } from "react"
import {
	AlertTriangle,
	ChevronLeft,
	ChevronRight,
	Keyboard,
} from "lucide-react"
import {
	PresentationOverlay,
	type PresentationSlotMap,
} from "../components/Presentation/PresentationOverlay"
import { RADIAL_DEFAULTS } from "../components/Presentation/radialController"
import { ControlBar } from "../components/Trackpad/ControlBar"
import { ExtraKeys } from "../components/Trackpad/ExtraKeys"
import { TouchArea } from "../components/Trackpad/TouchArea"
import { useRemoteConnection } from "../hooks/useRemoteConnection"
import { useTrackpadGesture } from "../hooks/useTrackpadGesture"
import { useMouseInput } from "../hooks/useMouseInput"
import { ScreenMirror } from "../components/Trackpad/ScreenMirror"
import { ErrorComponent } from "../components/Trackpad/ErrorComponent"
import { useWebRtcStream } from "../hooks/useWebRtcStream"
import { useKeepAwake } from "../hooks/useKeepAwake"
import {
	readClientInputConfig,
	sendClientInputConfig,
} from "../utils/clientConfig"
import {
	getLocalStorageItem,
	setLocalStorageItem,
} from "../utils/safeLocalStorage"
import { APP_CONFIG } from "../config"
import { t } from "../utils/i18n"

export const Route = createFileRoute("/trackpad")({
	component: TrackpadPage,
})

const hasOnScreenKeyboard = (): boolean => {
	if (typeof window === "undefined") return false

	if ("virtualKeyboard" in navigator) return true

	const isTouchDevice =
		"ontouchstart" in window ||
		navigator.maxTouchPoints > 0 ||
		window.matchMedia("(pointer: coarse)").matches

	if (isTouchDevice) return true

	return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
		navigator.userAgent,
	)
}

function TrackpadPage() {
	const searchParams = new URLSearchParams(
		typeof window !== "undefined" ? window.location.search : "",
	)

	// Scan standard URL parameter fields to locate token strings passed from settings QR codes
	const urlToken = searchParams.get("token")
	const token = urlToken || getLocalStorageItem("rein_auth_token")

	// Save token internally if extracted directly from the URL scan pass
	useEffect(() => {
		if (urlToken) {
			setLocalStorageItem("rein_auth_token", urlToken)
		}
	}, [urlToken])
	const [scrollMode, setScrollMode] = useState(false)
	const [modifier, setModifier] = useState<ModifierState>("Release")
	const [buffer, setBuffer] = useState<string[]>([])
	const bufferText = buffer.join(" + ")
	const hiddenInputRef = useRef<HTMLInputElement>(null)
	const isComposingRef = useRef(false)
	const [keyboardOpen, setKeyboardOpen] = useState(false)
	const [extraKeysVisible, setExtraKeysVisible] = useState(true)
	const [presentationMode, setPresentationMode] = useState(false)
	const [noKeyboardToast, setNoKeyboardToast] = useState(false)
	const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null)
	const [mediaPauseUnsupportedToast, setMediaPauseUnsupportedToast] =
		useState(false)
	const unsupportedToastTimeoutRef = useRef<NodeJS.Timeout | null>(null)
	const mediaPausedRef = useRef(false)

	const [mirrorPaused, setMirrorPaused] = useState<boolean>(
		() => getLocalStorageItem("rein_mirror_paused") === "true",
	)
	const [audioMuted, setAudioMuted] = useState<boolean>(
		() => getLocalStorageItem("rein_audio_muted") === "true",
	)
	const [keepAwake, setKeepAwake] = useState<boolean>(
		() => getLocalStorageItem("rein_keep_awake") !== "false",
	)
	const [presentationVibration, setPresentationVibration] = useState<boolean>(
		() => getLocalStorageItem("rein_presentation_vibration") !== "false",
	)
	const [presentationSound, setPresentationSound] = useState<boolean>(
		() => getLocalStorageItem("rein_presentation_sound") === "true",
	)
	const [presentationHoldDelayMs, setPresentationHoldDelayMs] =
		useState<number>(() => {
			const saved = Number(
				getLocalStorageItem("rein_presentation_hold_delay_ms"),
			)
			return Number.isFinite(saved) && saved >= 100 && saved <= 1000
				? saved
				: RADIAL_DEFAULTS.holdDelayMs
		})
	const [presentationRepeatIntervalMs, setPresentationRepeatIntervalMs] =
		useState<number>(() => {
			const saved = Number(
				getLocalStorageItem("rein_presentation_repeat_interval_ms"),
			)
			return Number.isFinite(saved) && saved >= 50 && saved <= 600
				? saved
				: RADIAL_DEFAULTS.repeatIntervalMs
		})

	// Sync mirror/audio flags when changed in the Settings tab (same origin)
	useEffect(() => {
		const onStorage = (e: StorageEvent) => {
			if (e.key === "rein_mirror_paused") {
				setMirrorPaused(e.newValue === "true")
			}
			if (e.key === "rein_audio_muted") {
				setAudioMuted(e.newValue === "true")
			}
			if (e.key === "rein_keep_awake") {
				setKeepAwake(e.newValue !== "false")
			}
			if (e.key === "rein_presentation_vibration") {
				setPresentationVibration(e.newValue !== "false")
			}
			if (e.key === "rein_presentation_sound") {
				setPresentationSound(e.newValue === "true")
			}
			if (e.key === "rein_presentation_hold_delay_ms") {
				const val = Number(e.newValue)
				setPresentationHoldDelayMs(
					Number.isFinite(val) && val >= 100 && val <= 1000
						? val
						: RADIAL_DEFAULTS.holdDelayMs,
				)
			}
			if (e.key === "rein_presentation_repeat_interval_ms") {
				const val = Number(e.newValue)
				setPresentationRepeatIntervalMs(
					Number.isFinite(val) && val >= 50 && val <= 600
						? val
						: RADIAL_DEFAULTS.repeatIntervalMs,
				)
			}
		}
		window.addEventListener("storage", onStorage)
		return () => window.removeEventListener("storage", onStorage)
	}, [])

	const { status, send, sendCombo } = useRemoteConnection()
	useKeepAwake(keepAwake && status === "connected")
	const {
		trackActive,
		videoStream,
		error,
		errorHandle,
		connecting,
		reconnect,
		activeSessionId,
		mediaPauseSupported,
	} = useWebRtcStream({
		token,
		mediaPaused: presentationMode,
	})

	// A new session starts with the server's config file values, so apply the
	// sensitivity and invert-scroll saved on this device to this session only.
	useEffect(() => {
		if (!activeSessionId) return
		sendClientInputConfig(
			token,
			readClientInputConfig(),
			activeSessionId,
		).catch((err) => console.error("Error applying saved input settings:", err))
	}, [activeSessionId, token])

	// Send input actions safely over WebRTC DataChannels
	const broadcastMessage = useCallback(
		(payload: unknown) => {
			send(payload)
		},
		[send],
	)

	const showMediaPauseUnsupportedToast = useCallback(() => {
		setMediaPauseUnsupportedToast(true)
		if (unsupportedToastTimeoutRef.current) {
			clearTimeout(unsupportedToastTimeoutRef.current)
		}
		unsupportedToastTimeoutRef.current = setTimeout(() => {
			setMediaPauseUnsupportedToast(false)
		}, 4000)
	}, [])

	useEffect(() => {
		return () => {
			if (unsupportedToastTimeoutRef.current) {
				clearTimeout(unsupportedToastTimeoutRef.current)
			}
		}
	}, [])

	// Gate per-session RTP forwarding only while Presentation Mode is active
	// and the connected host advertises media-pause support.
	useEffect(() => {
		if (status !== "connected") return
		if (presentationMode) {
			if (mediaPauseSupported !== true) return
			mediaPausedRef.current = true
			broadcastMessage({ type: "media", paused: true })
			return
		}
		if (mediaPausedRef.current) {
			mediaPausedRef.current = false
			if (mediaPauseSupported === true) {
				broadcastMessage({ type: "media", paused: false })
			}
		}
	}, [presentationMode, status, mediaPauseSupported, broadcastMessage])

	useEffect(() => {
		return () => {
			if (mediaPausedRef.current) {
				mediaPausedRef.current = false
				broadcastMessage({ type: "media", paused: false })
			}
		}
	}, [broadcastMessage])

	const presentationSlots = useMemo<PresentationSlotMap>(
		() => ({
			west: {
				id: "prev-slide",
				label: t("presentation", "prevSlide"),
				icon: <ChevronLeft size={28} aria-hidden="true" />,
				trigger: () =>
					broadcastMessage({ type: "key", key: "arrowleft", pos: "" }),
			},
			east: {
				id: "next-slide",
				label: t("presentation", "nextSlide"),
				icon: <ChevronRight size={28} aria-hidden="true" />,
				trigger: () =>
					broadcastMessage({ type: "key", key: "arrowright", pos: "" }),
			},
		}),
		[broadcastMessage],
	)

	const gesture = useTrackpadGesture(broadcastMessage, scrollMode)
	const { isTracking, cancelGesture, handlers } = gesture

	// Switching surfaces (trackpad <-> presentation overlay) or showing a
	// blocking error unmounts the active touch target, so release any drag.
	const touchSurfaceKey =
		error && errorHandle
			? "error"
			: presentationMode
				? "presentation"
				: "trackpad"
	const prevTouchSurfaceRef = useRef(touchSurfaceKey)
	useEffect(() => {
		if (prevTouchSurfaceRef.current !== touchSurfaceKey) {
			prevTouchSurfaceRef.current = touchSurfaceKey
			cancelGesture()
		}
	}, [touchSurfaceKey, cancelGesture])

	// Exit Presentation Mode if a reconnect hits a server without media pause
	// support so host audio/video cannot keep streaming behind the overlay.
	useEffect(() => {
		if (presentationMode && mediaPauseSupported === false) {
			cancelGesture()
			mediaPausedRef.current = false
			setPresentationMode(false)
			showMediaPauseUnsupportedToast()
		}
	}, [
		presentationMode,
		mediaPauseSupported,
		cancelGesture,
		showMediaPauseUnsupportedToast,
	])

	const togglePresentationMode = useCallback(() => {
		if (!presentationMode && mediaPauseSupported === false) {
			showMediaPauseUnsupportedToast()
			return
		}
		cancelGesture()
		setPresentationMode((prev) => !prev)
	}, [
		presentationMode,
		mediaPauseSupported,
		cancelGesture,
		showMediaPauseUnsupportedToast,
	])

	const mouseInput = useMouseInput(broadcastMessage, !presentationMode)
	const {
		isLocked: isPointerLocked,
		showLockHint,
		containerRef: mouseContainerRef,
		handlers: mouseHandlers,
	} = mouseInput

	useEffect(() => {
		if (keyboardOpen) {
			hiddenInputRef.current?.focus()
		} else {
			hiddenInputRef.current?.blur()
		}
	}, [keyboardOpen])

	const toggleKeyboard = () => {
		if (hasOnScreenKeyboard()) {
			setKeyboardOpen((prev) => {
				const next = !prev
				if (next) {
					hiddenInputRef.current?.focus()
					if ("virtualKeyboard" in navigator) {
						try {
							// @ts-expect-error
							navigator.virtualKeyboard?.show()
						} catch {}
					}
				} else {
					hiddenInputRef.current?.blur()
				}
				return next
			})
		} else {
			setNoKeyboardToast(true)
			if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current)
			toastTimeoutRef.current = setTimeout(() => {
				setNoKeyboardToast(false)
			}, 3000)
		}
	}

	const focusInput = () => {
		if (hasOnScreenKeyboard()) {
			hiddenInputRef.current?.focus()
		} else {
			setNoKeyboardToast(true)
			if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current)
			toastTimeoutRef.current = setTimeout(() => {
				setNoKeyboardToast(false)
			}, 3000)
		}
	}

	const handleClick = (button: "left" | "right") => {
		broadcastMessage({ type: "click", button, press: true })
		setTimeout(
			() => broadcastMessage({ type: "click", button, press: false }),
			50,
		)
	}

	const handleCopy = async () => {
		try {
			const res = await fetch("/api/clipboard/copy", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...(token ? { Authorization: `Bearer ${token}` } : {}),
				},
				body: JSON.stringify({ sessionId: activeSessionId }),
			})
			if (!res.ok) throw new Error(`Copy failed: ${res.status}`)
			const data = (await res.json()) as { ok?: boolean; text?: string }
			if (typeof data.text !== "string") return

			// Modern Clipboard API (works on secure context / localhost)
			if (navigator.clipboard?.writeText) {
				try {
					await navigator.clipboard.writeText(data.text)
					return
				} catch {}
			}

			// Non-HTTPS fallback for mobile browsers
			const textArea = document.createElement("textarea")
			textArea.value = data.text
			textArea.style.position = "fixed"
			textArea.style.top = "-9999px"
			textArea.style.left = "-9999px"
			document.body.appendChild(textArea)
			textArea.focus()
			textArea.select()
			try {
				const success = document.execCommand("copy")
				if (!success) {
					console.warn("[Clipboard] execCommand copy failed")
				}
			} catch (e) {
				console.error("[Clipboard] execCommand copy failed:", e)
			} finally {
				document.body.removeChild(textArea)
			}
		} catch (err) {
			console.error("[Clipboard] Copy error:", err)
		}
	}

	const handlePaste = async () => {
		try {
			let clientText: string | undefined

			// Try reading client clipboard if browser supports it (HTTPS / secure context)
			if (navigator.clipboard?.readText) {
				try {
					clientText = await navigator.clipboard.readText()
				} catch {
					// Reading rejected or blocked on plain HTTP
					clientText = undefined
				}
			}

			// Send to server: if clientText is provided, server writes it to host clipboard first;
			// otherwise falls back to pasting the existing host clipboard.
			const res = await fetch("/api/clipboard/paste", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...(token ? { Authorization: `Bearer ${token}` } : {}),
				},
				body: JSON.stringify({
					sessionId: activeSessionId,
					...(clientText !== undefined ? { text: clientText } : {}),
				}),
			})
			if (!res.ok) throw new Error(`Paste failed: ${res.status}`)
		} catch (err) {
			console.error("[Clipboard] Paste error:", err)
		}
	}

	const handleInput = (e: React.ChangeEvent<HTMLInputElement>) => {
		const nativeEvent = e.nativeEvent as InputEvent
		const inputType = nativeEvent.inputType
		const data = nativeEvent.data
		const val = e.target.value

		const resetInput = () => {
			if (hiddenInputRef.current) {
				hiddenInputRef.current.value = " "
				hiddenInputRef.current.setSelectionRange(1, 1)
			}
		}

		if (inputType === "deleteContentBackward" || val.length === 0) {
			broadcastMessage({ type: "key", key: "backspace" })
			resetInput()
			return
		}

		if (inputType === "insertLineBreak" || inputType === "insertParagraph") {
			broadcastMessage({ type: "key", key: "enter" })
			resetInput()
			return
		}

		const textToSend = data || (val.length > 1 ? val.slice(1) : null)

		if (textToSend) {
			if (modifier !== "Release") {
				handleModifier(textToSend)
			} else {
				if (textToSend === " ") {
					broadcastMessage({ type: "key", key: "space" })
				} else {
					broadcastMessage({ type: "text", text: textToSend })
				}
			}
			resetInput()
		}
	}

	const handleCompositionStart = () => {
		isComposingRef.current = true
	}

	const handleCompositionEnd = (
		e: React.CompositionEvent<HTMLInputElement>,
	) => {
		isComposingRef.current = false
		const val = (e.target as HTMLInputElement).value
		const textToSend = val.startsWith(" ") ? val.slice(1) : val

		if (textToSend) {
			if (modifier !== "Release") {
				handleModifier(textToSend)
			} else {
				broadcastMessage({ type: "text", text: textToSend })
			}
		}

		if (hiddenInputRef.current) {
			hiddenInputRef.current.value = " "
			hiddenInputRef.current.setSelectionRange(1, 1)
		}
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		const key = e.key.toLowerCase()

		if (key === "enter") {
			broadcastMessage({ type: "key", key: "enter" })
			if (hiddenInputRef.current) hiddenInputRef.current.value = " "
			return
		}

		if (modifier !== "Release") {
			if (key === "escape") {
				e.preventDefault()
				setModifier("Release")
				setBuffer([])
				return
			}
			if (key.length > 1 && key !== "unidentified" && key !== "backspace") {
				e.preventDefault()
				handleModifier(key)
				return
			}
		}

		if (
			key.length > 1 &&
			key !== "unidentified" &&
			key !== "backspace" &&
			key !== "process"
		) {
			broadcastMessage({ type: "key", key })
		}
	}

	const handleModifierState = () => {
		switch (modifier) {
			case "Active":
				if (buffer.length > 0) setModifier("Hold")
				else setModifier("Release")
				break
			case "Hold":
				setModifier("Release")
				setBuffer([])
				break
			case "Release":
				setModifier("Active")
				setBuffer([])
				break
		}
	}

	const handleModifier = (key: string) => {
		if (modifier === "Hold") {
			const comboKeys = [...buffer, key]
			sendCombo(comboKeys)
		} else if (modifier === "Active") {
			setBuffer((prev) => [...prev, key])
		}
	}

	return (
		<div className="flex flex-col h-full min-h-0 bg-base-300 overflow-hidden">
			{/* Main content row: on large screens, trackpad/screen sits left and right panel sits right */}
			<div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
				{/* Left/top: screen mirror only (no control bar on desktop) */}
				<div className="flex flex-col flex-1 min-h-0 min-w-0">
					<div className="flex-1 min-h-0 relative flex flex-col border-b border-base-200">
						{error && errorHandle ? (
							<ErrorComponent
								error={error}
								errorHandle={errorHandle}
								onReconnect={reconnect}
							/>
						) : presentationMode ? (
							<div className="flex flex-1 flex-col items-center justify-center bg-base-300 p-2 overflow-hidden">
								<PresentationOverlay
									slots={presentationSlots}
									centerHandlers={handlers}
									isCenterTracking={isTracking}
									disabled={status !== "connected"}
									vibrationFeedback={presentationVibration}
									audioFeedback={presentationSound}
									holdDelayMs={presentationHoldDelayMs}
									repeatIntervalMs={presentationRepeatIntervalMs}
								/>
							</div>
						) : (
							<>
								<TouchArea
									isTracking={isTracking}
									scrollMode={scrollMode}
									handlers={handlers}
								/>
								<ScreenMirror
									isTracking={isTracking}
									scrollMode={scrollMode}
									handlers={handlers}
									videoStream={videoStream}
									trackActive={trackActive}
									connecting={connecting}
									status={status}
									mouseContainerRef={mouseContainerRef}
									onMouseClick={mouseHandlers.onClick}
									isPointerLocked={isPointerLocked}
									showLockHint={showLockHint}
									paused={mirrorPaused}
									muted={audioMuted}
								/>
								{scrollMode && (
									<div className="absolute top-4 right-4 z-40 badge badge-info shadow-lg pointer-events-none select-none">
										{t("trackpad", "scrollActive")}
									</div>
								)}
							</>
						)}
						{bufferText !== "" && <BufferBar bufferText={bufferText} />}
					</div>

					{/* Mobile-only: ControlBar below the screen */}
					<div className="lg:hidden shrink-0 border-b border-base-200">
						<ControlBar
							onCopy={handleCopy}
							onPaste={handlePaste}
							scrollMode={scrollMode}
							modifier={modifier}
							buffer={buffer.join(" + ")}
							keyboardOpen={keyboardOpen}
							extraKeysVisible={extraKeysVisible}
							presentationMode={presentationMode}
							onTogglePresentation={togglePresentationMode}
							onToggleScroll={() => setScrollMode(!scrollMode)}
							onLeftClick={() => handleClick("left")}
							onRightClick={() => handleClick("right")}
							onKeyboardToggle={toggleKeyboard}
							onModifierToggle={handleModifierState}
							onExtraKeysToggle={() => setExtraKeysVisible((prev) => !prev)}
						/>
					</div>

					{/* Mobile-only: ExtraKeys below the control bar */}
					<div
						inert={!extraKeysVisible || keyboardOpen || presentationMode}
						className={`lg:hidden shrink-0 overflow-hidden transition-all duration-300 ${
							!extraKeysVisible || keyboardOpen || presentationMode
								? "max-h-0 opacity-0 pointer-events-none"
								: "max-h-[50vh] opacity-100"
						}`}
					>
						<ExtraKeys
							orientation="horizontal"
							sendKey={(k) => {
								if (modifier !== "Release") handleModifier(k)
								else broadcastMessage({ type: "key", key: k })
							}}
							onInputFocus={focusInput}
						/>
					</div>
				</div>
				{/* Desktop/Tablet mode: right side panel */}
				<div className="hidden min-w-56 lg:flex lg:flex-col h-full shrink-0 border-l border-base-200 overflow-y-auto">
					<div className="flex flex-1 flex-col w-full h-full p-3 bg-base-100">
						<div className="flex flex-col gap-4">
							<ControlBar
								orientation="vertical"
								onCopy={handleCopy}
								onPaste={handlePaste}
								scrollMode={scrollMode}
								modifier={modifier}
								buffer={buffer.join(" + ")}
								keyboardOpen={keyboardOpen}
								extraKeysVisible={extraKeysVisible}
								presentationMode={presentationMode}
								onTogglePresentation={togglePresentationMode}
								onToggleScroll={() => setScrollMode(!scrollMode)}
								onLeftClick={() => handleClick("left")}
								onRightClick={() => handleClick("right")}
								onKeyboardToggle={toggleKeyboard}
								onModifierToggle={handleModifierState}
								onExtraKeysToggle={() => setExtraKeysVisible((prev) => !prev)}
							/>
							<ExtraKeys
								orientation="vertical"
								sendKey={(k) => {
									if (modifier !== "Release") handleModifier(k)
									else broadcastMessage({ type: "key", key: k })
								}}
								onInputFocus={focusInput}
							/>
						</div>
						<div className="mt-auto flex flex-col items-center gap-1 pt-6 pb-2">
							<span className="text-sm font-semibold text-base-content/90">
								Rein
							</span>
							<span className="text-xs text-base-content/50">
								v{APP_CONFIG.VERSION}
							</span>
						</div>
					</div>
				</div>
			</div>

			{noKeyboardToast && (
				<div className="fixed bottom-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 bg-base-100/95 backdrop-blur-md px-4 py-2.5 rounded-full border border-base-300 shadow-2xl text-xs md:text-sm text-base-content pointer-events-none transition-all duration-300 animate-in fade-in slide-in-from-bottom-3">
					<Keyboard size={16} className="text-warning shrink-0" />
					<span className="font-medium">
						{t("settings", "noOnscreenKeyboard")}
					</span>
				</div>
			)}

			{mediaPauseUnsupportedToast && (
				<div
					role="status"
					aria-live="polite"
					className="fixed bottom-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 bg-base-100/95 backdrop-blur-md px-4 py-2.5 rounded-full border border-base-300 shadow-2xl text-xs md:text-sm text-base-content pointer-events-none transition-all duration-300 animate-in fade-in slide-in-from-bottom-3 max-w-[90vw]"
				>
					<AlertTriangle size={16} className="text-warning shrink-0" />
					<span className="font-medium">
						{t("presentation", "mediaPauseUnsupported")}
					</span>
				</div>
			)}

			<input
				ref={hiddenInputRef}
				className="opacity-0 absolute bottom-0 pointer-events-none h-0 w-0"
				defaultValue=" "
				onKeyDown={handleKeyDown}
				onChange={handleInput}
				onCompositionStart={handleCompositionStart}
				onCompositionEnd={handleCompositionEnd}
				onBlur={() => {
					if (keyboardOpen) {
						setTimeout(() => hiddenInputRef.current?.focus(), 10)
					}
				}}
				autoComplete="off"
				autoCorrect="off"
				autoCapitalize="off"
				spellCheck={false}
				inputMode="text"
				enterKeyHint="enter"
			/>
		</div>
	)
}
