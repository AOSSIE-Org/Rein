import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { useKeepAwake } from "../hooks/useKeepAwake"
import { getLocalStorageItem } from "../utils/safeLocalStorage"
import { t } from "../utils/i18n"

export function KeepAwake({ active }: { active: boolean }) {
	const [fullscreenTarget, setFullscreenTarget] = useState<Element | null>(null)
	useEffect(() => {
		const onFullscreen = () =>
			setFullscreenTarget(
				document.fullscreenElement ?? document.webkitFullscreenElement ?? null,
			)
		onFullscreen()
		document.addEventListener("fullscreenchange", onFullscreen)
		document.addEventListener("webkitfullscreenchange", onFullscreen)
		return () => {
			document.removeEventListener("fullscreenchange", onFullscreen)
			document.removeEventListener("webkitfullscreenchange", onFullscreen)
		}
	}, [])
	const [enabled, setEnabled] = useState(
		() => getLocalStorageItem("rein_keep_awake") !== "false",
	)
	useEffect(() => {
		const onStorage = (event: StorageEvent) => {
			if (event.key === "rein_keep_awake" || event.key === null) {
				setEnabled(getLocalStorageItem("rein_keep_awake") !== "false")
			}
		}
		window.addEventListener("storage", onStorage)
		return () => window.removeEventListener("storage", onStorage)
	}, [])

	// The route owns the lock while retrying its connection.
	const failed = useKeepAwake(enabled && active)
	if (!failed) return null
	const warning = (
		<div
			role="status"
			className="toast toast-top toast-center z-50 pointer-events-none"
		>
			<div className="alert alert-warning">
				{t("clientTab", "keepAwakeFailed")}
			</div>
		</div>
	)
	return fullscreenTarget ? createPortal(warning, fullscreenTarget) : warning
}
