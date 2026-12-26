import { createFileRoute } from "@tanstack/react-router"
import QRCode from "qrcode"

import { useEffect, useRef, useState } from "react"
import { Copy, Check, Link2, Smartphone } from "lucide-react"
import { ClientTab } from "@/components/Settings/ClientTab"
import { ServerTab } from "@/components/Settings/ServerTab"
import { APP_CONFIG } from "../config"

import { t } from "../utils/i18n"
import {
	getLocalStorageItem,
	setLocalStorageItem,
} from "../utils/safeLocalStorage"

export const Route = createFileRoute("/settings")({
	component: SettingsPage,
})

const copyWithFallback = (text: string) => {
	const textArea = document.createElement("textarea")
	textArea.value = text
	textArea.setAttribute("readonly", "")
	textArea.style.position = "absolute"
	textArea.style.left = "-9999px"

	document.body.appendChild(textArea)
	textArea.select()
	textArea.setSelectionRange(0, text.length)

	try {
		return document.execCommand("copy")
	} finally {
		document.body.removeChild(textArea)
	}
}

type SettingsTab = "client" | "server"

function SettingsPage() {
	const [ip, setIp] = useState("")
	const [copied, setCopied] = useState(false)
	const [copyError, setCopyError] = useState("")
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const [activeTab, setActiveTab] = useState<SettingsTab>("client")
	const [qrData, setQrData] = useState("")
	const [authToken, setAuthToken] = useState(
		() => getLocalStorageItem("rein_auth_token") || "",
	)

	useEffect(() => {
		return () => {
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
		}
	}, [])

	// Derive URLs once at the top
	const protocol =
		typeof window !== "undefined" ? window.location.protocol : "http:"
	const portSuffix =
		typeof window !== "undefined" && window.location.port
			? `:${window.location.port}`
			: ""
	const shareUrl = ip
		? `${protocol}//${ip}${portSuffix}/trackpad${authToken ? `?token=${encodeURIComponent(authToken)}` : ""}`
		: ""

	useEffect(() => {
		const defaultIp =
			typeof window !== "undefined" ? window.location.hostname : "localhost"
		setIp(defaultIp)
	}, [])

	// Auto-generate token on settings page load (localhost only)
	useEffect(() => {
		if (typeof window === "undefined") return
		const isLocal =
			window.location.hostname === "localhost" ||
			window.location.hostname === "127.0.0.1" ||
			window.location.hostname === "::1"
		if (!isLocal) return

		let isMounted = true

		fetch("/api/auth/token", { method: "POST" })
			.then((r) => r.json())
			.then((data) => {
				if (isMounted && data.token) {
					setAuthToken(data.token)
					setLocalStorageItem("rein_auth_token", data.token)
				}
			})
			.catch((e) => console.error("Token fetch error:", e))

		return () => {
			isMounted = false
		}
	}, [])

	// Generate QR when IP changes or Token changes
	useEffect(() => {
		if (!ip || typeof window === "undefined" || !shareUrl) return

		QRCode.toDataURL(shareUrl)
			.then(setQrData)
			.catch((e) => console.error("QR Error:", e))
	}, [ip, shareUrl])

	// Effect: Auto-detect LAN IP from Server
	useEffect(() => {
		if (typeof window === "undefined") return
		const isLocal =
			window.location.hostname === "localhost" ||
			window.location.hostname === "127.0.0.1" ||
			window.location.hostname === "::1"
		if (!isLocal) return

		fetch("/api/host/ip")
			.then((res) => res.json())
			.then((data) => {
				if (data.ip) {
					setIp(data.ip)
				}
			})
			.catch((e) => console.error("IP fetch error:", e))
	}, [])

	return (
		<div className="h-full w-full overflow-y-auto md:overflow-hidden px-3 py-4 sm:px-6 sm:py-6">
			<div className="mx-auto max-w-5xl w-full rounded-3xl bg-(--os-surface) p-5 sm:p-6 pb-safe md:max-h-full md:flex md:flex-col">
				<div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_19.5rem] gap-6 items-start md:flex-1 md:min-h-0">
					{/* Left Column: Settings Form */}
					<div className="min-w-0 flex flex-col md:h-full md:min-h-0">
						<div className="flex flex-wrap items-center justify-between gap-3 mb-5 shrink-0">
							<h1 className="text-2xl font-bold tracking-tight text-(--os-text)">
								{t("settings", "title")}
							</h1>

							{/* Segmented Tab Switcher */}
							<div
								role="tablist"
								className="inline-flex gap-1 rounded-xl p-1 bg-(--os-recessed)"
							>
								<button
									type="button"
									role="tab"
									id="tab-client"
									aria-selected={activeTab === "client"}
									aria-controls="tabpanel-client"
									className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition-all duration-150 ${
										activeTab === "client"
											? "bg-(--os-pink) text-(--os-pink-fg)"
											: "text-(--os-muted) hover:text-(--os-text)"
									}`}
									onClick={() => setActiveTab("client")}
								>
									{t("settings", "clientTab")}
								</button>

								<button
									type="button"
									role="tab"
									id="tab-server"
									aria-selected={activeTab === "server"}
									aria-controls="tabpanel-server"
									className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition-all duration-150 ${
										activeTab === "server"
											? "bg-(--os-pink) text-(--os-pink-fg)"
											: "text-(--os-muted) hover:text-(--os-text)"
									}`}
									onClick={() => setActiveTab("server")}
								>
									{t("settings", "serverTab")}
								</button>
							</div>
						</div>

						<div className="rein-scroll-hidden md:flex-1 md:overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] md:pr-1">
							{/* â”€â”€ CLIENT SETTINGS TAB â”€â”€ */}
							<div
								id="tabpanel-client"
								role="tabpanel"
								aria-labelledby="tab-client"
								hidden={activeTab !== "client"}
							>
								<ClientTab authToken={authToken} />
							</div>

							{/* â”€â”€ SERVER SETTINGS TAB â”€â”€ */}
							<div
								id="tabpanel-server"
								role="tabpanel"
								aria-labelledby="tab-server"
								hidden={activeTab !== "server"}
							>
								<ServerTab ip={ip} setIp={setIp} authToken={authToken} />
							</div>
						</div>
					</div>

					{/* Right Column: Compact OS Connectivity QR Widget */}
					<div className="w-full rounded-2xl bg-(--os-surface-2) p-5 flex flex-col items-center text-center">
						<div className="flex items-center gap-2.5 w-full mb-2 text-left">
							<span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-(--os-lavender) text-(--os-lavender-fg)">
								<Smartphone size={16} aria-hidden="true" />
							</span>
							<div className="min-w-0">
								<h2 className="text-sm font-bold tracking-tight text-(--os-text) leading-tight">
									{t("settings", "connectMobile")}
								</h2>
								<p className="text-xs text-(--os-muted) leading-tight mt-0.5">
									{t("settings", "scanQr")}
								</p>
							</div>
						</div>

						{qrData && (
							<div className="bg-white p-3 rounded-2xl my-3.5">
								<img
									src={qrData}
									alt="Connection QR"
									className="w-40 h-40 mix-blend-multiply"
								/>
							</div>
						)}

						<div className="flex flex-col gap-2 w-full items-center">
							{/* Recessed URL + solid tactile copy button */}
							<div className="flex items-center gap-2 w-full bg-(--os-recessed) rounded-xl pl-3 pr-1.5 py-1.5">
								<Link2
									size={14}
									className="shrink-0 text-(--os-muted)"
								/>
								<span
									className="flex-1 font-mono text-xs text-(--os-text) min-w-0 text-left"
									style={{
										whiteSpace: "nowrap",
										overflow: "hidden",
										textOverflow: "ellipsis",
									}}
								>
									{ip ? `${ip}${portSuffix}/trackpad` : ""}
								</span>
								<button
									type="button"
									className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-150 active:scale-95 ${
										copied
											? "bg-success text-success-content"
											: "bg-(--os-pink) text-(--os-pink-fg) hover:opacity-90"
									}`}
									onClick={async () => {
										setCopyError("")
										try {
											if (
												window.isSecureContext &&
												navigator.clipboard?.writeText
											) {
												await navigator.clipboard.writeText(shareUrl)
											} else if (!copyWithFallback(shareUrl)) {
												throw new Error("Clipboard copy failed")
											}
											setCopied(true)
											if (copyTimerRef.current)
												clearTimeout(copyTimerRef.current)
											copyTimerRef.current = setTimeout(() => {
												setCopied(false)
												copyTimerRef.current = null
											}, 1500)
										} catch (err) {
											console.error("Failed to copy URL:", err)
											if (copyTimerRef.current) {
												clearTimeout(copyTimerRef.current)
												copyTimerRef.current = null
											}
											setCopied(false)
											setCopyError(t("settings", "copyFailed"))
										}
									}}
								>
									{copied ? <Check size={14} /> : <Copy size={14} />}
									{copied ? t("settings", "copied") : t("settings", "copy")}
								</button>
							</div>
							{copyError && (
								<p className="text-error text-xs text-center max-w-xs">
									{copyError}
								</p>
							)}
						</div>

						<div className="text-[11px] font-mono text-(--os-muted) pt-3">
							{t("settings", "appVersion", { version: APP_CONFIG.VERSION })}
						</div>
					</div>
				</div>
			</div>
		</div>
	)
}
