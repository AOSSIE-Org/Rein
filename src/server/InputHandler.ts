/**
 * Cross-platform input event dispatcher and coordinator.
 *
 * Routes validated input messages to the appropriate platform-specific
 * injector, manages runtime configuration, applies input processing,
 * throttles high-frequency events, and provides a unified interface for
 * mouse, keyboard, touch, clipboard, and gesture interactions.
 */
import os from "node:os"
import { applyMotion } from "./drivers/utils.ts"
import {
	DEFAULT_SCREEN_HEIGHT,
	DEFAULT_SCREEN_WIDTH,
	MAX_TEXT_LENGTH,
	MAX_COMBO_KEYS,
	MAX_COORD,
	MAX_KEY_LENGTH,
	MAX_ZOOM_STEP,
	ZOOM_IDLE_RESET_MS,
	ZOOM_SCALE,
} from "./constants.ts"
import type {
	InputConfig,
	InputMessage,
	MouseMoveResult,
	PlatformInjector,
} from "./types.ts"

const VALID_BUTTONS = ["left", "right", "middle"] as const
type MouseButton = (typeof VALID_BUTTONS)[number]
type MoveBatch = {
	dx: number
	dy: number
	remainderX: bigint
	remainderY: bigint
}

export class InputHandler {
	private injector: PlatformInjector
	private destroyed = false
	private platform: "win32" | "linux" | "darwin" | "other"
	private lastMoveTime = Number.NEGATIVE_INFINITY
	private lastScrollTime = Number.NEGATIVE_INFINITY
	private pendingMove: MoveBatch | null = null
	private moveRemainderX = 0n
	private moveRemainderY = 0n
	private moveParityX = 0
	private moveParityY = 0
	private pendingScroll: { dx: number; dy: number } | null = null
	private moveTimer: ReturnType<typeof setTimeout> | null = null
	private scrollTimer: ReturnType<typeof setTimeout> | null = null
	private lastLsTime = 0
	private lastRsTime = 0
	private pendingLs: InputMessage | null = null
	private pendingRs: InputMessage | null = null
	private lsTimer: ReturnType<typeof setTimeout> | null = null
	private rsTimer: ReturnType<typeof setTimeout> | null = null
	private throttleMs: number
	private zoomRemainder = 0
	private lastZoomTime = 0
	private onError?: (errorType: string, message: string) => void
	private heldKeys = new Set<string>()
	private heldMouseButtons = new Set<MouseButton>()
	private heldGamepadButtons = new Set<string>()

	private config: InputConfig = {
		sensitivity: 1.0,
		invertScroll: false,
		acceleration: true,
		screenWidth: DEFAULT_SCREEN_WIDTH,
		screenHeight: DEFAULT_SCREEN_HEIGHT,
	}

	constructor(
		config: Partial<InputConfig> = {},
		throttleMs = 8,
		onError?: (errorType: string, message: string) => void,
	) {
		this.throttleMs = throttleMs
		this.config = { ...this.config, ...config }
		this.onError = onError

		const plat = os.platform()
		try {
			if (plat === "win32") {
				this.platform = "win32"
				const { WindowsInputInjector } = require("./drivers/windows")
				this.injector = new WindowsInputInjector(
					this.config,
				) as PlatformInjector
			} else if (plat === "linux") {
				this.platform = "linux"
				const { LinuxInputInjector } = require("./drivers/linux")
				this.injector = new LinuxInputInjector(this.config) as PlatformInjector
			} else if (plat === "darwin") {
				this.platform = "darwin"
				const { MacInputInjector } = require("./drivers/mac")
				this.injector = new MacInputInjector(this.config) as PlatformInjector
			} else {
				this.platform = "other"
				const msg = `Unsupported platform: ${plat}`
				console.warn(`[InputHandler] ${msg}`)
				this.injector = createStubInjector()
				if (this.onError) {
					this.onError("unsupported-platform", msg)
				}
			}
		} catch (e) {
			this.injector = createStubInjector()
			this.platform = "other"
			const errMsg = `Input injector initialization failed: ${e instanceof Error ? e.message : String(e)}`
			console.warn(e)
			if (this.onError) {
				this.onError("Input Device Error", errMsg)
			}
		}
	}

	updateConfig(config: Partial<InputConfig>): void {
		console.log("[InputHandler] Updating config:", config)
		this.config = { ...this.config, ...config }
		this.injector.updateConfig(config)
		clearInputInjectorProbeCache()
	}

