import type React from "react"

/**
 * Returns pointer and keyboard-click handlers for toolbar buttons.
 * `onPointerDown` prevents focus loss from the hidden mobile input, while
 * `onClick` handles keyboard/assistive activation (`e.detail === 0`) without
 * double-firing after a pointer press (`e.detail > 0`).
 */
export const activationHandlers = (
	action: () => void,
): Pick<
	React.DOMAttributes<HTMLButtonElement>,
	"onPointerDown" | "onClick"
> => ({
	onPointerDown: (e) => {
		e.preventDefault()
		action()
	},
	onClick: (e) => {
		if (e.detail === 0) action()
	},
})
