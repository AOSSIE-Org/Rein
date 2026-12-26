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
import { RADIAL_DEFAULTS } from "../Presentation/radialController"
import {
	MonitorOff,
	VolumeX,
	Volume2,
	Vibrate,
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
	label,
	description,
	checked,
	onChange,
}: {
	id: string
	icon: React.ReactNode
	label: string
	description: string
	checked: boolean
	onChange: (next: boolean) => void
}) {
	return (
		<label
			htmlFor={id}
			className={`flex items-center gap-3 w-full px-4 py-3 rounded-xl border cursor-pointer select-none transition-all duration-200 ${
				checked
					? "bg-primary/10 border-primary/40 text-primary"
					: "bg-base-100 border-base-300 text-base-content hover:border-base-content/30"
			}`}
		>
			<span
				className={`shrink-0 transition-colors duration-200 ${checked ? "text-primary" : "text-base-content/50"}`}
			>
				{icon}
			</span>

			<span className="flex flex-col flex-1 min-w-0">
				<span className="text-sm font-semibold leading-tight">{label}</span>
				<span
					className={`text-xs leading-tight mt-0.5 transition-colors duration-200 ${checked ? "text-primary/70" : "opacity-50"}`}
				>
					{description}
				</span>
			</span>

			<input
				id={id}
				type="checkbox"
				className="toggle toggle-primary toggle-sm shrink-0"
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

	const [presentationVibration, setPresentationVibration] = useState<boolean>(
		() => getLocalStorageItem("rein_presentation_vibration") !== "false",
	)

	const [presentationSound, setPresentationSound] = useState<boolean>(
		() => getLocalStorageItem("rein_presentation_sound") === "true",
	)

	const [presentationHoldDelayMs, setPresentationHoldDelayMs] =
		useState<number>(() => {
			const saved = Number(
				getLocalStorageItem("rein_presentation_hold_delay_ms"),
			)
			return Number.isFinite(saved) && saved >= 100 && saved <= 1000
				? saved
				: RADIAL_DEFAULTS.holdDelayMs
		})

	const [presentationRepeatIntervalMs, setPresentationRepeatIntervalMs] =
		useState<number>(() => {
			const saved = Number(
				getLocalStorageItem("rein_presentation_repeat_interval_ms"),
			)
			return Number.isFinite(saved) && saved >= 50 && saved <= 600
				? saved
				: RADIAL_DEFAULTS.repeatIntervalMs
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

	const handlePresentationVibrationChange = (val: boolean) => {
		if (
			setLocalStorageItem("rein_presentation_vibration", JSON.stringify(val))
		) {
			setPresentationVibration(val)
		}
	}

	const handlePresentationSoundChange = (val: boolean) => {
		if (setLocalStorageItem("rein_presentation_sound", JSON.stringify(val))) {
			setPresentationSound(val)
		}
	}

	const handlePresentationHoldDelayChange = (val: number) => {
		if (setLocalStorageItem("rein_presentation_hold_delay_ms", String(val))) {
			setPresentationHoldDelayMs(val)
		}
	}

	const handlePresentationRepeatIntervalChange = (val: number) => {
		if (
			setLocalStorageItem("rein_presentation_repeat_interval_ms", String(val))
		) {
			setPresentationRepeatIntervalMs(val)
		}
	}

	return (
		<div className="space-y-8">
			<div className="form-control w-full">
				<label className="label mb-3" htmlFor="sensitivity-slider">
					<span className="label-text">
						{t("clientTab", "mouseSensitivity")}
					</span>
					<span className="label-text-alt font-mono">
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
					onChange={(e) => {
						const val = Number.parseFloat(e.target.value) || 1.0
						setSensitivity(val)
						setClientConfig(val, invertScroll)
					}}
					className="range range-primary range-sm w-full"
				/>

				<div className="mt-2 flex w-full justify-between px-2 text-xs opacity-50">
					<span>{t("clientTab", "slow")}</span>
					<span>{t("clientTab", "default")}</span>
					<span>{t("clientTab", "fast")}</span>
				</div>
			</div>

			{/* Boolean toggles — shared card-pill style */}
			<div className="flex flex-col gap-3">
				<SettingToggle
					id="invert-scroll-toggle"
					icon={<MouseIcon />}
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

			<div className="form-control w-full">
				<label className="label mb-3" htmlFor="theme-picker">
					<span className="label-text">{t("clientTab", "theme")}</span>
				</label>
				<ThemePicker value={theme ?? "dracula"} onChange={setTheme} />
			</div>

			{/* Gamepad button layout customisation */}
			<details className="collapse collapse-arrow border border-base-300 bg-base-100 rounded-box">
				<summary
					className="collapse-title text-sm font-medium cursor-pointer select-none"
					id="gamepad-layout-section"
				>
					{t("clientTab", "gamepadButtonLayout")}
				</summary>
				<div className="collapse-content pt-2">
					<GamepadLayoutSettings />
				</div>
			</details>

			{/* Presentation mode settings */}
			<details className="collapse collapse-arrow border border-base-300 bg-base-100 rounded-box">
				<summary
					className="collapse-title text-sm font-medium cursor-pointer select-none"
					id="presentation-settings-section"
				>
					{t("clientTab", "presentationSettings")}
				</summary>
				<div className="collapse-content pt-2 flex flex-col gap-3">
					<SettingToggle
						id="presentation-vibration-toggle"
						icon={<Vibrate size={18} aria-hidden="true" />}
						label={t("presentation", "vibrationFeedback")}
						description={
							presentationVibration
								? t("presentation", "vibrationFeedbackDesc")
								: t("presentation", "vibrationFeedbackOffDesc")
						}
						checked={presentationVibration}
						onChange={handlePresentationVibrationChange}
					/>
					<SettingToggle
						id="presentation-sound-toggle"
						icon={<Volume2 size={18} aria-hidden="true" />}
						label={t("presentation", "soundFeedback")}
						description={
							presentationSound
								? t("presentation", "soundFeedbackDesc")
								: t("presentation", "soundFeedbackOffDesc")
						}
						checked={presentationSound}
						onChange={handlePresentationSoundChange}
					/>
					<div className="form-control w-full pt-1">
						<label className="label py-1" htmlFor="presentation-hold-delay">
							<span className="label-text text-sm font-medium">
								{t("presentation", "holdDelay")}
							</span>
							<span className="label-text-alt font-mono">
								{presentationHoldDelayMs} ms
							</span>
						</label>
						<input
							type="range"
							id="presentation-hold-delay"
							min="100"
							max="1000"
							step="50"
							value={presentationHoldDelayMs}
							onChange={(e) => {
								const val = Number.parseInt(e.target.value, 10)
								if (Number.isFinite(val)) {
									handlePresentationHoldDelayChange(val)
								}
							}}
							className="range range-primary range-sm w-full"
						/>
						<span className="mt-1 text-xs opacity-50">
							{t("presentation", "holdDelayDesc")}
						</span>
					</div>
					<div className="form-control w-full pt-1">
						<label
							className="label py-1"
							htmlFor="presentation-repeat-interval"
						>
							<span className="label-text text-sm font-medium">
								{t("presentation", "repeatInterval")}
							</span>
							<span className="label-text-alt font-mono">
								{presentationRepeatIntervalMs} ms
							</span>
						</label>
						<input
							type="range"
							id="presentation-repeat-interval"
							min="50"
							max="600"
							step="25"
							value={presentationRepeatIntervalMs}
							onChange={(e) => {
								const val = Number.parseInt(e.target.value, 10)
								if (Number.isFinite(val)) {
									handlePresentationRepeatIntervalChange(val)
								}
							}}
							className="range range-primary range-sm w-full"
						/>
						<span className="mt-1 text-xs opacity-50">
							{t("presentation", "repeatIntervalDesc")}
						</span>
					</div>
				</div>
			</details>
		</div>
	)
}