	setThrottleMs(ms: number): void {
		this.throttleMs = ms
	}

	async handleMessage(msg: InputMessage): Promise<void> {
		if (this.destroyed) return
		this.sanitizeMessage(msg)

		if (msg.type === "gamepad-axis") {
			if (this.throttleAxis(msg)) return
		}

		try {
			this.dispatch(msg)
		} catch (err: unknown) {
			const errMsg = err instanceof Error ? err.message : String(err)
			console.error(`[InputHandler] Error handling ${msg.type} event:`, errMsg)
			// Safety: release mouse button if a click-down throws
			if (msg.type === "click" && msg.press && isValidButton(msg.button)) {
				try {
					this.injector.injectMouseButton(msg.button, false)
					this.heldMouseButtons.delete(msg.button)
				} catch (cleanupErr) {
					console.error(
						"[InputHandler] Cleanup after click failure:",
						cleanupErr,
					)
				}
			}
		}
	}

	destroy(): void {
		if (this.destroyed) return
		this.destroyed = true

		for (const key of this.heldKeys) {
			try {
				this.injector.injectKey(key, "RELEASE")
			} catch (err) {
				console.error("[InputHandler] Failed to release held key:", err)
			}
		}
		this.heldKeys.clear()

		for (const button of this.heldMouseButtons) {
			try {
				this.injector.injectMouseButton(button, false)
			} catch (err) {
				console.error(
					"[InputHandler] Failed to release held mouse button:",
					err,
				)
			}
		}
		this.heldMouseButtons.clear()

		for (const button of this.heldGamepadButtons) {
			try {
				this.injector.injectGamepadButton(button, false)
			} catch (err) {
				console.error(
					"[InputHandler] Failed to release held gamepad button:",
					err,
				)
			}
		}
		this.heldGamepadButtons.clear()

		clearTimeout(this.moveTimer ?? undefined)
		clearTimeout(this.scrollTimer ?? undefined)
		clearTimeout(this.lsTimer ?? undefined)
		clearTimeout(this.rsTimer ?? undefined)
		this.moveTimer = null
		this.pendingMove = null
		this.scrollTimer = null
		this.pendingScroll = null
		this.lsTimer = null
		this.rsTimer = null
		this.injector.destroy()
		console.log("[InputHandler] Destroyed")
	}

	private sanitizeMessage(msg: InputMessage): void {
		if (typeof msg.text === "string" && msg.text.length > MAX_TEXT_LENGTH) {
			msg.text = msg.text.substring(0, MAX_TEXT_LENGTH)
		}
		msg.dx = clampFinite(msg.dx, -MAX_COORD, MAX_COORD)
		msg.dy = clampFinite(msg.dy, -MAX_COORD, MAX_COORD)
		msg.delta = clampFinite(msg.delta, -MAX_COORD, MAX_COORD)
		if (typeof msg.ax === "number" && Number.isFinite(msg.ax))
			msg.ax = clampFinite(msg.ax, -1, 1)
		if (typeof msg.ay === "number" && Number.isFinite(msg.ay))
			msg.ay = clampFinite(msg.ay, -1, 1)
		// Clamp normalised absolute coordinates to [0, 1]
		if (msg.type === "absoluteClick") {
			msg.x = clampFinite(msg.x, 0, 1)
			msg.y = clampFinite(msg.y, 0, 1)
		}
	}

	private handleMove(dx: number, dy: number): void {
		if (dx === 0 && dy === 0) return
		// Acceleration is nonlinear, so scale each event before batching.
		const motion = applyMotion(dx, dy, this.config)
		if (!Number.isFinite(motion.ax) || !Number.isFinite(motion.ay)) return

		// Advance the exact target per event. A flush only commits the resulting
		// integer displacement and the new fractional carry.
		const pending = this.pendingMove
		const pendingX = pending?.dx ?? 0
		const pendingY = pending?.dy ?? 0
		const x = advanceMovement(
			motion.ax,
			pending?.remainderX ?? this.moveRemainderX,
			this.moveParityX + pendingX,
		)
		const y = advanceMovement(
			motion.ay,
			pending?.remainderY ?? this.moveRemainderY,
			this.moveParityY + pendingY,
		)
		const batch: MoveBatch = {
			dx: pendingX + x.step,
			dy: pendingY + y.step,
			remainderX: x.remainder,
			remainderY: y.remainder,
		}
		// Reject only the new vector if the rounded batch exceeds one native call.
		if (!fitsNativeMovement(batch.dx) || !fitsNativeMovement(batch.dy)) return

		// Include arrivals even if the timer is due but hasn't run yet.
		this.pendingMove = batch
		if (pending) return
		const remaining = this.throttleMs - (Date.now() - this.lastMoveTime)
		if (remaining <= 0) this.flushMove()
		else this.moveTimer = setTimeout(() => this.flushMove(), remaining)
	}

