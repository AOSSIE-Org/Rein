"use client"

import { useEffect, useRef, useState } from "react"
import NoSleep from "nosleep.js"

export interface UseKeepAwakeOptions {
	onError?: (err: unknown) => void
}

/** Own each acquisition through disable, reconnect, and unmount. */
export function useKeepAwake(
	enabled = true,
	options: UseKeepAwakeOptions = {},
): boolean {
	const onErrorRef = useRef(options.onError)
	const generationRef = useRef(0)
	const [failed, setFailed] = useState(false)

	useEffect(() => {
		onErrorRef.current = options.onError
	}, [options.onError])

	useEffect(() => {
		const generation = ++generationRef.current
		setFailed(false)
		if (!enabled) return

		// NoSleep's native visibility/fullscreen listeners bypass our ownership
		// and error handling. Own native requests directly; retain its fallback.
		const nativeWakeLock = navigator.wakeLock
		const noSleep = nativeWakeLock ? null : new NoSleep()
		let sentinel: WakeLockSentinel | null = null
		let acquiring = false
		const isOwner = () => generationRef.current === generation

		const acquire = async () => {
			if (!isOwner() || sentinel || noSleep?.isEnabled || acquiring) return
			acquiring = true
			try {
				if (nativeWakeLock) {
					const lock = await nativeWakeLock.request("screen")
					if (!isOwner()) {
						await lock.release()
						return
					}
					sentinel = lock
					lock.addEventListener(
						"release",
						() => {
							if (sentinel === lock) sentinel = null
						},
						{ once: true },
					)
				} else if (noSleep) {
					await noSleep.enable()
					if (!isOwner()) {
						noSleep.disable()
						return
					}
				}
				setFailed(false)
			} catch (err) {
				if (isOwner()) {
					setFailed(true)
					onErrorRef.current?.(err)
				}
			} finally {
				acquiring = false
			}
		}

		const onVisible = () => {
			if (document.visibilityState === "visible") void acquire()
		}
		void acquire()
		window.addEventListener("pointerdown", acquire, {
			capture: true,
			passive: true,
		})
		window.addEventListener("touchstart", acquire, {
			capture: true,
			passive: true,
		})
		document.addEventListener("visibilitychange", onVisible)
		document.addEventListener("fullscreenchange", onVisible)

		return () => {
			generationRef.current++
			window.removeEventListener("pointerdown", acquire, true)
			window.removeEventListener("touchstart", acquire, true)
			document.removeEventListener("visibilitychange", onVisible)
			document.removeEventListener("fullscreenchange", onVisible)
			if (sentinel) void sentinel.release().catch(() => {})
			if (noSleep?.isEnabled) noSleep.disable()
		}
	}, [enabled])

	return enabled && failed
}
