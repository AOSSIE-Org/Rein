import { useCallback, useEffect, useRef, useState } from "react"
import { TriangleAlert } from "lucide-react"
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
	const [autoQuality, setAutoQuality] = useState(false)
	const [autoQualitySaving, setAutoQualitySaving] = useState(false)
	const autoQualityGen = useRef(0)
	const [recommendedQuality, setRecommendedQuality] =
		useState<StreamQuality | null>(null)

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
		(frontendPort !== "" && frontendPort !== loadedPort)

	useEffect(() => {
		if (typeof window !== "undefined") {
			setFrontendPort(window.location.port)
			setLoadedPort(window.location.port)
		}
	}, [])

	const refreshAutoQualityState = useCallback(async () => {
		const generation = autoQualityGen.current
		try {
			const res = await fetch("/api/config", {
				headers: getAuthHeaders(authToken),
				redirect: "error",
			})
			const data = (await res.json()) as {
				ok?: boolean
				config?: { autoQuality?: boolean; recommendedQuality?: StreamQuality }
			}
			if (generation !== autoQualityGen.current) return
			if (data.ok && data.config) {
				if (typeof data.config.autoQuality === "boolean") {
					setAutoQuality(data.config.autoQuality)
				}
				if (data.config.recommendedQuality) {
					setRecommendedQuality(data.config.recommendedQuality)
				}
			}
		} catch (e) {
			console.error("Auto quality config fetch error:", e)
		}
	}, [authToken])

	// Poll the server recommendation while auto quality is enabled.
	useEffect(() => {
		if (!autoQuality) return
		const timer = setInterval(() => {
			void refreshAutoQualityState()
		}, 10_000)
		return () => clearInterval(timer)
	}, [autoQuality, refreshAutoQualityState])

	// Load server config (framerate, streamQuality, frontendPort, uploadDir) from API
	useEffect(() => {
		if (typeof window === "undefined") return
		const generation = autoQualityGen.current
		fetch("/api/config", {
			headers: getAuthHeaders(authToken),
			redirect: "error",
		})
			.then((r) => r.json())
			.then((data) => {
				if (generation !== autoQualityGen.current) return
				if (data.ok && data.config) {
					const q: StreamQuality =
						data.config.streamQuality === "intermediate" ||
						data.config.streamQuality === "quality"
							? data.config.streamQuality
							: "performance"
					setStreamQuality(q)
					setLoadedStreamQuality(q)
					setAutoQuality(Boolean(data.config.autoQuality))
					setRecommendedQuality(
						data.config.recommendedQuality === "intermediate" ||
							data.config.recommendedQuality === "quality" ||
							data.config.recommendedQuality === "performance"
							? data.config.recommendedQuality
							: null,
					)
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

	const handleAutoQualityToggle = async (enabled: boolean) => {
		if (autoQualitySaving) return
		autoQualityGen.current += 1
		setAutoQualitySaving(true)
		setAutoQuality(enabled)
		try {
			const res = await fetch("/api/config", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...getAuthHeaders(authToken),
				},
				redirect: "error",
				body: JSON.stringify({ autoQuality: enabled }),
			})
			const data = (await res.json()) as {
				ok?: boolean
				error?: string
				config?: { autoQuality?: boolean }
			}
			if (!data.ok) {
				console.error("Failed to update auto quality:", data.error)
				await refreshAutoQualityState()
			} else if (typeof data.config?.autoQuality === "boolean") {
				setAutoQuality(data.config.autoQuality)
			}
			await refreshAutoQualityState()
		} catch (err) {
			console.error("Failed to update auto quality:", err)
			await refreshAutoQualityState()
		} finally {
			setAutoQualitySaving(false)
		}
	}

	const handleSaveServerConfig = () => {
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
				uploadDir,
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

			{/* Auto Quality (no restart required) */}
			<div className="form-control w-full">
				<label
					className="label cursor-pointer justify-start gap-3"
					htmlFor="auto-quality-toggle"
				>
					<input
						id="auto-quality-toggle"
						type="checkbox"
						className="toggle toggle-primary"
						checked={autoQuality}
						disabled={autoQualitySaving}
						onChange={(e) => handleAutoQualityToggle(e.target.checked)}
					/>
					<span className="label-text">
						<span className="font-medium">{t("serverTab", "autoQuality")}</span>
						<span className="block text-xs opacity-60">
							{t("serverTab", "autoQualityDesc")}
						</span>
						{autoQuality && recommendedQuality && (
							<span className="block text-xs opacity-70 mt-1">
								{t("serverTab", "recommendedQuality")}:{" "}
								{qualityOptions.find((o) => o.value === recommendedQuality)
									?.label ?? recommendedQuality}
							</span>
						)}
					</span>
				</label>
			</div>

			{/* Stream Quality */}
			<div className="form-control w-full">
				<div className="label mb-3">
					<span className="label-text font-medium">
						{t("serverTab", "streamQuality")}
					</span>
				</div>
				<div className="flex flex-col gap-2">
					{qualityOptions.map((opt) => (
						<label
							key={opt.value}
							htmlFor={`quality-${opt.value}`}
							className={[
								"flex items-start gap-3 p-3 rounded-lg border-2 cursor-pointer transition-all",
								streamQuality === opt.value
									? "border-primary bg-primary/10"
									: "border-base-300 hover:border-primary/50",
							].join(" ")}
						>
							<input
								id={`quality-${opt.value}`}
								type="radio"
								name="stream-quality"
								className="radio radio-primary mt-0.5"
								value={opt.value}
								checked={streamQuality === opt.value}
								onChange={() => setStreamQuality(opt.value)}
							/>
							<div>
								<div className="font-semibold text-sm">{opt.label}</div>
								<div className="text-xs opacity-60">{opt.desc}</div>
							</div>
						</label>
					))}
				</div>
			</div>

			{/* Frame Rate */}
			<div className="form-control w-full">
				<label className="label mb-3" htmlFor="framerate-slider">
					<span className="label-text font-medium">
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
					onChange={(e) => {
						const value = Number.parseInt(e.target.value, 10)
						const rates: Array<number | null> = [24, 30, 60, 120, null]
						setFramerate(rates[value] ?? null)
					}}
					className="range range-primary range-sm w-full"
				/>

				<div className="mt-2 flex w-full justify-between px-1 text-xs opacity-60">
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
					className="input input-bordered w-full rounded-md"
					value={ip}
					onChange={(e) => setIp(e.target.value)}
				/>

				<p id="server-ip-help" className="mt-1 text-xs opacity-50">
					{t("serverTab", "lanIpHelp")}
				</p>
			</div>
			<div className="alert alert-warning text-xs shadow-lg">
				<TriangleAlert className="w-5 h-5 shrink-0" />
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
					className="input input-bordered w-full rounded-md"
					value={frontendPort}
					onChange={(e) => setFrontendPort(e.target.value)}
				/>
			</div>
			<div className="alert alert-warning text-xs shadow-lg">
				<TriangleAlert className="w-5 h-5 shrink-0" />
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
					className="input input-bordered w-full rounded-md"
					value={uploadDir}
					onChange={(e) => setUploadDir(e.target.value)}
				/>
				<p id="upload-dir-help" className="mt-1 text-xs opacity-50">
					{t("serverTab", "sharedDirectoryHelp")}
				</p>
			</div>
			{/* Save Config — only visible in Server tab */}
			<button
				type="button"
				id="save-server-config-btn"
				className="btn btn-primary w-full rounded-md"
				disabled={!serverConfigChanged || serverConfigSaving}
				onClick={handleSaveServerConfig}
			>
				{serverConfigSaving ? (
					<>
						<span className="loading loading-spinner loading-sm" />
						{t("serverTab", "saving")}
					</>
				) : (
					t("serverTab", "saveConfig")
				)}
			</button>
		</div>
	)
}
