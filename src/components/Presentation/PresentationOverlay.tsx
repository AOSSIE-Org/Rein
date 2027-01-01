"use client"

import type React from "react"
import type { ReactNode } from "react"
import { useEffect, useRef, useState } from "react"
import { t } from "@/utils/i18n"
import {
	RADIAL_DEFAULTS,
	createRadialController,
	type ArcSlotMap,
	type ArcViewState,
	type DiscreteAction,
	type DiscreteSlotId,
	type RadialController,
	type RadialMetrics,
} from "./radialController"

export type PresentationDiscreteAction = DiscreteAction<ReactNode>
export type PresentationSlotMap = ArcSlotMap<ReactNode>

export interface PresentationOverlayProps {
	slots: PresentationSlotMap
	centerHandlers: React.HTMLAttributes<HTMLDivElement>
	isCenterTracking?: boolean
	disabled?: boolean
	vibrationFeedback?: boolean
	audioFeedback?: boolean
	holdDelayMs?: number
	repeatIntervalMs?: number
}

const VIEWBOX_SIZE = 320
const CENTER = VIEWBOX_SIZE / 2
const R_OUTER = 158
const R_WELL = R_OUTER * RADIAL_DEFAULTS.centerZoneRatio
const R_RING_INNER = R_WELL + 6
const R_ICON_MID = (R_RING_INNER + R_OUTER) / 2
const ARC_GAP_DEG = 6
const CENTER_SIZE_PCT = ((R_WELL * 2) / VIEWBOX_SIZE) * 100

const ARC_DEFINITIONS: readonly {
	id: DiscreteSlotId
	startDeg: number
	endDeg: number
	midDeg: number
}[] = [
	{
		id: "east",
		startDeg: -90 + ARC_GAP_DEG,
		endDeg: 90 - ARC_GAP_DEG,
		midDeg: 0,
	},
	{
		id: "west",
		startDeg: 90 + ARC_GAP_DEG,
		endDeg: 270 - ARC_GAP_DEG,
		midDeg: 180,
	},
]

function polarToCartesian(r: number, deg: number): { x: number; y: number } {
	const rad = (deg * Math.PI) / 180
	return {
		x: CENTER + r * Math.cos(rad),
		y: CENTER + r * Math.sin(rad),
	}
}

function buildArcPath(
	rInner: number,
	rOuter: number,
	startDeg: number,
	endDeg: number,
): string {
	const outerStart = polarToCartesian(rOuter, startDeg)
	const outerEnd = polarToCartesian(rOuter, endDeg)
	const innerEnd = polarToCartesian(rInner, endDeg)
	const innerStart = polarToCartesian(rInner, startDeg)
	const largeArc = endDeg - startDeg > 180 ? 1 : 0

	return [
		`M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
		`A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
		`L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
		`A ${rInner} ${rInner} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
		"Z",
	].join(" ")
}

