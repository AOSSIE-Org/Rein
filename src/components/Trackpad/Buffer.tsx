"use client"
import type React from "react"
import { Layers } from "lucide-react"
import { t } from "@/utils/i18n"

interface BufferBarProps {
	bufferText: string
}

export const BufferBar: React.FC<BufferBarProps> = ({ bufferText }) => {
	return (
		<div className="absolute top-4 left-4 z-50 flex items-center gap-2 px-3 py-1.5 bg-(--os-surface) border border-(--os-divider) rounded-full animate-in fade-in slide-in-from-top-2 duration-200">
			<div className="flex items-center justify-center w-5 h-5 rounded-full bg-(--os-lavender) text-(--os-lavender-fg)">
				<Layers size={12} strokeWidth={3} />
			</div>
			<div className="flex items-center gap-1.5">
				<span className="text-[10px] font-bold uppercase tracking-widest text-(--os-lavender)">
					{t("buffer", "hold")}
				</span>
				<div className="w-px h-3 bg-(--os-divider)" />
				<span className="text-sm font-medium text-(--os-text) font-mono">
					{bufferText}
				</span>
			</div>
		</div>
	)
}
