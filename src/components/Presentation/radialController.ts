export type DiscreteSlotId = "east" | "west"

export type ArcFsmState = "IDLE" | "ARC_PRESSED"

export type DiscreteAction<TIcon = unknown> = {
	id: string
	label: string
	icon?: TIcon
	trigger: () => void
}

export type ArcSlotMap<TIcon = unknown> = {
	east: DiscreteAction<TIcon> | null
	west: DiscreteAction<TIcon> | null
}

export interface RadialControllerConfig {
	holdDelayMs: number
	repeatIntervalMs: number
	centerZoneRatio: number
	hapticMs: number
}

export const RADIAL_DEFAULTS: RadialControllerConfig = {
	holdDelayMs: 300,
	repeatIntervalMs: 200,
	centerZoneRatio: 0.56,
	hapticMs: 50,
}

export interface RadialMetrics {
	centerX: number
	centerY: number
	widgetRadius: number
}

export interface RadialPointerInput {
	pointerId: number
	clientX: number
	clientY: number
}

export interface ArcViewState {
	state: ArcFsmState
	activeSlot: DiscreteSlotId | null
}

export interface RadialControllerOptions<TIcon = unknown> {
	getSlots: () => ArcSlotMap<TIcon>
	getMetrics: () => RadialMetrics
	onStateChange: (view: ArcViewState) => void
	config?: Partial<RadialControllerConfig>
	vibrate?: (ms: number) => void
}

export function hitTestArc(
	dx: number,
	dy: number,
	widgetRadius: number,
	centerZoneRatio: number = RADIAL_DEFAULTS.centerZoneRatio,
): DiscreteSlotId | null {
	if (widgetRadius <= 0) return null
	const r = Math.hypot(dx, dy) / widgetRadius
	if (r <= centerZoneRatio || r > 1) return null
	return Math.cos(Math.atan2(dy, dx)) >= 0 ? "east" : "west"
}

function defaultVibrate(ms: number): void {
	if (
		typeof navigator !== "undefined" &&
		typeof navigator.vibrate === "function"
	) {
		try {
			navigator.vibrate(ms)
		} catch {
			// Ignore blocked or unsupported vibration calls
		}
	}
}

export interface RadialController {
	handlePointerDown: (e: RadialPointerInput) => boolean
	handlePointerUp: (e: RadialPointerInput) => void
	handlePointerCancel: (e: RadialPointerInput) => void
	getState: () => ArcViewState
	destroy: () => void
}

export function createRadialController<TIcon = unknown>(
	options: RadialControllerOptions<TIcon>,
): RadialController {
	const cfg: RadialControllerConfig = {
		...RADIAL_DEFAULTS,
		...options.config,
	}
	const vibrate = options.vibrate ?? defaultVibrate

	let state: ArcFsmState = "IDLE"
	let activeSlot: DiscreteSlotId | null = null
	let activePointerId: number | null = null
	let repeatDelayTimer: ReturnType<typeof setTimeout> | null = null
	let repeatIntervalTimer: ReturnType<typeof setInterval> | null = null

	const emitState = (
		nextState: ArcFsmState,
		nextSlot: DiscreteSlotId | null,
	) => {
		if (state === nextState && activeSlot === nextSlot) return
		state = nextState
		activeSlot = nextSlot
		options.onStateChange({ state, activeSlot })
	}

	const clearTimers = () => {
		if (repeatDelayTimer !== null) {
			clearTimeout(repeatDelayTimer)
			repeatDelayTimer = null
		}
		if (repeatIntervalTimer !== null) {
			clearInterval(repeatIntervalTimer)
			repeatIntervalTimer = null
		}
	}

	const finishPointer = (pointerId: number) => {
		if (activePointerId === null || pointerId !== activePointerId) return
		clearTimers()
		activePointerId = null
		emitState("IDLE", null)
	}

	const handlePointerDown = (e: RadialPointerInput): boolean => {
		if (activePointerId !== null) return false

		const metrics = options.getMetrics()
		const slot = hitTestArc(
			e.clientX - metrics.centerX,
			e.clientY - metrics.centerY,
			metrics.widgetRadius,
			cfg.centerZoneRatio,
		)
		if (!slot) return false

		const action = options.getSlots()[slot]
		if (!action) return false

		activePointerId = e.pointerId
		emitState("ARC_PRESSED", slot)
		vibrate(cfg.hapticMs)
		action.trigger()

		repeatDelayTimer = setTimeout(() => {
			repeatDelayTimer = null
			if (state !== "ARC_PRESSED" || activeSlot !== slot) return
			vibrate(cfg.hapticMs)
			options.getSlots()[slot]?.trigger()
			repeatIntervalTimer = setInterval(() => {
				if (state !== "ARC_PRESSED" || activeSlot !== slot) {
					clearTimers()
					return
				}
				vibrate(cfg.hapticMs)
				options.getSlots()[slot]?.trigger()
			}, cfg.repeatIntervalMs)
		}, cfg.holdDelayMs)

		return true
	}

	return {
		handlePointerDown,
		handlePointerUp: (e: RadialPointerInput) => finishPointer(e.pointerId),
		handlePointerCancel: (e: RadialPointerInput) => finishPointer(e.pointerId),
		getState: () => ({ state, activeSlot }),
		destroy: () => {
			clearTimers()
			activePointerId = null
			state = "IDLE"
			activeSlot = null
		},
	}
}
