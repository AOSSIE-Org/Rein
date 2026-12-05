/**
 * macOS Accessibility permission check.
 *
 * CoreGraphics event posting (mouse, keyboard, touch) is silently ignored
 * without this permission, so it has to be queried explicitly.
 */
import koffi from "koffi"

const APP_SERVICES_PATH =
	"/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"

let _AXIsProcessTrusted: (() => boolean) | null = null

/** Returns null when the permission state cannot be determined. */
export function isAccessibilityTrusted(): boolean | null {
	try {
		_AXIsProcessTrusted ??= koffi
			.load(APP_SERVICES_PATH)
			.func("bool AXIsProcessTrusted()")
		return _AXIsProcessTrusted?.() ?? null
	} catch (err) {
		console.warn("[MacInput] Unable to check Accessibility permission:", err)
		return null
	}
}
