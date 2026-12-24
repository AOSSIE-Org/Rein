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
			"flex-1 flex items-center justify-center h-[44px] bg-base-100 hover:bg-base-300 active:scale-[0.97] transition-all duration-100"
		const isHold = modifier === "Hold"
		const modLabel = getModifierLabel()

		return (
			<div className="flex w-full bg-base-200 border-b border-base-300 pr-1">
				<button
					type="button"
					className={`${baseButton} ${scrollMode ? "text-primary" : ""}`}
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
						className={`${baseButton} ${presentationMode ? "text-primary" : ""}`}
						onPointerDown={(e) => handleInteraction(e, onTogglePresentation)}
						aria-label={t("controlBar", "presentationMode")}
						aria-pressed={presentationMode}
					>
						<Presentation size={19} />
					</button>
				)}

				{/* Modifier button keeps its fixed width in horizontal mode */}
				<button
					type="button"
					className={`flex items-center justify-center w-[54px] h-[44px] transition-all duration-100 ${
						isHold
							? "bg-neutral-900 hover:bg-neutral-800 active:bg-neutral-800"
							: "bg-base-100 hover:bg-base-300"
					}`}
					{...activationHandlers(onModifierToggle)}
					aria-label={t("controlBar", "modifier")}
				>
					{modLabel === t("controlBar", "release") ? (
						<X size={26} strokeWidth={3.5} className="text-red-600" />
					) : (
						<span className="text-xs font-bold">{modLabel}</span>
					)}
				</button>
			</div>
		)
	}

	const isHold = modifier === "Hold"
	const modLabel = getModifierLabel()

	const gridBtn =
		"btn btn-xs h-10 min-h-0 w-full rounded-md shadow-sm btn-neutral flex items-center justify-center p-0 active:scale-[0.97] transition-all duration-100"

	return (
		<div className="grid grid-cols-3 gap-1.5 w-full">
			{/* Row 1 */}
			<button
				type="button"
				className={`${gridBtn} ${scrollMode ? "btn-primary" : ""}`}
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
				className={`${gridBtn} col-span-3 ${
					isHold ? "bg-neutral-900 hover:bg-neutral-800 border-0" : ""
				}`}
				{...activationHandlers(onModifierToggle)}
				aria-label={t("controlBar", "modifier")}
			>
				{modLabel === t("controlBar", "release") ? (
					<X size={20} strokeWidth={3.5} className="text-red-600" />
				) : (
					<span className="text-xs font-bold">{modLabel}</span>
				)}
			</button>

			{onTogglePresentation && (
				<button
					type="button"
					className={`${gridBtn} col-span-3 gap-1.5 ${
						presentationMode ? "btn-primary" : ""
					}`}
					onPointerDown={(e) => handleInteraction(e, onTogglePresentation)}
					aria-label={t("controlBar", "presentationMode")}
					aria-pressed={presentationMode}
				>
					<Presentation size={16} />
					<span className="text-xs font-bold">
						{t("controlBar", "presentationMode")}
					</span>
				</button>
			)}
		</div>
	)
}
