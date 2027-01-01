import type React from "react"
import { ScreenShareOff } from "lucide-react"

interface MirrorStatusOverlayProps {
	variant: "loading" | "disabled"
	heading: string
	subtext?: string
	zIndexClass?: string
	children?: React.ReactNode
}

const DOT_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const

export function DotMatrixLoader() {
	return (
		<svg
			viewBox="0 0 36 36"
			className="size-7 text-(--os-pink)"
			role="img"
			aria-hidden="true"
		>
			{DOT_ANGLES.map((deg, idx) => {
				const rad = (deg * Math.PI) / 180
				const cx = 18 + Math.cos(rad) * 11
				const cy = 18 + Math.sin(rad) * 11
				return (
					<circle
						key={deg}
						cx={cx}
						cy={cy}
						r={2.3}
						fill="currentColor"
						className="os-dot-pulse"
						style={{ "--dot-i": idx } as React.CSSProperties}
					/>
				)
			})}
		</svg>
	)
}

export function MirrorStatusOverlay({
	variant,
	heading,
	subtext,
	zIndexClass = "",
	children,
}: MirrorStatusOverlayProps) {
	const isDisabled = variant === "disabled"

	return (
		<div
			className={`absolute inset-0 ${zIndexClass} flex flex-col items-center justify-center p-4 text-center bg-(--os-surface) pointer-events-none select-none overflow-hidden`}
		>
			<div className="flex flex-col items-center gap-[clamp(0.75rem,2vw,1rem)] max-w-xs">
				<div
					className={`flex items-center justify-center w-[clamp(3.25rem,8vw,4.25rem)] h-[clamp(3.25rem,8vw,4.25rem)] rounded-[clamp(1rem,2.5vw,1.375rem)] shrink-0 ${
						isDisabled
							? "bg-(--os-mirror-icon-bg) text-(--os-lavender)"
							: "bg-(--os-surface-2)"
					}`}
				>
					{isDisabled ? (
						<ScreenShareOff className="size-7" aria-hidden="true" />
					) : (
						<DotMatrixLoader />
					)}
				</div>

				<div className="space-y-1 px-2">
					<p className="text-[clamp(0.95rem,2vw,1.125rem)] font-semibold tracking-tight text-(--os-text) leading-snug">
						{heading}
					</p>
					{subtext && (
						<p className="text-[clamp(0.75rem,1.5vw,0.875rem)] text-(--os-muted) leading-relaxed">
							{subtext}
						</p>
					)}
				</div>
				{children}
			</div>
		</div>
	)
}
