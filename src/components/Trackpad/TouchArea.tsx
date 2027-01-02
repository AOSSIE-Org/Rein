import type React from "react"
import { t } from "@/utils/i18n"

interface TouchAreaProps {
	scrollMode: boolean
	isTracking: boolean
	handlers: {
		onTouchStart: (e: React.TouchEvent) => void
		onTouchMove: (e: React.TouchEvent) => void
		onTouchEnd: (e: React.TouchEvent) => void
		onTouchCancel: (e: React.TouchEvent) => void
	}
}

export const TouchArea: React.FC<TouchAreaProps> = ({
	scrollMode,
	isTracking,
	handlers,
}) => {
	const handleStart = (e: React.TouchEvent) => {
		handlers.onTouchStart(e)
	}

	const handlePreventFocus = (e: React.MouseEvent) => {
		e.preventDefault()
	}

	return (
		// biome-ignore lint/a11y/useSemanticElements: layout container intentionally not a button
		<div
			role="button"
			tabIndex={0}
			className="flex-1 m-2.5 rounded-3xl bg-(--os-surface) relative touch-none select-none flex items-center justify-center p-4"
			onTouchStart={handleStart}
			onTouchMove={handlers.onTouchMove}
			onTouchEnd={handlers.onTouchEnd}
			onTouchCancel={handlers.onTouchCancel}
			onMouseDown={handlePreventFocus}
		>
			<div className="text-(--os-muted) text-center pointer-events-none">
				<div className="text-2xl sm:text-3xl font-semibold tracking-tight mb-2 opacity-30">
					{scrollMode
						? t("touchArea", "scrollMode")
						: t("touchArea", "touchArea")}
				</div>
				{isTracking && (
					<div className="loading loading-ring loading-lg text-(--os-pink)" />
				)}
			</div>
		</div>
	)
}
