import type React from "react"
import { useEffect, useState } from "react"
import { t } from "@/utils/i18n"
import {
	activationHandlers,
	stopAllActivationRepeats,
} from "./activationHandlers"
import {
	ArrowDown,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	CornerDownLeft,
	Pause,
	Play,
	Repeat2,
	SkipBack,
	SkipForward,
	Space,
	Volume1,
	Volume2,
	VolumeX,
} from "lucide-react"

interface ExtraKeysProps {
	sendKey: (key: string, pos?: "HOLD" | "RELEASE") => void
	onInputFocus: () => void
	orientation?: "horizontal" | "vertical"
	connected?: boolean
	repeatEnabled?: boolean
	onToggleRepeat?: () => void
}

export const ExtraKeys: React.FC<ExtraKeysProps> = ({
	sendKey,
	orientation = "horizontal",
	connected = true,
	repeatEnabled = true,
	onToggleRepeat,
}) => {
	const [isPlaying, setIsPlaying] = useState(false)

	useEffect(() => {
		if (!connected || !repeatEnabled) stopAllActivationRepeats()
	}, [connected, repeatEnabled])

	useEffect(() => stopAllActivationRepeats, [])

	const handlePlayPause = () => {
		sendKey(isPlaying ? "audiopause" : "audioplay")
		setIsPlaying(!isPlaying)
	}

	const keyGroups = [
		[
			{
				icon: <VolumeX size={16} />,
				key: "audiomute",
				type: "media",
				label: t("extraKeys", "mute"),
				repeat: false,
			},
			{
				icon: <Volume1 size={16} />,
				key: "audiovoldown",
				type: "media",
				label: t("extraKeys", "volDown"),
				repeat: true,
			},
			{
				icon: <Volume2 size={16} />,
				key: "audiovolup",
				type: "media",
				label: t("extraKeys", "volUp"),
				repeat: true,
			},
			{
				icon: <SkipBack size={16} />,
				key: "audioprev",
				type: "media",
				label: t("extraKeys", "prev"),
				repeat: false,
			},
			{
				icon: isPlaying ? <Pause size={16} /> : <Play size={16} />,
				action: handlePlayPause,
				key: "playpause",
				type: "media",
				label: t("extraKeys", "playPause"),
				repeat: false,
			},
			{
				icon: <SkipForward size={16} />,
				key: "audionext",
				type: "media",
				label: t("extraKeys", "next"),
				repeat: false,
			},
		],
		[
			{
				label: t("extraKeys", "esc"),
				key: "escape",
				type: "action",
				repeat: false,
			},
			{
				label: t("extraKeys", "tab"),
				key: "tab",
				type: "action",
				repeat: true,
			},
			{
				label: t("extraKeys", "ptrSc"),
				key: "printscreen",
				type: "action",
				repeat: false,
			},
			{
				label: t("extraKeys", "end"),
				key: "end",
				type: "action",
				repeat: false,
			},
			{
				label: t("extraKeys", "pgUp"),
				key: "pageup",
				type: "action",
				repeat: true,
			},
			{
				label: t("extraKeys", "pgDn"),
				key: "pagedown",
				type: "action",
				repeat: true,
			},
		],
		[
			{
				label: t("extraKeys", "meta"),
				key: "meta",
				type: "mod",
				repeat: false,
			},
			{ label: t("extraKeys", "alt"), key: "alt", type: "mod", repeat: false },
			{
				icon: <Space size={16} />,
				key: "space",
				type: "action",
				label: t("extraKeys", "space"),
				repeat: true,
			},
			{
				label: t("extraKeys", "shift"),
				key: "shift",
				type: "mod",
				repeat: false,
			},
			{
				icon: <ArrowUp size={16} />,
				key: "arrowup",
				type: "arrow",
				label: t("extraKeys", "up"),
				repeat: true,
			},
			{
				icon: <CornerDownLeft size={16} />,
				key: "enter",
				type: "action",
				label: t("extraKeys", "enter"),
				repeat: true,
			},
		],
		[
			{
				label: t("extraKeys", "ctrl"),
				key: "control",
				type: "mod",
				repeat: false,
			},
			{
				label: t("extraKeys", "menu"),
				key: "menu",
				type: "mod",
				repeat: false,
			},
			{
				label: t("extraKeys", "del"),
				key: "delete",
				type: "action",
				repeat: true,
			},
			{
				icon: <ArrowLeft size={16} />,
				key: "arrowleft",
				type: "arrow",
				label: t("extraKeys", "left"),
				repeat: true,
			},
			{
				icon: <ArrowDown size={16} />,
				key: "arrowdown",
				type: "arrow",
				label: t("extraKeys", "down"),
				repeat: true,
			},
			{
				icon: <ArrowRight size={16} />,
				key: "arrowright",
				type: "arrow",
				label: t("extraKeys", "right"),
				repeat: true,
			},
		],
		[
			{ label: "F1", key: "f1", type: "fn", repeat: false },
			{ label: "F2", key: "f2", type: "fn", repeat: false },
			{ label: "F3", key: "f3", type: "fn", repeat: false },
			{ label: "F4", key: "f4", type: "fn", repeat: false },
			{ label: "F5", key: "f5", type: "fn", repeat: false },
			{ label: "F6", key: "f6", type: "fn", repeat: false },
		],
		[
			{ label: "F7", key: "f7", type: "fn", repeat: false },
			{ label: "F8", key: "f8", type: "fn", repeat: false },
			{ label: "F9", key: "f9", type: "fn", repeat: false },
			{ label: "F10", key: "f10", type: "fn", repeat: false },
			{ label: "F11", key: "f11", type: "fn", repeat: false },
			{ label: "F12", key: "f12", type: "fn", repeat: false },
		],
	]

	const keyGroupsVertical = [
		keyGroups[0],
		[
			...keyGroups[1],
			{
				icon: <Space size={16} />,
				key: "space",
				type: "action",
				label: t("extraKeys", "space"),
				repeat: true,
			},
			{
				label: t("extraKeys", "meta"),
				key: "meta",
				type: "mod",
				repeat: false,
			},
			{ label: t("extraKeys", "alt"), key: "alt", type: "mod", repeat: false },
			{
				label: t("extraKeys", "shift"),
				key: "shift",
				type: "mod",
				repeat: false,
			},
			{
				label: t("extraKeys", "ctrl"),
				key: "control",
				type: "mod",
				repeat: false,
			},
			{
				label: t("extraKeys", "menu"),
				key: "menu",
				type: "mod",
				repeat: false,
			},
		],
		[
			{
				label: t("extraKeys", "del"),
				key: "delete",
				type: "action",
				repeat: true,
			},
			{
				icon: <ArrowUp size={16} />,
				key: "arrowup",
				type: "arrow",
				label: t("extraKeys", "up"),
				repeat: true,
			},
			{
				icon: <CornerDownLeft size={16} />,
				key: "enter",
				type: "action",
				label: t("extraKeys", "enter"),
				repeat: true,
			},
			{
				icon: <ArrowLeft size={16} />,
				key: "arrowleft",
				type: "arrow",
				label: t("extraKeys", "left"),
				repeat: true,
			},
			{
				icon: <ArrowDown size={16} />,
				key: "arrowdown",
				type: "arrow",
				label: t("extraKeys", "down"),
				repeat: true,
			},
			{
				icon: <ArrowRight size={16} />,
				key: "arrowright",
				type: "arrow",
				label: t("extraKeys", "right"),
				repeat: true,
			},
		],
		[...keyGroups[4], ...keyGroups[5]],
	]

	const getBtnClass = (type?: string) => {
		switch (type) {
			case "arrow":
				return "btn-primary"
			case "mod":
				return "btn-secondary font-bold"
			case "fn":
				return "btn-neutral btn-outline text-xs"
			case "media":
				return "btn-accent"
			case "action":
				return "btn-neutral"
			default:
				return "btn-neutral"
		}
	}

	const renderKey = (k: {
		icon?: React.ReactNode
		key: string
		type?: string
		label?: string
		action?: () => void
		repeat: boolean
	}) => {
		const trigger = () => {
			if (k.action) k.action()
			else if (k.key) sendKey(k.key)
		}

		const holdOpts =
			k.repeat && k.key
				? {
						onHold: () => sendKey(k.key, "HOLD"),
						onRelease: () => sendKey(k.key, "RELEASE"),
						repeat: repeatEnabled,
					}
				: undefined

		return (
			<button
				type="button"
				key={k.key}
				className={`btn btn-xs h-10 min-h-0 w-full rounded-md shadow-sm ${getBtnClass(k.type)} flex items-center justify-center p-0`}
				{...activationHandlers(trigger, holdOpts)}
				aria-label={k.label || k.key}
			>
				{k.icon || k.label || k.key}
			</button>
		)
	}
	const repeatToggle = (
		<button
			type="button"
			className={`btn btn-xs h-8 gap-1.5 ${repeatEnabled ? "btn-primary" : "btn-ghost border border-base-300"}`}
			onClick={onToggleRepeat}
			aria-pressed={repeatEnabled}
			aria-label={
				repeatEnabled ? t("extraKeys", "repeatOn") : t("extraKeys", "repeatOff")
			}
		>
			<Repeat2 size={14} />
			{repeatEnabled ? t("extraKeys", "repeatOn") : t("extraKeys", "repeatOff")}
		</button>
	)

	if (orientation === "vertical") {
		return (
			<div className="flex flex-col gap-4 w-full">
				<div className="flex justify-end">{repeatToggle}</div>
				{keyGroupsVertical.map((group, _i) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: vertical key groups are stateless layout wrappers
						key={_i}
						className="grid grid-cols-3 gap-1.5 w-full"
					>
						{group.map((k) => renderKey(k))}
					</div>
				))}
			</div>
		)
	}
	const keys = keyGroups.flat()
	return (
		<div className="flex flex-col gap-1 w-full bg-base-100">
			<div className="flex justify-end pr-1 pt-1">{repeatToggle}</div>
			<div className="grid grid-cols-6 grid-rows-6 gap-1 p-1 w-full">
				{keys.map((k) => renderKey(k))}
			</div>
		</div>
	)
}