	private resetMovementOrigin(resetX = true, resetY = true): void {
		if (resetX) {
			this.moveParityX = 0
			this.moveRemainderX = 0n
		}
		if (resetY) {
			this.moveParityY = 0
			this.moveRemainderY = 0n
		}
	}

	private flushMove(): boolean {
		if (!this.pendingMove) return true
		if (this.moveTimer) clearTimeout(this.moveTimer)
		this.moveTimer = null
		const { dx, dy, remainderX, remainderY } = this.pendingMove
		this.pendingMove = null

		// A cancelled batch leaves both the whole position and the carry unchanged.
		if (
			dx === 0 &&
			dy === 0 &&
			remainderX === this.moveRemainderX &&
			remainderY === this.moveRemainderY
		)
			return true

		// Consume a failed batch once. Only advance axes the driver confirmed.
		let result: MouseMoveResult = "ok"
		try {
			if (dx !== 0 || dy !== 0) result = this.injector.injectMouseMove(dx, dy)
		} catch (err) {
			console.error("[InputHandler] Failed to inject movement:", err)
			return false
		}
		this.lastMoveTime = Date.now()
		if (typeof result === "object") {
			// The next sync may still deliver these writes. Never retry them.
			this.resetMovementOrigin(result.unsyncedX, result.unsyncedY)
			return false
		}
		this.moveParityX = (this.moveParityX + dx) & 1
		this.moveRemainderX = remainderX
		if (result === "x-only") return false
		this.moveParityY = (this.moveParityY + dy) & 1
		this.moveRemainderY = remainderY
		return true
	}

	private handleScroll(dx: number, dy: number): void {
		const pending = this.pendingScroll
		if (pending) {
			// Keep the original per-call limit without clipping a sum or letting
			// a new window overtake a timer waiting in the event loop.
			if (
				Date.now() - this.lastScrollTime < this.throttleMs &&
				Math.abs(pending.dx + dx) <= MAX_COORD &&
				Math.abs(pending.dy + dy) <= MAX_COORD
			) {
				pending.dx += dx
				pending.dy += dy
				return
			}
			this.flushScroll()
		}
		this.pendingScroll = { dx, dy }
		const remaining = this.throttleMs - (Date.now() - this.lastScrollTime)
		if (remaining <= 0) this.flushScroll()
		else this.scrollTimer = setTimeout(() => this.flushScroll(), remaining)
	}

	private flushScroll(): void {
		if (!this.pendingScroll) return
		if (this.scrollTimer) clearTimeout(this.scrollTimer)
		this.scrollTimer = null
		const { dx, dy } = this.pendingScroll
		this.pendingScroll = null
		this.lastScrollTime = Date.now()
		try {
			this.injector.injectMouseWheel(dx, dy)
		} catch (err) {
			console.error("[InputHandler] Failed to inject scroll:", err)
		}
	}

	private throttleAxis(msg: InputMessage): boolean {
		if (
			msg.type !== "gamepad-axis" ||
			(msg.axis !== "ls" && msg.axis !== "rs")
		) {
			return false
		}
		const now = Date.now()
		const isLs = msg.axis === "ls"
		const lastKey = isLs ? "lastLsTime" : "lastRsTime"
		const pendingKey = isLs ? "pendingLs" : "pendingRs"
		const timerKey = isLs ? "lsTimer" : "rsTimer"

		// Neutral (0, 0) dispatches immediately and cancels pending timer
		if (msg.ax === 0 && msg.ay === 0) {
			if (this[timerKey]) {
				clearTimeout(this[timerKey])
				this[timerKey] = null
			}
			this[pendingKey] = null
			this[lastKey] = now
			return false
		}

		if (now - this[lastKey] < this.throttleMs) {
			this[pendingKey] = msg
			if (!this[timerKey]) {
				this[timerKey] = setTimeout(() => {
					this[timerKey] = null
					const pending = this[pendingKey]
					if (pending) {
						this[pendingKey] = null
						this.handleMessage(pending).catch((err) =>
							console.error(
								`[InputHandler] Error flushing pending gamepad-axis (${isLs ? "ls" : "rs"}):`,
								err,
							),
						)
					}
				}, this.throttleMs)
			}
			return true
		}

		this[lastKey] = now
		return false
	}

