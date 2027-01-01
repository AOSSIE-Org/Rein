/**
 * Windows input injection backend using the Win32 SendInput API.
 *
 * Provides mouse, keyboard, and touch input injection on Windows,
 * handling native mouse events directly while delegating keyboard
 * and touch functionality to platform-specific modules.
 */
import {
	sendInput,
	INPUT_MOUSE,
	MOUSEEVENTF_MOVE,
	MOUSEEVENTF_ABSOLUTE,
	MOUSEEVENTF_LEFTDOWN,
	MOUSEEVENTF_LEFTUP,
	MOUSEEVENTF_RIGHTDOWN,
	MOUSEEVENTF_RIGHTUP,
	MOUSEEVENTF_MIDDLEDOWN,
	MOUSEEVENTF_MIDDLEUP,
	MOUSEEVENTF_WHEEL,
	MOUSEEVENTF_HWHEEL,
	type WindowsInput,
} from "@imxade/inject/windows"
import { WHEEL_DELTA, MOUSEEVENTF_VIRTUALDESK } from "./constants.ts"
import {
	getActiveDisplayState,
	loadServerConfig,
	resolveDisplayConfig,
} from "../../../utils/configHelper.ts"
import { DEFAULT_CONFIG } from "../../constants.ts"
import type { InputConfig, TouchContact } from "../../types.ts"
import { WindowsKeyboard } from "./keyboard.ts"
import { WindowsTouch } from "./touch.ts"
import { WindowsGamepad } from "./gamepad.ts"
import {
	getMonitorBounds,
	getVirtualDesktopBounds,
	mapDisplayCoordsToVirtualDesktop,
} from "./virtualDesktop.ts"

if (process.platform !== "win32") {
	throw new Error("WindowsInputInjector can only be used on Windows")
}

export class WindowsInputInjector {
	private keyboard: WindowsKeyboard
	private touch: WindowsTouch
	private gamepad: WindowsGamepad
	private config: InputConfig

	constructor(config: Partial<InputConfig> = {}) {
		this.config = { ...DEFAULT_CONFIG, ...config }
		this.keyboard = new WindowsKeyboard()
		this.touch = new WindowsTouch()
		this.gamepad = new WindowsGamepad()
	}

	updateConfig(config: Partial<InputConfig>): void {
		this.config = { ...this.config, ...config }
	}

	// ---- Mouse ----
	injectMouseMove(dx: number, dy: number): void {
		if (dx === 0 && dy === 0) return
		sendInput([
			{
				type: INPUT_MOUSE,
				u: {
					mi: {
						dx: Math.round(dx),
						dy: Math.round(dy),
						mouseData: 0,
						dwFlags: MOUSEEVENTF_MOVE,
					},
				},
			},
		])
	}

	/**
	 * Resolves whether extended workspace mode is active and which monitor index is targeted.
	 */
	private getTargetDisplayState(): {
		isExtended: boolean
		monitorIndex: number
	} {
		const cfg = this.config as {
			displayMode?: string
			monitorIndex?: number
		}
		if (cfg.displayMode !== undefined) {
			const isExt = cfg.displayMode === "extended"
			const idx =
				typeof cfg.monitorIndex === "number" ? cfg.monitorIndex : isExt ? 1 : 0
			return { isExtended: isExt, monitorIndex: idx }
		}
		if (typeof cfg.monitorIndex === "number") {
			return {
				isExtended: cfg.monitorIndex > 0,
				monitorIndex: cfg.monitorIndex,
			}
		}
		const active = getActiveDisplayState()
		if (active) {
			return {
				isExtended:
					active.displayMode === "extended" || active.monitorIndex > 0,
				monitorIndex: active.monitorIndex,
			}
		}
		try {
			const { displayMode, monitorIndex } = resolveDisplayConfig(
				loadServerConfig(),
			)
			return {
				isExtended: displayMode === "extended" || monitorIndex > 0,
				monitorIndex,
			}
		} catch {
			return { isExtended: false, monitorIndex: 0 }
		}
	}

