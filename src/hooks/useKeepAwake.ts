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

		// Never share an instance with a superseded request: disable() affects
		// the instance's current lock, including a lock granted asynchronously.
		const noSleep = new NoSleep()
		let acquiring = false
		const isOwner = () => generationRef.current === generation

		const acquire = async () => {
			if (!isOwner() || noSleep.isEnabled || acquiring) return
			acquiring = true
			try {
				await noSleep.enable()
				if (!isOwner()) {
					noSleep.disable()
					return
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

		return () => {
			generationRef.current++
			window.removeEventListener("pointerdown", acquire, true)
			window.removeEventListener("touchstart", acquire, true)
			document.removeEventListener("visibilitychange", onVisible)
			if (noSleep.isEnabled) noSleep.disable()
		}
	}, [enabled])

	return enabled && failed
}
