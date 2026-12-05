"use client"

import { TriangleAlert, X } from "lucide-react"
import { useState } from "react"
import type { InputWarning } from "../../server/types"
import { t } from "../../utils/i18n"

function warningText({ permission, message }: InputWarning): string {
	if (permission === "accessibility") return t("inputWarning", "accessibility")
	if (permission === "input-monitoring") {
		return t("inputWarning", "inputMonitoring")
	}
	return message
}

export const InputWarningBanner = ({
	warnings,
}: {
	warnings: InputWarning[]
}) => {
	// Holds the dismissed list itself, so a new session's warnings show again.
	const [dismissed, setDismissed] = useState<InputWarning[] | null>(null)
	if (warnings.length === 0 || dismissed === warnings) return null

	return (
		<div
			role="alert"
			className="alert alert-warning absolute top-2 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1rem)] max-w-xl flex items-start gap-2 text-sm shadow-lg"
		>
			<TriangleAlert className="w-5 h-5 shrink-0" />
			<div className="flex-1 text-left">
				{warnings.map((warning) => (
					<p key={warning.capability}>{warningText(warning)}</p>
				))}
			</div>
			<button
				type="button"
				onClick={() => setDismissed(warnings)}
				onPointerDown={(e) => e.stopPropagation()}
				onTouchStart={(e) => e.stopPropagation()}
				className="btn btn-ghost btn-xs btn-circle"
				aria-label={t("inputWarning", "dismiss")}
			>
				<X className="w-4 h-4" />
			</button>
		</div>
	)
}