	// Teleports the cursor to an absolute screen position.
	// Win32 absolute coords are in the [0, 65535] space. When targeting extended
	// or secondary displays, coordinates must be mapped across the virtual
	// desktop using MOUSEEVENTF_VIRTUALDESK.
	injectMouseAbsolute(x: number, y: number): void {
		const { isExtended, monitorIndex } = this.getTargetDisplayState()
		let absX: number
		let absY: number

		if (isExtended) {
			const monitor = getMonitorBounds(monitorIndex)
			const virtualDesktop = getVirtualDesktopBounds()
			if (monitor && virtualDesktop) {
				;({ absX, absY } = mapDisplayCoordsToVirtualDesktop(
					x,
					y,
					this.config.screenWidth,
					this.config.screenHeight,
					monitor,
					virtualDesktop,
				))
			} else {
				absX = Math.round(
					((this.config.screenWidth + x) / (this.config.screenWidth * 2)) *
						65535,
				)
				absY = Math.round((y / this.config.screenHeight) * 65535)
			}
		} else {
			absX = Math.round((x / this.config.screenWidth) * 65535)
			absY = Math.round((y / this.config.screenHeight) * 65535)
		}

		const dwFlags =
			MOUSEEVENTF_MOVE |
			MOUSEEVENTF_ABSOLUTE |
			(isExtended ? MOUSEEVENTF_VIRTUALDESK : 0)

		sendInput([
			{
				type: INPUT_MOUSE,
				u: {
					mi: {
						dx: absX,
						dy: absY,
						mouseData: 0,
						dwFlags,
					},
				},
			},
		])
	}

	injectMouseButton(
		button: "left" | "right" | "middle",
		isDown: boolean,
	): void {
		const flagMap = {
			left: [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP],
			right: [MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP],
			middle: [MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP],
		} as const

		sendInput([
			{
				type: INPUT_MOUSE,
				u: {
					mi: {
						dx: 0,
						dy: 0,
						mouseData: 0,
						dwFlags: flagMap[button][isDown ? 0 : 1],
					},
				},
			},
		])
	}

	injectMouseWheel(dx: number, dy: number): void {
		const inputs: WindowsInput[] = []

		if (dy !== 0) {
			const scrollAmount = this.config.invertScroll ? -dy : dy
			inputs.push({
				type: INPUT_MOUSE,
				u: {
					mi: {
						dx: 0,
						dy: 0,
						mouseData: Math.round(scrollAmount * WHEEL_DELTA),
						dwFlags: MOUSEEVENTF_WHEEL,
					},
				},
			})
		}

		if (dx !== 0) {
			inputs.push({
				type: INPUT_MOUSE,
				u: {
					mi: {
						dx: 0,
						dy: 0,
						mouseData: Math.round(
							(this.config.invertScroll ? dx : -dx) * WHEEL_DELTA,
						),
						dwFlags: MOUSEEVENTF_HWHEEL,
					},
				},
			})
		}

		if (inputs.length > 0) {
			sendInput(inputs)
		}
	}

	// Keyboard
	injectKey(key: string, pos?: string): void {
		this.keyboard.injectKey(key, pos ?? "")
	}

	injectCombo(keys: string[]): void {
		this.keyboard.injectCombo(keys)
	}

	injectText(text: string): void {
		this.keyboard.injectText(text)
	}

	// Touch
	injectTouch(contacts: TouchContact[]): void {
		this.touch.injectTouch(contacts)
	}

	// Gamepad
	injectGamepadButton(button: string, isDown: boolean): void {
		this.gamepad.injectGamepadButton(button, isDown)
	}

	injectGamepadAxis(axis: "ls" | "rs", ax: number, ay: number): void {
		this.gamepad.injectGamepadAxis(axis, ax, ay)
	}

	isGamepadAvailable(): boolean {
		return this.gamepad.isAvailable()
	}

	// Cleanup
	destroy(): void {
		this.touch.destroy()
		this.gamepad.destroy()
	}
}
