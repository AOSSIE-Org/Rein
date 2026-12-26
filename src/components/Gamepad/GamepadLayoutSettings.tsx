"use client"

import { useState, useEffect } from "react"
import {
	GamepadOverlay,
	DEFAULT_GAMEPAD_LAYOUT,
	type GamepadButtonLayout,
	type LayoutGroup,
} from "./GamepadOverlay"
import {
	getLocalStorageItem,
	setLocalStorageItem,
} from "../../utils/safeLocalStorage"
import { t } from "../../utils/i18n"

const STORAGE_KEY = "rein_gamepad_layout"

const getGroupLabels = (): Record<LayoutGroup, string> => ({
	leftShoulder: t("gamepad", "leftShoulder"),
	rightShoulder: t("gamepad", "rightShoulder"),
	dpad: t("gamepad", "dpad"),
	leftStick: t("gamepad", "leftStick"),
	rightStick: t("gamepad", "rightStick"),
	startSelect: t("gamepad", "startSelect"),
	faceButtons: t("gamepad", "faceButtons"),
})

function loadLayout(): GamepadButtonLayout {
	const raw = getLocalStorageItem(STORAGE_KEY)
	if (!raw) return structuredClone(DEFAULT_GAMEPAD_LAYOUT)
	try {
		const parsed = JSON.parse(raw) as Partial<GamepadButtonLayout>
		const merged = structuredClone(DEFAULT_GAMEPAD_LAYOUT)
		for (const key of Object.keys(DEFAULT_GAMEPAD_LAYOUT) as LayoutGroup[]) {
			const p = parsed[key]
			if (
				p &&
				typeof p.x === "number" &&
				typeof p.y === "number" &&
				typeof p.scale === "number"
			) {
				merged[key] = { x: p.x, y: p.y, scale: p.scale }
			}
		}
		return merged
	} catch {
		return structuredClone(DEFAULT_GAMEPAD_LAYOUT)
	}
}

export function saveLayout(layout: GamepadButtonLayout): void {
	setLocalStorageItem(STORAGE_KEY, JSON.stringify(layout))
}

export function useGamepadLayout(): [
	GamepadButtonLayout,
	(l: GamepadButtonLayout) => void,
] {
	// Always initialise with the defaults so server and client produce identical
	// HTML on first render â€” prevents hydration mismatch.
	const [layout, setLayoutState] = useState<GamepadButtonLayout>(() =>
		structuredClone(DEFAULT_GAMEPAD_LAYOUT),
	)

	// After mount (client-only), read localStorage and update if the user has
	// a saved layout.  This is a normal client-side re-render, not a hydration
	// conflict.
	useEffect(() => {
		const saved = loadLayout()
		setLayoutState(saved)
	}, [])

	const setLayout = (l: GamepadButtonLayout) => {
		setLayoutState(l)
		saveLayout(l)
	}

	return [layout, setLayout]
}

