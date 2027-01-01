import { useEffect, useRef, useState } from "react"
import { Check, TriangleAlert } from "lucide-react"
import { APP_CONFIG } from "../../config"
import { getAuthHeaders } from "../../utils/authHeaders"
import { t } from "../../utils/i18n"

export type StreamQuality = "performance" | "intermediate" | "quality"

export interface ServerTabProps {
	ip: string
	setIp: (ip: string) => void
	authToken: string
}

export function ServerTab({ ip, setIp, authToken }: ServerTabProps) {
	const [frontendPort, setFrontendPort] = useState("")

	// Server GStreamer & file directory config
	const [streamQuality, setStreamQuality] =
		useState<StreamQuality>("performance")
	const [framerate, setFramerate] = useState<number | null>(null)
	const [uploadDir, setUploadDir] = useState("")
	const [serverConfigSaved, setServerConfigSaved] = useState(false)
	const [serverConfigSaving, setServerConfigSaving] = useState(false)
	const [justSaved, setJustSaved] = useState(false)
	const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	useEffect(() => {
		return () => {
			if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
		}
	}, [])

	// Track if any server setting changed from the loaded values
	const [loadedStreamQuality, setLoadedStreamQuality] =
		useState<StreamQuality>("performance")
	const [loadedFramerate, setLoadedFramerate] = useState<number | null>(null)
	const [loadedPort, setLoadedPort] = useState("")
	const [loadedUploadDir, setLoadedUploadDir] = useState("")

	const qualityOptions: {
		value: StreamQuality
		label: string
		desc: string
	}[] = [
		{
			value: "performance",
			label: t("serverTab", "qualityPerformance"),
			desc: t("serverTab", "qualityPerformanceDesc"),
		},
		{
			value: "intermediate",
			label: t("serverTab", "qualityBalanced"),
			desc: t("serverTab", "qualityBalancedDesc"),
		},
		{
			value: "quality",
			label: t("serverTab", "qualityQuality"),
			desc: t("serverTab", "qualityQualityDesc"),
		},
	]

	const serverConfigChanged =
		streamQuality !== loadedStreamQuality ||
		framerate !== loadedFramerate ||
		uploadDir !== loadedUploadDir ||
		(frontendPort.trim() !== "" && frontendPort.trim() !== loadedPort)

	useEffect(() => {
		if (typeof window !== "undefined") {
			setFrontendPort(window.location.port)
			setLoadedPort(window.location.port)
		}
	}, [])

	// Load server config (framerate, streamQuality, frontendPort, uploadDir) from API
	useEffect(() => {
		if (typeof window === "undefined") return
		fetch("/api/config", {
			headers: getAuthHeaders(authToken),
			redirect: "error",
		})
			.then((r) => r.json())
			.then((data) => {
				if (data.ok && data.config) {
					const q: StreamQuality =
						data.config.streamQuality === "intermediate" ||
						data.config.streamQuality === "quality"
							? data.config.streamQuality
							: "performance"
					setStreamQuality(q)
					setLoadedStreamQuality(q)
					const fr =
						typeof data.config.framerate === "number"
							? data.config.framerate
							: null
					setFramerate(fr)
					setLoadedFramerate(fr)

					if (data.config.frontendPort) {
						const portStr = String(data.config.frontendPort)
						setFrontendPort(portStr)
						setLoadedPort(portStr)
					}

					if (data.config.uploadDir) {
						setUploadDir(data.config.uploadDir)
						setLoadedUploadDir(data.config.uploadDir)
					}
				}
			})
			.catch((e) => console.error("Config fetch error:", e))
	}, [authToken])

	const handleSaveServerConfig = () => {
		if (serverConfigSaving || !serverConfigChanged) return
		const trimmedPort = frontendPort.trim()
		let portPayload: { frontendPort?: number } = {}
		if (trimmedPort !== "") {
			if (!/^\d+$/.test(trimmedPort)) {
				alert(t("serverTab", "invalidPortAlert"))
				return
			}
			const port = Number.parseInt(trimmedPort, 10)
			if (!Number.isFinite(port) || port < 1 || port > 65535) {
				alert(t("serverTab", "invalidPortAlert"))
				return
			}
			portPayload = { frontendPort: port }
		}
		setServerConfigSaving(true)
		fetch("/api/config", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				...getAuthHeaders(authToken),
			},
			redirect: "error",
			body: JSON.stringify({
				...portPayload,
				streamQuality,
				framerate,
				// An empty uploadDir resets it, so only send it when it was edited
				...(uploadDir !== loadedUploadDir ? { uploadDir } : {}),
			}),
		})
			.then((r) => r.json())
			.then((data) => {
				setServerConfigSaving(false)
				if (data.ok) {
					setServerConfigSaved(true)
					setLoadedStreamQuality(streamQuality)
					setLoadedFramerate(framerate)
					setLoadedUploadDir(uploadDir)
					setFrontendPort(trimmedPort)
					if (trimmedPort !== "") setLoadedPort(trimmedPort)
					setJustSaved(true)
					if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
					savedTimerRef.current = setTimeout(() => setJustSaved(false), 1800)
				} else {
					alert(
						t("serverTab", "saveConfigFailed", {
							error: data.error || t("serverTab", "unknownError"),
						}),
					)
				}
			})
			.catch((err) => {
				setServerConfigSaving(false)
				alert(t("serverTab", "connectServerFailed", { error: String(err) }))
			})
	}

	return (
		<div className="space-y-8">
			{/* Restart notice */}
			{serverConfigSaved && (
				<div className="alert alert-warning shadow-lg">
					<TriangleAlert className="w-5 h-5 shrink-0" />
					<span className="text-sm font-medium">
						{t("serverTab", "restartRequired")}
					</span>
				</div>
			)}

			{/* Stream Quality */}
			<div className="form-control w-full">
				<div className="label mb-3">
					<span className="label-text font-medium">
						{t("serverTab", "streamQuality")}
					</span>
				</div>
				<div className="rounded-2xl bg-(--os-surface-2) divide-y divide-(--os-divider) overflow-hidden">
					{qualityOptions.map((opt) => (
						<label
							key={opt.value}
							htmlFor={`quality-${opt.value}`}
							className="flex items-start gap-3.5 px-4 py-3.5 cursor-pointer transition-colors duration-150 hover:bg-(--os-surface)/40"
						>
							<input
								id={`quality-${opt.value}`}
								type="radio"
								name="stream-quality"
								className="radio radio-primary radio-sm mt-0.5"
								value={opt.value}
								checked={streamQuality === opt.value}
								onChange={() => setStreamQuality(opt.value)}
							/>
							<div className="min-w-0">
								<div className="font-semibold text-sm text-(--os-text)">
									{opt.label}
								</div>
								<div className="text-xs text-(--os-muted)">{opt.desc}</div>
							</div>
						</label>
					))}
				</div>
			</div>

			{/* Frame Rate */}
			<div className="form-control w-full rounded-2xl bg-(--os-surface-2) p-4">
				<label className="label mb-3" htmlFor="framerate-slider">
					<span className="label-text font-semibold text-sm text-(--os-text)">
						{t("serverTab", "limitFramerate")}
					</span>
				</label>

				<input
					id="framerate-slider"
					type="range"
					min="0"
					max="4"
					step="1"
					value={
						framerate === null
							? 4
							: ({ 24: 0, 30: 1, 60: 2, 120: 3 }[framerate] ?? 0)
					}
					style={
						{
							"--range-pct": `${
								((framerate === null
									? 4
									: ({ 24: 0, 30: 1, 60: 2, 120: 3 }[framerate] ?? 0)) /
									4) *
								100
							}%`,
						} as React.CSSProperties
					}
					onChange={(e) => {
						const value = Number.parseInt(e.target.value, 10)
						const rates: Array<number | null> = [24, 30, 60, 120, null]
						setFramerate(rates[value] ?? null)
					}}
					className="os-range w-full"
				/>

				<div className="mt-2.5 flex w-full justify-between px-1 text-[11px] font-medium text-(--os-muted)">
					<span>24 FPS</span>
					<span>30 FPS</span>
					<span>60 FPS</span>
					<span>120 FPS</span>
					<span>{t("serverTab", "noLimit")}</span>
				</div>
			</div>

			{/* Server IP */}
			<div className="form-control w-full">
				<label className="label mb-3" htmlFor="server-ip-input">
					<span className="label-text font-medium">
						{t("serverTab", "serverIp")}
					</span>
				</label>

				<input
					id="server-ip-input"
					type="text"
					placeholder="192.168.1.X"
					aria-describedby="server-ip-help"
					className="input w-full rounded-xl border-0 bg-(--os-recessed) text-(--os-text) placeholder:text-(--os-muted)"
					value={ip}
					onChange={(e) => setIp(e.target.value)}
				/>

				<p id="server-ip-help" className="mt-1 text-xs opacity-50">
					{t("serverTab", "lanIpHelp")}
				</p>
			</div>
			<div className="flex items-center gap-2.5 rounded-xl bg-(--os-surface-2) px-3.5 py-2.5 text-xs text-(--os-muted)">
				<TriangleAlert className="w-4 h-4 text-warning shrink-0" />
				<span>
					{t("serverTab", "firewallAlert", {
						port: frontendPort || APP_CONFIG.PORT,
					})}
				</span>
			</div>
			{/* Port */}
			<div className="form-control w-full">
				<label className="label mb-3" htmlFor="port-input">
					<span className="label-text font-medium">
						{t("serverTab", "port")}
					</span>
				</label>
				<input
					id="port-input"
					type="text"
					placeholder={String(APP_CONFIG.PORT)}
					className="input w-full rounded-xl border-0 bg-(--os-recessed) text-(--os-text) placeholder:text-(--os-muted)"
					value={frontendPort}
					onChange={(e) => setFrontendPort(e.target.value)}
				/>
			</div>
			<div className="flex items-center gap-2.5 rounded-xl bg-(--os-surface-2) px-3.5 py-2.5 text-xs text-(--os-muted)">
				<TriangleAlert className="w-4 h-4 text-warning shrink-0" />
				<span>{t("serverTab", "restartWarningAlert")}</span>
			</div>
			{/* Shared Upload Directory */}
			<div className="form-control w-full">
				<label className="label mb-3" htmlFor="upload-dir-input">
					<span className="label-text font-medium">
						{t("serverTab", "sharedDirectory")}
					</span>
				</label>
				<input
					id="upload-dir-input"
					type="text"
					placeholder={t("serverTab", "sharedDirectoryPlaceholder")}
					aria-describedby="upload-dir-help"
					className="input w-full rounded-xl border-0 bg-(--os-recessed) text-(--os-text) placeholder:text-(--os-muted)"
					value={uploadDir}
					onChange={(e) => setUploadDir(e.target.value)}
				/>
				<p
					id="upload-dir-help"
					className="mt-1.5 text-xs text-(--os-muted) whitespace-normal break-words"
				>
					{t("serverTab", "sharedDirectoryHelp")}
				</p>
			</div>
			{/* Save Config â€” only visible in Server tab */}
			<button
				type="button"
				id="save-server-config-btn"
				className={`inline-flex items-center justify-center gap-2 h-11 px-4 w-full rounded-2xl border-0 font-semibold text-sm transition-all duration-150 ${
					serverConfigSaving
						? "bg-(--os-surface-2) text-(--os-text) cursor-wait"
						: justSaved && !serverConfigChanged
							? "bg-success text-success-content cursor-default"
							: serverConfigChanged
								? "bg-(--os-pink) text-(--os-pink-fg) hover:brightness-105 active:scale-98 cursor-pointer"
								: "bg-(--os-switch-off) text-(--os-muted) cursor-not-allowed"
				}`}
				disabled={!serverConfigChanged || serverConfigSaving}
				onClick={handleSaveServerConfig}
			>
				{serverConfigSaving ? (
					<>
						<span className="loading loading-spinner loading-sm" />
						{t("serverTab", "saving")}
					</>
				) : justSaved && !serverConfigChanged ? (
					<>
						<Check className="size-4" />
						{t("serverTab", "saved")}
					</>
				) : (
					t("serverTab", "saveConfig")
				)}
			</button>
		</div>
	)
}
