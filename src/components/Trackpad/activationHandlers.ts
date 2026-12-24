import type React from "react"

// Tracks active pointer IDs per button so a held key is only released when the
// last pointer lifts. Pointer capture is per-pointer, so without this a second
// finger on the same button would make the first finger's release end the hold
// early. A WeakMap keyed by the button element persists across re-renders and
// cleans up automatically when the element is removed.
const activePointers = new WeakMap<HTMLButtonElement, Set<number>>()

/**
 * Returns pointer and keyboard-click handlers for toolbar buttons.
 *
 * When `hold` is passed, the button holds while pressed: `onHold` fires on the
 * first pointer down and `onRelease` only when the last pointer lifts or
 * cancels (pointer capture keeps events flowing even if the finger slides off).
 * Otherwise the button taps once. `onClick` handles keyboard/assistive
 * activation (`e.detail === 0`) without double-firing after a pointer press.
 */
export const activationHandlers = (
	action: () => void,
	hold?: { onHold: () => void; onRelease: () => void },
): Pick<
	React.DOMAttributes<HTMLButtonElement>,
	"onPointerDown" | "onPointerUp" | "onPointerCancel" | "onClick"
> => {
	if (hold) {
		const release = (e: React.PointerEvent<HTMLButtonElement>) => {
			const pointers = activePointers.get(e.currentTarget)
			if (!pointers?.delete(e.pointerId)) return
			if (pointers.size === 0) {
				activePointers.delete(e.currentTarget)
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
				if (wasEmpty) hold.onHold()
			},
			onPointerUp: (e) => {
				e.preventDefault()
				release(e)
			},
			onPointerCancel: (e) => {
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
