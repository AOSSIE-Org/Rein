"use client"
import type { ModifierState } from "@/types"
import type React from "react"
import {
	MousePointer2,
	Mouse,
	Copy,
	ClipboardPaste,
	Keyboard,
	Presentation,
	X,
} from "lucide-react"
import { t } from "@/utils/i18n"
import { activationHandlers } from "./activationHandlers"

interface ControlBarProps {
	scrollMode: boolean
	modifier: ModifierState
	buffer: string
	onToggleScroll: () => void
	onCopy: () => void
	onPaste: () => void
	onLeftClick: () => void
	onRightClick: () => void
	onKeyboardToggle: () => void
	onModifierToggle: () => void
	keyboardOpen: boolean
	extraKeysVisible: boolean
	onExtraKeysToggle: () => void
	presentationMode?: boolean
	onTogglePresentation?: () => void
	orientation?: "horizontal" | "vertical"
}

export const ControlBar: React.FC<ControlBarProps> = ({
	scrollMode,
	modifier,
	onToggleScroll,
	onLeftClick,
	onRightClick,
	onCopy,
	onPaste,
	onKeyboardToggle,
	onModifierToggle,
	buffer,
	presentationMode = false,
	onTogglePresentation,
	orientation = "horizontal",
}) => {
	const getModifierLabel = () => {
		switch (modifier) {
			case "Active":
				return buffer.length > 0
					? t("controlBar", "press")
					: t("controlBar", "release")
			case "Hold":
				return t("controlBar", "release")
			case "Release":
				return t("controlBar", "hold")
		}
	}
	if (orientation === "horizontal") {
		const baseButton =
			"flex-1 flex items-center justify-center h-10.5 rounded-xl bg-(--os-btn) text-(--os-text) hover:brightness-110 active:scale-95 transition-all duration-150"
		const isHold = modifier === "Hold"
		const isActive = modifier === "Active"
		const modLabel = getModifierLabel()

		return (
			<div className="flex w-full gap-1.5 bg-(--os-panel) border-b border-(--os-divider) p-1.5">
				<button
					type="button"
					className={`flex-1 flex items-center justify-center h-10.5 rounded-xl transition-all duration-150 active:scale-95 ${
						scrollMode
							? "bg-(--os-pink) text-(--os-pink-fg)"
							: "bg-(--os-btn) text-(--os-text) hover:brightness-110"
					}`}
					{...activationHandlers(onToggleScroll)}
					aria-label={t("controlBar", "scrollMode")}
				>
					<MousePointer2 size={20} />
				</button>

				<button
					type="button"
					className={baseButton}
					{...activationHandlers(onLeftClick)}
					aria-label={t("controlBar", "leftClick")}
				>
					<Mouse size={18} />
				</button>

				<button
					type="button"
					className={baseButton}
					{...activationHandlers(onRightClick)}
					aria-label={t("controlBar", "rightClick")}
				>
					<Mouse size={18} className="rotate-180" />
				</button>

				<button
					type="button"
					className={baseButton}
					{...activationHandlers(onCopy)}
					aria-label={t("controlBar", "copy")}
				>
					<Copy size={18} />
				</button>

				<button
					type="button"
					className={baseButton}
					{...activationHandlers(onPaste)}
					aria-label={t("controlBar", "paste")}
				>
					<ClipboardPaste size={18} />
				</button>

				<button
					type="button"
					className={baseButton}
					{...activationHandlers(onKeyboardToggle)}
					aria-label={t("controlBar", "keyboard")}
				>
					<Keyboard size={20} />
				</button>

				{onTogglePresentation && (
					<button
						type="button"
						className={`flex-1 flex items-center justify-center h-10.5 rounded-xl transition-all duration-150 active:scale-95 ${
							presentationMode
								? "bg-(--os-pink) text-(--os-pink-fg)"
								: "bg-(--os-btn) text-(--os-text) hover:brightness-110"
						}`}
						{...activationHandlers(onTogglePresentation)}
						aria-label={t("controlBar", "presentationMode")}
						aria-pressed={presentationMode}
					>
						<Presentation size={19} />
					</button>
				)}

				{/* Modifier button keeps its fixed width in horizontal mode */}
				<button
					type="button"
					className={`flex items-center justify-center w-14.5 h-10.5 rounded-xl font-semibold transition-all duration-150 active:scale-95 ${
						isHold
							? "bg-(--os-pink) text-(--os-pink-fg)"
							: isActive
								? "bg-(--os-lavender) text-(--os-lavender-fg)"
								: "bg-(--os-btn) text-(--os-text) hover:brightness-110"
					}`}
					{...activationHandlers(onModifierToggle)}
					aria-label={t("controlBar", "modifier")}
				>
					{modLabel === t("controlBar", "release") ? (
						<X size={20} strokeWidth={2.75} />
					) : (
						<span className="text-xs font-bold">{modLabel}</span>
					)}
				</button>
			</div>
		)
	}

	const isHold = modifier === "Hold"
	const isActive = modifier === "Active"
	const modLabel = getModifierLabel()

	const gridBtn =
		"h-10 w-full rounded-xl bg-(--os-surface-2) hover:brightness-110 text-(--os-text) flex items-center justify-center p-0 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--os-pink) transition-all duration-100 cursor-pointer"

	return (
		<div className="flex flex-col gap-1.5 w-full">
			<span className="text-[10px] font-semibold uppercase tracking-wider text-(--os-muted) px-0.5">
				{t("controlBar", "controls")}
			</span>
			<div className="grid grid-cols-3 gap-1.5 w-full">
				{/* Row 1 */}
				<button
					type="button"
					className={`h-10 w-full rounded-xl flex items-center justify-center p-0 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--os-pink) transition-all duration-100 cursor-pointer ${
						scrollMode
							? "bg-(--os-pink) text-(--os-pink-fg)"
							: "bg-(--os-surface-2) hover:brightness-110 text-(--os-text)"
					}`}
					{...activationHandlers(onToggleScroll)}
					aria-label={t("controlBar", "scrollMode")}
				>
					<MousePointer2 size={18} />
				</button>

				<button
					type="button"
					className={gridBtn}
					{...activationHandlers(onLeftClick)}
					aria-label={t("controlBar", "leftClick")}
				>
					<Mouse size={18} />
				</button>

				<button
					type="button"
					className={gridBtn}
					{...activationHandlers(onRightClick)}
					aria-label={t("controlBar", "rightClick")}
				>
					<Mouse size={18} className="rotate-180" />
				</button>

				{/* Row 2 */}
				<button
					type="button"
					className={gridBtn}
					{...activationHandlers(onCopy)}
					aria-label={t("controlBar", "copy")}
				>
					<Copy size={18} />
				</button>

				<button
					type="button"
					className={gridBtn}
					{...activationHandlers(onPaste)}
					aria-label={t("controlBar", "paste")}
				>
					<ClipboardPaste size={18} />
				</button>

				<button
					type="button"
					className={gridBtn}
					{...activationHandlers(onKeyboardToggle)}
					aria-label={t("controlBar", "keyboard")}
				>
					<Keyboard size={18} />
				</button>

				{/* Row 3 */}
				<button
					type="button"
					className={`col-span-3 h-10 w-full rounded-xl flex items-center justify-center gap-1.5 p-0 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--os-pink) transition-all duration-100 cursor-pointer ${
						isHold
							? "bg-(--os-pink) text-(--os-pink-fg)"
							: isActive
								? "bg-(--os-lavender) text-(--os-lavender-fg)"
								: "bg-(--os-surface-2) hover:brightness-110 text-(--os-text)"
					}`}
					{...activationHandlers(onModifierToggle)}
					aria-label={t("controlBar", "modifier")}
				>
					{modLabel === t("controlBar", "release") ? (
						<X size={18} strokeWidth={2.75} />
					) : (
						<span className="text-xs font-bold tracking-wide">{modLabel}</span>
					)}
				</button>

				{onTogglePresentation && (
					<button
						type="button"
						className={`col-span-3 h-10 w-full rounded-xl flex items-center justify-center gap-1.5 p-0 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--os-pink) transition-all duration-100 cursor-pointer ${
							presentationMode
								? "bg-(--os-pink) text-(--os-pink-fg)"
								: "bg-(--os-surface-2) hover:brightness-110 text-(--os-text)"
						}`}
						{...activationHandlers(onTogglePresentation)}
						aria-label={t("controlBar", "presentationMode")}
						aria-pressed={presentationMode}
					>
						<Presentation size={16} />
						<span className="text-xs font-bold tracking-wide">
							{t("controlBar", "presentationMode")}
						</span>
					</button>
				)}
			</div>
		</div>
	)
}