	/**
	 * Convert a pinch delta (change in finger distance, in px) into whole
	 * Ctrl+wheel steps, carrying the fractional remainder over to the next event.
	 *
	 * Without the carry, every event below the rounding threshold was dropped, so
	 * a slow pinch never zoomed. The remainder is reset when the pinch changes
	 * direction or after a pause, so a new gesture never starts from leftovers.
	 *
	 * @returns The wheel amount to inject (negative zooms in), or 0.
	 */
	private accumulateZoom(delta: number): number {
		const now = Date.now()
		const step =
			Math.sign(delta) * Math.min(Math.abs(delta) * ZOOM_SCALE, MAX_ZOOM_STEP)
		if (
			now - this.lastZoomTime > ZOOM_IDLE_RESET_MS ||
			Math.sign(step) !== Math.sign(this.zoomRemainder)
		) {
			this.zoomRemainder = 0
		}
		this.lastZoomTime = now
		this.zoomRemainder += step
		const whole = Math.trunc(this.zoomRemainder)
		this.zoomRemainder -= whole
		// Positive delta (fingers apart) zooms in, which is a negative wheel amount.
		return whole === 0 ? 0 : -whole
	}

	private dispatch(msg: InputMessage): void {
		switch (msg.type) {
			case "move": {
				this.handleMove(msg.dx ?? 0, msg.dy ?? 0)
				break
			}

			case "click":
			case "absoluteClick": {
				if (!isValidButton(msg.button)) break
				if (typeof msg.press !== "boolean") break
				// Skip a press at a stale position, but never strand a held button.
				const moveComplete = this.flushMove()
				if (msg.type === "absoluteClick") {
					try {
						this.injector.injectMouseAbsolute(
							msg.x * this.config.screenWidth,
							msg.y * this.config.screenHeight,
						)
						this.resetMovementOrigin()
					} catch (err) {
						console.error("[InputHandler] Failed to position cursor:", err)
						if (msg.press) break
					}
				} else if (!moveComplete && msg.press) break
				if (msg.press) this.heldMouseButtons.add(msg.button)
				this.injector.injectMouseButton(msg.button, msg.press)
				if (!msg.press) this.heldMouseButtons.delete(msg.button)
				break
			}

			case "scroll": {
				this.handleScroll(msg.dx ?? 0, msg.dy ?? 0)
				break
			}

			case "zoom": {
				if (!Number.isFinite(msg.delta) || msg.delta === 0) break
				const amount = this.accumulateZoom(msg.delta ?? 0)
				if (amount !== 0) {
					// The drivers apply invertScroll inside injectMouseWheel. That is a
					// scroll preference and must not flip the pinch direction, so cancel it.
					const wheel = this.config.invertScroll ? -amount : amount
					this.injector.injectKey("control", "HOLD")
					try {
						this.injector.injectMouseWheel(0, wheel)
					} finally {
						try {
							this.injector.injectKey("control", "RELEASE")
						} catch (releaseErr) {
							console.error(
								"[InputHandler] Failed to release control key after zoom:",
								releaseErr,
							)
						}
					}
				}
				break
			}

			case "copy": {
				this.injector.injectCombo(
					this.platform === "darwin" ? ["meta", "c"] : ["control", "c"],
				)
				break
			}

			case "paste": {
				this.injector.injectCombo(
					this.platform === "darwin" ? ["meta", "v"] : ["control", "v"],
				)
				break
			}

			case "key": {
				if (
					!msg.key ||
					typeof msg.key !== "string" ||
					msg.key.length > MAX_KEY_LENGTH ||
					msg.key.toLowerCase() === "unidentified" ||
					msg.key.toLowerCase() === "process"
				)
					break
				const key =
					msg.key === " " || msg.key.toLowerCase() === "space"
						? "space"
						: msg.key
				if (msg.pos === "HOLD") this.heldKeys.add(key)
				this.injector.injectKey(key, msg.pos ?? "")
				if (msg.pos === "RELEASE") this.heldKeys.delete(key)
				break
			}

			case "combo": {
				if (
					!Array.isArray(msg.keys) ||
					msg.keys.length === 0 ||
					msg.keys.length > MAX_COMBO_KEYS
				)
					break
				const validKeys = msg.keys.filter(
					(k): k is string =>
						typeof k === "string" && k.length > 0 && k.length <= MAX_KEY_LENGTH,
				)
				if (validKeys.length === 0) {
					console.error("[InputHandler] No valid keys in combo")
					break
				}
				this.injector.injectCombo(validKeys)
				console.log(`[InputHandler] Combo executed: ${validKeys.join("+")}`)
				break
			}

			case "text": {
				if (
					!msg.text ||
					typeof msg.text !== "string" ||
					msg.text.length > MAX_TEXT_LENGTH
				)
					break
				this.injector.injectText(msg.text)
				break
			}

			case "touch": {
				if (!Array.isArray(msg.contacts) || msg.contacts.length === 0) break
				const valid = msg.contacts
					.filter(
						(c) =>
							c !== null &&
							typeof c === "object" &&
							typeof c.id === "number" &&
							Number.isSafeInteger(c.id) &&
							c.id >= 0 &&
							typeof c.x === "number" &&
							Number.isFinite(c.x) &&
							typeof c.y === "number" &&
							Number.isFinite(c.y) &&
							(c.state === "down" || c.state === "move" || c.state === "up"),
					)
					.map((c) => ({
						...c,
						x: clampFinite(c.x, 0, MAX_COORD),
						y: clampFinite(c.y, 0, MAX_COORD),
					}))
				if (valid.length > 0) this.injector.injectTouch(valid)
				break
			}

			case "gamepad": {
				if (!msg.button || typeof msg.button !== "string") break
				if (typeof msg.press !== "boolean") break
				if (msg.press) this.heldGamepadButtons.add(msg.button)
				this.injector.injectGamepadButton(msg.button, msg.press)
				if (!msg.press) this.heldGamepadButtons.delete(msg.button)
				break
			}

			case "gamepad-axis": {
				if (msg.axis !== "ls" && msg.axis !== "rs") break
				if (
					typeof msg.ax !== "number" ||
					!Number.isFinite(msg.ax) ||
					typeof msg.ay !== "number" ||
					!Number.isFinite(msg.ay)
				)
					break
				this.injector.injectGamepadAxis(msg.axis, msg.ax, msg.ay)
				break
			}

			default:
				console.warn(
					`[InputHandler] Unknown message type: ${(msg as { type?: unknown }).type}`,
				)
		}
	}
}