// â”€â”€â”€ Preview + Controls â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function GamepadLayoutSettings() {
	const [layout, setLayout] = useGamepadLayout()
	const [selected, setSelected] = useState<LayoutGroup>("faceButtons")
	const groupLabels = getGroupLabels()

	const updateGroup = (
		id: LayoutGroup,
		patch: Partial<{ x: number; y: number; scale: number }>,
	) => {
		setLayout({ ...layout, [id]: { ...layout[id], ...patch } })
	}

	const resetGroup = (id: LayoutGroup) => {
		setLayout({ ...layout, [id]: { ...DEFAULT_GAMEPAD_LAYOUT[id] } })
	}

	const resetAll = () => setLayout(structuredClone(DEFAULT_GAMEPAD_LAYOUT))

	const current = layout[selected]

	return (
		<div className="space-y-5">
			{/* Live, drag-to-position preview */}
			<div className="form-control w-full">
				<div className="label mb-1.5 pt-0">
					<span className="label-text text-xs font-semibold uppercase tracking-wider text-(--os-muted)">
						{t("gamepad", "buttonLayoutPreview")}
					</span>
					<button
						type="button"
						className="btn btn-xs rounded-lg border-0 bg-(--os-surface) text-(--os-muted) hover:text-(--os-text)"
						onClick={resetAll}
					>
						{t("gamepad", "resetAll")}
					</button>
				</div>

				<div
					id="gamepad-layout-preview"
					className="relative w-full rounded-2xl overflow-hidden bg-(--os-surface) border border-(--os-divider)"
					style={{ aspectRatio: "16/9" }}
				>
					<div className="absolute inset-0 flex items-center justify-center">
						<span className="text-[11px] text-(--os-muted) font-mono uppercase tracking-widest opacity-40">
							{t("gamepad", "screenMirrorPreview")}
						</span>
					</div>

					<GamepadOverlay
						layout={layout}
						preview
						editable
						selectedGroup={selected}
						onSelectGroup={setSelected}
						onDragGroup={(id, x, y) => updateGroup(id, { x, y })}
					/>
				</div>
				<p className="mt-2 text-xs text-(--os-muted)">
					{t("gamepad", "dragInstruction")}
				</p>
			</div>

			{/* Group picker */}
			<div className="form-control w-full">
				<div className="flex flex-wrap gap-1.5">
					{(Object.keys(groupLabels) as LayoutGroup[]).map((id) => (
						<button
							key={id}
							type="button"
							className={`btn btn-xs rounded-xl border-0 font-semibold transition-all duration-150 ${
								selected === id
									? "bg-(--os-pink) text-(--os-pink-fg)"
									: "bg-(--os-surface) text-(--os-muted) hover:text-(--os-text)"
							}`}
							onClick={() => setSelected(id)}
						>
							{groupLabels[id]}
						</button>
					))}
				</div>
			</div>

			{/* Scale slider for the selected group */}
			<div className="form-control w-full">
				<label className="label mb-2 pt-0" htmlFor="gamepad-scale-slider">
					<span className="label-text text-xs font-semibold text-(--os-text)">
						{groupLabels[selected]} {t("gamepad", "scale")}
					</span>
					<div className="flex items-center gap-2">
						<span className="font-mono text-xs font-bold text-(--os-pink)">
							{current.scale.toFixed(2)}Ã—
						</span>
						<button
							type="button"
							className="btn btn-xs rounded-lg border-0 bg-(--os-surface) text-(--os-muted) hover:text-(--os-text)"
							onClick={() => resetGroup(selected)}
						>
							{t("gamepad", "reset")}
						</button>
					</div>
				</label>
				<input
					id="gamepad-scale-slider"
					type="range"
					min="0.5"
					max="2.0"
					step="0.05"
					value={current.scale}
					style={
						{
							"--range-pct": `${((current.scale - 0.5) / (2.0 - 0.5)) * 100}%`,
							"--range-color": "var(--os-pink)",
						} as React.CSSProperties
					}
					onChange={(e) =>
						updateGroup(selected, { scale: Number.parseFloat(e.target.value) })
					}
					className="os-range w-full"
				/>
				<div className="mt-2 flex w-full justify-between px-1 text-[11px] font-medium text-(--os-muted)">
					<span>{t("gamepad", "small")}</span>
					<span>{t("gamepad", "defaultSize")}</span>
					<span>{t("gamepad", "large")}</span>
				</div>
			</div>

			{/* Numeric position (fine control, syncs with drag) */}
			<div className="grid grid-cols-2 gap-4">
				<div className="form-control w-full">
					<label className="label mb-2 pt-0" htmlFor="gamepad-offset-x-slider">
						<span className="label-text text-xs font-semibold text-(--os-text)">
							{t("gamepad", "xPosition")}
						</span>
						<span className="font-mono text-xs font-bold text-(--os-lavender)">
							{current.x.toFixed(1)}%
						</span>
					</label>
					<input
						id="gamepad-offset-x-slider"
						type="range"
						min="0"
						max="100"
						step="0.5"
						value={current.x}
						style={
							{
								"--range-pct": `${current.x}%`,
								"--range-color": "var(--os-lavender)",
							} as React.CSSProperties
						}
						onChange={(e) =>
							updateGroup(selected, { x: Number.parseFloat(e.target.value) })
						}
						className="os-range w-full"
					/>
				</div>
				<div className="form-control w-full">
					<label className="label mb-2 pt-0" htmlFor="gamepad-offset-y-slider">
						<span className="label-text text-xs font-semibold text-(--os-text)">
							{t("gamepad", "yPosition")}
						</span>
						<span className="font-mono text-xs font-bold text-[#F6AD7B]">
							{current.y.toFixed(1)}%
						</span>
					</label>
					<input
						id="gamepad-offset-y-slider"
						type="range"
						min="0"
						max="100"
						step="0.5"
						value={current.y}
						style={
							{
								"--range-pct": `${current.y}%`,
								"--range-color": "#F6AD7B",
							} as React.CSSProperties
						}
						onChange={(e) =>
							updateGroup(selected, { y: Number.parseFloat(e.target.value) })
						}
						className="os-range w-full"
					/>
				</div>
			</div>
		</div>
	)
}