export function PresentationOverlay({
	slots,
	centerHandlers,
	isCenterTracking = false,
	disabled = false,
	vibrationFeedback = RADIAL_DEFAULTS.vibrationFeedback,
	audioFeedback = RADIAL_DEFAULTS.audioFeedback,
	holdDelayMs = RADIAL_DEFAULTS.holdDelayMs,
	repeatIntervalMs = RADIAL_DEFAULTS.repeatIntervalMs,
}: PresentationOverlayProps) {
	const containerRef = useRef<HTMLDivElement | null>(null)
	const slotsRef = useRef<PresentationSlotMap>(slots)
	const controllerRef = useRef<RadialController | null>(null)
	const [viewState, setViewState] = useState<ArcViewState>({
		state: "IDLE",
		activeSlot: null,
	})

	useEffect(() => {
		slotsRef.current = slots
	}, [slots])

	useEffect(() => {
		const getMetrics = (): RadialMetrics => {
			const el = containerRef.current
			if (!el) {
				return { centerX: CENTER, centerY: CENTER, widgetRadius: R_OUTER }
			}
			const rect = el.getBoundingClientRect()
			const size = Math.min(rect.width, rect.height)
			return {
				centerX: rect.left + rect.width / 2,
				centerY: rect.top + rect.height / 2,
				widgetRadius: R_OUTER * (size / VIEWBOX_SIZE),
			}
		}

		const controller = createRadialController<ReactNode>({
			getSlots: () => slotsRef.current,
			getMetrics,
			onStateChange: setViewState,
		})
		controllerRef.current = controller

		return () => {
			controller.destroy()
			controllerRef.current = null
		}
	}, [])

	useEffect(() => {
		controllerRef.current?.setConfig({
			vibrationFeedback,
			audioFeedback,
			holdDelayMs,
			repeatIntervalMs,
		})
	}, [vibrationFeedback, audioFeedback, holdDelayMs, repeatIntervalMs])

	useEffect(() => {
		if (disabled) {
			controllerRef.current?.cancel()
		}
	}, [disabled])

	// End an active hold if setPointerCapture failed and release happens outside the root.
	useEffect(() => {
		if (viewState.state !== "ARC_PRESSED") return
		const onPointerUp = (e: PointerEvent) => {
			controllerRef.current?.handlePointerUp({
				pointerId: e.pointerId,
				clientX: e.clientX,
				clientY: e.clientY,
			})
		}
		const onPointerCancel = (e: PointerEvent) => {
			controllerRef.current?.handlePointerCancel({
				pointerId: e.pointerId,
				clientX: e.clientX,
				clientY: e.clientY,
			})
		}
		document.addEventListener("pointerup", onPointerUp)
		document.addEventListener("pointercancel", onPointerCancel)
		return () => {
			document.removeEventListener("pointerup", onPointerUp)
			document.removeEventListener("pointercancel", onPointerCancel)
		}
	}, [viewState.state])

	const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		if (disabled) return
		const claimed = controllerRef.current?.handlePointerDown({
			pointerId: e.pointerId,
			clientX: e.clientX,
			clientY: e.clientY,
		})
		if (claimed) {
			e.preventDefault()
			try {
				e.currentTarget.setPointerCapture(e.pointerId)
			} catch {
				// Synthetic pointer events in tests may not register an active pointer
			}
		}
	}

	const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
		controllerRef.current?.handlePointerUp({
			pointerId: e.pointerId,
			clientX: e.clientX,
			clientY: e.clientY,
		})
		if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
			try {
				e.currentTarget.releasePointerCapture(e.pointerId)
			} catch {
				// Already released by the browser
			}
		}
	}

	const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
		controllerRef.current?.handlePointerCancel({
			pointerId: e.pointerId,
			clientX: e.clientX,
			clientY: e.clientY,
		})
		if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
			try {
				e.currentTarget.releasePointerCapture(e.pointerId)
			} catch {
				// Already released by the browser
			}
		}
	}

	return (
		<div
			ref={containerRef}
			role="application"
			aria-label={t("presentation", "controllerLabel")}
			aria-disabled={disabled}
			data-testid="presentation-radial-controller"
			data-fsm-state={viewState.state}
			className={`relative w-[min(96vw,80dvh,520px)] aspect-square touch-none select-none ${
				disabled ? "opacity-50 pointer-events-none" : "cursor-pointer"
			}`}
			onPointerDown={handlePointerDown}
			onPointerUp={handlePointerUp}
			onPointerCancel={handlePointerCancel}
		>
			<svg
				viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
				className="w-full h-full overflow-visible drop-shadow-sm"
				aria-hidden="true"
			>
				{ARC_DEFINITIONS.map((arc) => {
					const action = slots[arc.id]
					const isPressed =
						action !== null &&
						viewState.state === "ARC_PRESSED" &&
						viewState.activeSlot === arc.id

					return (
						<path
							key={arc.id}
							data-slot={arc.id}
							data-active={isPressed}
							d={buildArcPath(R_RING_INNER, R_OUTER, arc.startDeg, arc.endDeg)}
							strokeWidth={2}
							className={
								isPressed
									? "fill-primary/25 stroke-primary transition-colors duration-75"
									: "fill-base-100 stroke-base-content/25 transition-colors duration-100"
							}
						/>
					)
				})}
			</svg>

			{/* HTML overlay for crisp icons, labels & keyboard-operable buttons at each arc's midpoint */}
			<div className="pointer-events-none absolute inset-0">
				{ARC_DEFINITIONS.map((arc) => {
					const action = slots[arc.id]
					if (!action) return null
					const pos = polarToCartesian(R_ICON_MID, arc.midDeg)
					const isPressed =
						viewState.state === "ARC_PRESSED" && viewState.activeSlot === arc.id

					return (
						<button
							key={arc.id}
							type="button"
							disabled={disabled}
							aria-label={action.label}
							aria-pressed={isPressed}
							onClick={(e) => {
								// Pointer activation is handled via pointerdown/hold-repeat on the container;
								// only handle keyboard activation (detail === 0) here to avoid duplicate triggers.
								if (e.detail === 0) action.trigger()
							}}
							style={{
								left: `${(pos.x / VIEWBOX_SIZE) * 100}%`,
								top: `${(pos.y / VIEWBOX_SIZE) * 100}%`,
							}}
							className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center gap-0.5 rounded-full p-2 focus-visible:outline-2 focus-visible:outline-primary ${
								isPressed
									? "text-primary scale-95 transition-transform duration-75"
									: "text-base-content transition-transform duration-100"
							}`}
						>
							{action.icon}
							<span className="text-[10px] font-medium leading-none uppercase tracking-wide opacity-75">
								{action.label}
							</span>
						</button>
					)
				})}
			</div>

			{/* Circular center pad reusing trackpad touch handlers (tap, hold-select, scroll, zoom) */}
			<div
				data-testid="presentation-center-pad"
				style={{ width: `${CENTER_SIZE_PCT}%`, height: `${CENTER_SIZE_PCT}%` }}
				className={`absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-sm touch-none select-none transition-colors duration-100 ${
					isCenterTracking
						? "bg-primary/15 border-primary"
						: "bg-base-100 border-base-content/30"
				}`}
				onPointerDown={(e) => e.stopPropagation()}
				onTouchStart={(e) => {
					e.stopPropagation()
					centerHandlers.onTouchStart?.(e)
				}}
				onTouchMove={(e) => {
					e.stopPropagation()
					centerHandlers.onTouchMove?.(e)
				}}
				onTouchEnd={(e) => {
					e.stopPropagation()
					centerHandlers.onTouchEnd?.(e)
				}}
				onTouchCancel={(e) => {
					e.stopPropagation()
					centerHandlers.onTouchCancel?.(e)
				}}
			/>
		</div>
	)
}