// Both drivers use signed 32-bit deltas. Check after resolving ties.
function fitsNativeMovement(value: number): boolean {
	return (
		Number.isInteger(value) && value >= -0x8000_0000 && value <= 0x7fff_ffff
	)
}

const MOVE_UNIT = 1n << 1074n
const HALF_UNIT = MOVE_UNIT >> 1n
const NEGATIVE_HALF_UNIT = -HALF_UNIT

// All binary64 fractions are integer multiples of 2^-1074. Scaling by
// powers of two is exact. Split the shift so neither product can overflow.
function fractionUnits(fraction: number): bigint {
	const scaled = fraction * 2 ** 128
	if (Number.isInteger(scaled)) return BigInt(scaled) << 946n
	// A non-integer has magnitude below 2^52, so the product is below 2^998.
	return BigInt(scaled * 2 ** 946)
}

// Only the parity of the cumulative integer position matters at a tie.
function advanceMovement(
	motion: number,
	carry: bigint,
	positionParity: number,
): { step: number; remainder: bigint } {
	const whole = Math.trunc(motion)
	if (motion === 0 || (motion === whole && carry === 0n))
		return { step: whole, remainder: carry }
	const remainder =
		motion === whole ? carry : carry + fractionUnits(motion - whole)
	const odd = (positionParity + whole) % 2 !== 0
	if (remainder > HALF_UNIT || (remainder === HALF_UNIT && odd))
		return { step: whole + 1, remainder: remainder - MOVE_UNIT }
	if (
		remainder < NEGATIVE_HALF_UNIT ||
		(remainder === NEGATIVE_HALF_UNIT && odd)
	)
		return { step: whole - 1, remainder: remainder + MOVE_UNIT }
	return { step: whole, remainder }
}

