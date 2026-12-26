import { useEffect, useRef, useState } from "react"
import { APP_CONFIG } from "../../config"
import {
	readClientInputConfig,
	sendClientInputConfig,
} from "../../utils/clientConfig"
import { t } from "../../utils/i18n"
import {
	getLocalStorageItem,
	setLocalStorageItem,
} from "../../utils/safeLocalStorage"
import ThemePicker, { THEME_LIST } from "../ThemePicker/ThemePicker"
import { GamepadLayoutSettings } from "../Gamepad/GamepadLayoutSettings"
import {
	MonitorOff,
	VolumeX,
	MousePointerClick,
	MouseIcon,
	Sun,
} from "lucide-react"

export interface ClientTabProps {
	authToken: string
}

function SettingToggle({
	id,
	icon,
	iconBg,
	label,
	description,
	checked,
	onChange,
}: {
	id: string
	icon: React.ReactNode
	iconBg: string
	label: string
	description: string
	checked: boolean
	onChange: (next: boolean) => void
}) {
	return (
		<label
			htmlFor={id}
			className="flex items-center gap-3.5 w-full px-4 py-3.5 cursor-pointer select-none transition-colors duration-150 hover:bg-(--os-surface)"
		>
			<span
				className="shrink-0 size-8 inline-flex items-center justify-center rounded-xl text-[#111114]"
				style={{ backgroundColor: iconBg }}
			>
				{icon}
			</span>

			<span className="flex flex-col flex-1 min-w-0">
				<span className="text-sm font-semibold leading-tight text-(--os-text)">
					{label}
				</span>
				<span className="text-xs leading-tight mt-0.5 text-(--os-muted)">
					{description}
				</span>
			</span>

			<input
				id={id}
				type="checkbox"
				className="os-toggle"
				checked={checked}
				onChange={(e) => onChange(e.target.checked)}
			/>
		</label>
	)
}

