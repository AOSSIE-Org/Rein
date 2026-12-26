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
	vibrationFeedback: boolean
	audioFeedback: boolean
}

export const RADIAL_DEFAULTS: RadialControllerConfig = {
	holdDelayMs: 300,
	repeatIntervalMs: 200,
	centerZoneRatio: 0.56,
	hapticMs: 50,
	vibrationFeedback: true,
	audioFeedback: false,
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
	playSound?: () => void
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

function createDefaultAudio(): { play: () => void; dispose: () => void } {
	let audioCtx: AudioContext | null = null
	let clickBuffer: AudioBuffer | null = null

	const getClickBuffer = (ctx: AudioContext): AudioBuffer => {
		if (clickBuffer) return clickBuffer
		const length = Math.max(1, Math.floor(ctx.sampleRate * 0.014))
		const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
		const data = buffer.getChannelData(0)
		// Decaying white-noise transient shaped like a crisp mechanical click (no tonal pitch).
		for (let i = 0; i < length; i++) {
			const env = (1 - i / length) ** 3
			data[i] = (Math.random() * 2 - 1) * env
		}
		clickBuffer = buffer
		return buffer
	}

	return {
		play: () => {
			if (typeof AudioContext !== "function") return
			try {
				if (!audioCtx) {
					audioCtx = new AudioContext()
				}
				const ctx = audioCtx
				const triggerClick = () => {
					if (ctx !== audioCtx) return
					const now = ctx.currentTime
					const source = ctx.createBufferSource()
					source.buffer = getClickBuffer(ctx)
					const filter = ctx.createBiquadFilter()
					filter.type = "bandpass"
					filter.frequency.setValueAtTime(1200, now)
					filter.Q.setValueAtTime(1.8, now)
					const gain = ctx.createGain()
					gain.gain.setValueAtTime(0.85, now)
					source.connect(filter)
					filter.connect(gain)
					gain.connect(ctx.destination)
					source.start(now)
				}
				if (ctx.state === "suspended") {
					ctx
						.resume()
						.then(triggerClick)
						.catch(() => {})
					return
				}
				triggerClick()
			} catch {
				// Ignore blocked or unsupported Web Audio environments
			}
		},
		dispose: () => {
			if (!audioCtx) return
			const ctx = audioCtx
			audioCtx = null
			clickBuffer = null
			ctx.close().catch(() => {})
		},
	}
}

export interface RadialController {
	handlePointerDown: (e: RadialPointerInput) => boolean
	handlePointerUp: (e: RadialPointerInput) => void
	handlePointerCancel: (e: RadialPointerInput) => void
	setConfig: (partial: Partial<RadialControllerConfig>) => void
	getState: () => ArcViewState
	cancel: () => void
	destroy: () => void
}

export function createRadialController<TIcon = unknown>(
	options: RadialControllerOptions<TIcon>,
): RadialController {
	let cfg: RadialControllerConfig = {
		...RADIAL_DEFAULTS,
		...options.config,
	}
	const vibrate = options.vibrate ?? defaultVibrate
	const audio = options.playSound ? null : createDefaultAudio()
	const playSound = options.playSound ?? audio?.play

	const triggerFeedback = () => {
		if (cfg.vibrationFeedback) {
			vibrate(cfg.hapticMs)
		}
		if (cfg.audioFeedback) {
			playSound?.()
		}
	}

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
		triggerFeedback()
		action.trigger()

		repeatDelayTimer = setTimeout(() => {
			repeatDelayTimer = null
			if (state !== "ARC_PRESSED" || activeSlot !== slot) return
			triggerFeedback()
			options.getSlots()[slot]?.trigger()
			repeatIntervalTimer = setInterval(() => {
				if (state !== "ARC_PRESSED" || activeSlot !== slot) {
					clearTimers()
					return
				}
				triggerFeedback()
				options.getSlots()[slot]?.trigger()
			}, cfg.repeatIntervalMs)
		}, cfg.holdDelayMs)

		return true
	}

	return {
		handlePointerDown,
		handlePointerUp: (e: RadialPointerInput) => finishPointer(e.pointerId),
		handlePointerCancel: (e: RadialPointerInput) => finishPointer(e.pointerId),
		cancel: () => {
			clearTimers()
			activePointerId = null
			emitState("IDLE", null)
		},
		setConfig: (partial: Partial<RadialControllerConfig>) => {
			cfg = { ...cfg, ...partial }
		},
		getState: () => ({ state, activeSlot }),
		destroy: () => {
			clearTimers()
			audio?.dispose()
			activePointerId = null
			state = "IDLE"
			activeSlot = null
		},
	}
}