function clampFinite(value: unknown, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0
	return Math.max(min, Math.min(max, value))
}

function isValidButton(button: unknown): button is MouseButton {
	return (
		typeof button === "string" &&
		(VALID_BUTTONS as readonly string[]).includes(button)
	)
}

function createStubInjector(): PlatformInjector {
	const warn = (method: string) =>
		console.warn(`[InputHandler] ${method} called on unsupported platform`)
	return {
		updateConfig: () => {},
		injectMouseMove: () => {
			throw new Error("Mouse movement unavailable on unsupported platform")
		},
		injectMouseAbsolute: () => warn("injectMouseAbsolute"),
		injectMouseButton: () => warn("injectMouseButton"),
		injectMouseWheel: () => warn("injectMouseWheel"),
		injectKey: () => warn("injectKey"),
		injectCombo: () => warn("injectCombo"),
		injectText: () => warn("injectText"),
		injectTouch: () => warn("injectTouch"),
		injectGamepadButton: () => warn("injectGamepadButton"),
		injectGamepadAxis: () => warn("injectGamepadAxis"),
		destroy: () => {},
	}
}

export interface GamepadHealth {
	ok: boolean
	error?: string
}

export interface InputProbeResult {
	ok: boolean
	error?: string
	gamepad?: GamepadHealth
}

let lastProbeResult: InputProbeResult | null = null
let lastProbeTime = 0
const PROBE_CACHE_TTL_MS = 10_000

export function clearInputInjectorProbeCache(): void {
	lastProbeResult = null
	lastProbeTime = 0
}

/**
 * Reports whether the injector's virtual gamepad came up. The gamepad is
 * optional, so this is reported separately and never fails the input probe.
 * Returns undefined when the injector has no gamepad support to report on.
 */
export function describeGamepadHealth(
	plat: string,
	injector: PlatformInjector,
): GamepadHealth | undefined {
	if (typeof injector.isGamepadAvailable !== "function") return undefined
	if (injector.isGamepadAvailable()) return { ok: true }
	if (plat === "win32") {
		return {
			ok: false,
			error:
				"Virtual gamepad is unavailable. Install the ViGEmBus driver and restart Rein.",
		}
	}
	if (plat === "linux") {
		return {
			ok: false,
			error:
				"Virtual gamepad is unavailable. Check access to /dev/uinput and see the server log for details.",
		}
	}
	return {
		ok: false,
		error: "Virtual gamepad is unavailable. See the server log for details.",
	}
}

/**
 * Probes whether the host environment can successfully create virtual input devices.
 * Results are cached for 10 seconds to avoid device churn on Linux (/dev/uinput).
 */
export function probeInputInjector(forceRefresh = false): InputProbeResult {
	const now = Date.now()
	if (
		!forceRefresh &&
		lastProbeResult &&
		now - lastProbeTime < PROBE_CACHE_TTL_MS
	) {
		return lastProbeResult
	}

	const plat = os.platform()
	try {
		let result: InputProbeResult
		if (plat === "win32") {
			const { WindowsInputInjector } = require("./drivers/windows")
			const injector = new WindowsInputInjector()
			// Read before destroy(): destroying marks the gamepad unavailable.
			const gamepad = describeGamepadHealth(plat, injector)
			injector.destroy?.()
			result = { ok: true, gamepad }
		} else if (plat === "linux") {
			const { LinuxInputInjector } = require("./drivers/linux")
			const injector = new LinuxInputInjector()
			// Read before destroy(): destroying clears the gamepad.
			const gamepad = describeGamepadHealth(plat, injector)
			injector.destroy?.()
			result = { ok: true, gamepad }
		} else if (plat === "darwin") {
			const { MacInputInjector } = require("./drivers/mac")
			const injector = new MacInputInjector()
			injector.destroy?.()
			result = { ok: true }
		} else {
			result = { ok: false, error: `Unsupported platform: ${plat}` }
		}
		lastProbeResult = result
		lastProbeTime = now
		return result
	} catch (e) {
		const result = {
			ok: false,
			error: e instanceof Error ? e.message : String(e),
		}
		lastProbeResult = result
		lastProbeTime = now
		return result
	}
}
