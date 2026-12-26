"use client"

import { RefreshCw, WifiOff } from "lucide-react"
import { t } from "../../utils/i18n"

interface ErrorComponentProps {
	error: string
	errorHandle: string
	onReconnect: () => void
}

export const ErrorComponent = ({
	error,
	errorHandle,
	onReconnect,
}: ErrorComponentProps) => {
	return (
		<div className="absolute inset-0 flex items-center justify-center bg-(--os-recessed) overflow-hidden select-none touch-none p-4">
			<div className="w-full max-w-sm rounded-3xl p-6 bg-(--os-surface) border border-(--os-divider) flex flex-col items-center text-center gap-5">
				<div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-(--os-surface-2) text-error">
					<WifiOff className="w-7 h-7" />
				</div>

				<div className="space-y-1.5">
					<h3 className="text-lg font-bold text-(--os-text)">
						{errorHandle || t("errorComponent", "unknownError")}
					</h3>
					<p className="text-sm text-(--os-muted) max-h-24 overflow-y-auto px-2">
						{error || t("errorComponent", "unexpectedNetworkError")}
					</p>
				</div>
				<div className="h-px w-full bg-(--os-divider)" />
				<div className="w-full">
					<button
						type="button"
						onClick={onReconnect}
						className="inline-flex items-center justify-center gap-2 h-11 px-4 w-full rounded-2xl bg-(--os-pink) text-(--os-pink-fg) font-semibold text-sm hover:brightness-105 active:scale-98 transition-all duration-150 cursor-pointer"
					>
						<RefreshCw className="w-4 h-4" />
						{t("errorComponent", "reconnect")}
					</button>
				</div>
			</div>
		</div>
	)
}
