import type React from "react"

export const KEY_REPEAT_DELAY_MS = 400
export const KEY_REPEAT_INTERVAL_MS = 50

interface RepeatState {
	element: HTMLButtonElement
	delayTimer: ReturnType<typeof setTimeout> | null
	repeatTimer: ReturnType<typeof setInterval> | null
	onRelease: () => void
}

const activePointers = new WeakMap<HTMLButtonElement, Set<number>>()
const activeRepeatStates = new Map<HTMLButtonElement, RepeatState>()

function clearRepeatState(state: RepeatState): void {
	if (state.delayTimer !== null) clearTimeout(state.delayTimer)
	if (state.repeatTimer !== null) clearInterval(state.repeatTimer)
	state.delayTimer = null
	state.repeatTimer = null
	activeRepeatStates.delete(state.element)
	activePointers.delete(state.element)
}

export function stopAllActivationRepeats(): void {
	for (const state of [...activeRepeatStates.values()]) {
		clearRepeatState(state)
		state.onRelease()
	}
}

/**
 * Returns pointer and keyboard-click handlers for toolbar buttons.
 *
 * Repeat holds keep one timer per button while one or more pointers are pressed.
 * Releasing the last pointer, cancellation, or capture loss sends exactly one
 * RELEASE. `onClick` is preserved for keyboard and assistive activation.
 */
export const activationHandlers = (
	action: () => void,
	hold?: {
		onHold: () => void
		onRelease: () => void
		repeat?: boolean
	},
): Pick<
	React.DOMAttributes<HTMLButtonElement>,
	| "onPointerDown"
	| "onPointerUp"
	| "onPointerCancel"
	| "onLostPointerCapture"
	| "onClick"
> => {
	if (hold) {
		const release = (e: React.PointerEvent<HTMLButtonElement>) => {
			const pointers = activePointers.get(e.currentTarget)
			if (!pointers?.delete(e.pointerId)) return
			if (pointers.size === 0) {
				activePointers.delete(e.currentTarget)
				const repeatState = activeRepeatStates.get(e.currentTarget)
				if (repeatState) {
					clearRepeatState(repeatState)
				}
				hold.onRelease()
			}
		}

		return {
			onPointerDown: (e) => {
				e.preventDefault()
				e.currentTarget.setPointerCapture(e.pointerId)
				let pointers = activePointers.get(e.currentTarget)
				if (!pointers) {
					pointers = new Set()
					activePointers.set(e.currentTarget, pointers)
				}
				const wasEmpty = pointers.size === 0
				pointers.add(e.pointerId)
				if (!wasEmpty) return

				hold.onHold()
				if (hold.repeat) {
					const state: RepeatState = {
						element: e.currentTarget,
						delayTimer: null,
						repeatTimer: null,
						onRelease: hold.onRelease,
					}
					activeRepeatStates.set(e.currentTarget, state)
					state.delayTimer = setTimeout(() => {
						state.delayTimer = null
						state.repeatTimer = setInterval(hold.onHold, KEY_REPEAT_INTERVAL_MS)
					}, KEY_REPEAT_DELAY_MS)
				}
			},
			onPointerUp: (e) => {
				e.preventDefault()
				release(e)
			},
			onPointerCancel: (e) => {
				release(e)
			},
			onLostPointerCapture: (e) => {
				release(e)
			},
			onClick: (e) => {
				if (e.detail === 0) action()
			},
		}
	}
	return {
		onPointerDown: (e) => {
			e.preventDefault()
			action()
		},
		onClick: (e) => {
			if (e.detail === 0) action()
		},
	}
}
