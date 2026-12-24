import type React from "react"

/**
 * Returns pointer and keyboard-click handlers for toolbar buttons.
 * When `hold` is passed, the button holds while pressed: `onHold` fires on
 * pointer-down and `onRelease` on pointer-up/cancel, with pointer capture so
 * the release fires even if the finger slides off. Otherwise it taps once.
 */
export const activationHandlers = (
	action: () => void,
	hold?: { onHold: () => void; onRelease: () => void },
): Pick<
	React.DOMAttributes<HTMLButtonElement>,
	"onPointerDown" | "onPointerUp" | "onPointerCancel" | "onClick"
> => {
	if (hold) {
		return {
			onPointerDown: (e) => {
				e.preventDefault()
				e.currentTarget.setPointerCapture(e.pointerId)
				hold.onHold()
			},
			onPointerUp: (e) => {
				e.preventDefault()
				hold.onRelease()
			},
			onPointerCancel: () => {
				hold.onRelease()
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