export function ClientTab({ authToken }: ClientTabProps) {
	const [sensitivity, setSensitivity] = useState<number>(
		() => readClientInputConfig().sensitivity,
	)

	const [invertScroll, setInvertScroll] = useState<boolean>(
		() => readClientInputConfig().invertScroll,
	)

	const [mirrorPaused, setMirrorPaused] = useState<boolean>(() => {
		return getLocalStorageItem("rein_mirror_paused") === "true"
	})
	const [mouseMode, setMouseMode] = useState<boolean>(() => {
		return getLocalStorageItem("rein_mouse_mode") === "true"
	})

	const [audioMuted, setAudioMuted] = useState<boolean>(() => {
		return getLocalStorageItem("rein_audio_muted") === "true"
	})

	const [keepAwake, setKeepAwake] = useState<boolean>(() => {
		const saved = getLocalStorageItem("rein_keep_awake")
		return saved !== null ? saved === "true" : true
	})

	const [theme, setTheme] = useState(() => {
		const saved = getLocalStorageItem(APP_CONFIG.THEME_STORAGE_KEY)
		return THEME_LIST.some((t) => t.value === saved) ? saved : "dracula"
	})

	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	const setClientConfig = (
		sensitivityVal: number,
		invertedScrollVal: boolean,
	) => {
		setLocalStorageItem("rein_sensitivity", String(sensitivityVal))
		setLocalStorageItem("rein_invert", JSON.stringify(invertedScrollVal))

		if (timerRef.current) clearTimeout(timerRef.current)
		timerRef.current = setTimeout(() => {
			sendClientInputConfig(authToken, {
				sensitivity: sensitivityVal,
				invertScroll: invertedScrollVal,
			}).catch((err) => console.error("Error updating config:", err))
		}, 300)
	}

	useEffect(() => {
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current)
		}
	}, [])

	// Effect: Theme
	useEffect(() => {
		if (typeof window === "undefined") return
		setLocalStorageItem(APP_CONFIG.THEME_STORAGE_KEY, theme ?? "dracula")
		document.documentElement.setAttribute("data-theme", theme ?? "dracula")
	}, [theme])

	const handleMirrorPausedChange = (val: boolean) => {
		setMirrorPaused(val)
		setLocalStorageItem("rein_mirror_paused", JSON.stringify(val))
	}
	const handleInteractionModeChange = (val: boolean) => {
		if (setLocalStorageItem("rein_mouse_mode", JSON.stringify(val))) {
			setMouseMode(val)
		}
	}

	const handleAudioMutedChange = (val: boolean) => {
		setAudioMuted(val)
		setLocalStorageItem("rein_audio_muted", JSON.stringify(val))
	}

	const handleKeepAwakeChange = (val: boolean) => {
		setKeepAwake(val)
		setLocalStorageItem("rein_keep_awake", JSON.stringify(val))
	}

	return (
		<div className="space-y-5">
			<div className="form-control w-full rounded-2xl bg-(--os-surface-2) p-4">
				<label className="label mb-3" htmlFor="sensitivity-slider">
					<span className="label-text font-semibold text-sm text-(--os-text)">
						{t("clientTab", "mouseSensitivity")}
					</span>
					<span className="font-mono text-sm font-bold text-(--os-pink)">
						{sensitivity.toFixed(1)}x
					</span>
				</label>

				<input
					type="range"
					id="sensitivity-slider"
					min="0.1"
					max="6.0"
					step="0.1"
					value={sensitivity}
					style={
						{
							"--range-pct": `${((sensitivity - 0.1) / (6.0 - 0.1)) * 100}%`,
						} as React.CSSProperties
					}
					onChange={(e) => {
						const val = Number.parseFloat(e.target.value) || 1.0
						setSensitivity(val)
						setClientConfig(val, invertScroll)
					}}
					className="os-range w-full"
				/>

				<div className="relative mt-2.5 h-4 w-full text-[11px] font-medium text-(--os-muted)">
					<span className="absolute left-0">{t("clientTab", "slow")}</span>
					<span
						className="absolute -translate-x-1/2"
						style={{ left: `${((1.0 - 0.1) / (6.0 - 0.1)) * 100}%` }}
					>
						{t("clientTab", "default")}
					</span>
					<span className="absolute right-0">{t("clientTab", "fast")}</span>
				</div>
			</div>

			{/* Grouped OS-style toggle list */}
			<div className="rounded-2xl bg-(--os-surface-2) divide-y divide-(--os-divider) overflow-hidden">
				<SettingToggle
					id="invert-scroll-toggle"
					icon={<MouseIcon />}
					iconBg="#B5A2F5"
					label={t("clientTab", "invertScroll")}
					description={
						invertScroll
							? t("clientTab", "traditionalScrolling")
							: t("clientTab", "naturalScrolling")
					}
					checked={invertScroll}
					onChange={(val) => {
						setInvertScroll(val)
						setClientConfig(sensitivity, val)
					}}
				/>

				<SettingToggle
					id="stop-mirror-toggle"
					icon={<MonitorOff size={18} aria-hidden="true" />}
					iconBg="#F47AC1"
					label={t("clientTab", "stopMirror")}
					description={
						mirrorPaused
							? t("clientTab", "resumeMirrorDesc")
							: t("clientTab", "stopMirrorDesc")
					}
					checked={mirrorPaused}
					onChange={handleMirrorPausedChange}
				/>

				<SettingToggle
					id="mute-audio-toggle"
					icon={<VolumeX size={18} aria-hidden="true" />}
					iconBg="#F6AD7B"
					label={t("clientTab", "muteAudio")}
					description={
						audioMuted
							? t("clientTab", "muteAudioDesc")
							: t("clientTab", "unmuteAudioDesc")
					}
					checked={audioMuted}
					onChange={handleAudioMutedChange}
				/>
				<SettingToggle
					id="switch-interaction-mode"
					icon={<MousePointerClick size={18} aria-hidden="true" />}
					iconBg="#7FB5FF"
					label={t("clientTab", "interactionMode")}
					description={
						mouseMode
							? t("clientTab", "touchModeDesc")
							: t("clientTab", "mouseModeDesc")
					}
					checked={mouseMode}
					onChange={handleInteractionModeChange}
				/>
				<SettingToggle
					id="keep-awake-toggle"
					icon={<Sun size={18} aria-hidden="true" />}
					iconBg="#F5DF8D"
					label={t("clientTab", "keepAwake")}
					description={
						keepAwake
							? t("clientTab", "keepAwakeDesc")
							: t("clientTab", "keepAwakeDisabledDesc")
					}
					checked={keepAwake}
					onChange={handleKeepAwakeChange}
				/>
			</div>

			<div className="rounded-2xl bg-(--os-surface-2) p-4">
				<label className="label mb-3 pt-0" htmlFor="theme-picker">
					<span className="label-text font-semibold text-sm text-(--os-text)">
						{t("clientTab", "theme")}
					</span>
				</label>
				<ThemePicker value={theme ?? "dracula"} onChange={setTheme} />
			</div>

			{/* Gamepad button layout customisation */}
			<details className="collapse collapse-arrow bg-(--os-surface-2) rounded-2xl">
				<summary
					className="collapse-title text-sm font-semibold text-(--os-text) cursor-pointer select-none"
					id="gamepad-layout-section"
				>
					{t("clientTab", "gamepadButtonLayout")}
				</summary>
				<div className="collapse-content pt-1">
					<GamepadLayoutSettings />
				</div>
			</details>
		</div>
	)
}
