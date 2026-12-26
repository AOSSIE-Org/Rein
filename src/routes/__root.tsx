import {
	HeadContent,
	Link,
	Outlet,
	Scripts,
	createRootRoute,
	useRouterState,
} from "@tanstack/react-router"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { APP_CONFIG, THEMES } from "../config"
import { getLocalStorageItem } from "../utils/safeLocalStorage"
import "../styles.css"
import {
	ConnectionProvider,
	useConnection,
} from "../contexts/ConnectionProvider"
import { DebugProvider } from "../contexts/DebugContext"
import { FileShareProvider, useFileShare } from "../contexts/FileShareContext"
import { FileShareOverlay } from "../components/FileTransfer/SendFileComponent"
import { NotFound } from "../components/NotFound/NotFound"
import {
	FolderOpen,
	Gamepad,
	MousePointer2,
	SlidersHorizontal,
} from "lucide-react"
import { t } from "../utils/i18n"
import { THEME_LIST } from "../components/ThemePicker/ThemePicker"

export const Route = createRootRoute({
	shellComponent: AppProviders,
	component: RootComponent,
	errorComponent: (props) => {
		return (
			<RootDocument>
				<div>
					{t("errorComponent", "errorPrefix")}
					{props.error instanceof Error
						? props.error.message
						: String(props.error)}
				</div>
			</RootDocument>
		)
	},
	notFoundComponent: NotFound,
})

function AppProviders({ children }: { children: React.ReactNode }) {
	return (
		<ConnectionProvider>
			<DebugProvider>
				<FileShareProvider>{children}</FileShareProvider>
			</DebugProvider>
		</ConnectionProvider>
	)
}

function RootComponent() {
	return (
		<RootDocument>
			<Outlet />
			{/* <TanStackRouterDevtools position="bottom-right" /> */}
		</RootDocument>
	)
}

function ThemeInit() {
	useEffect(() => {
		const applyTheme = () => {
			const saved = getLocalStorageItem(APP_CONFIG.THEME_STORAGE_KEY)
			const theme =
				THEME_LIST.find((t) => t.value === saved)?.value ?? THEMES.DEFAULT
			document.documentElement.setAttribute("data-theme", theme)
		}

		applyTheme()

		const onStorage = (e: StorageEvent) => {
			if (e.key === APP_CONFIG.THEME_STORAGE_KEY) {
				applyTheme()
			}
		}

		window.addEventListener("storage", onStorage)
		return () => window.removeEventListener("storage", onStorage)
	}, [])

	return null
}

function RootDocument({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en">
			<head>
				<HeadContent />
				<meta charSet="utf-8" />
				<meta
					name="viewport"
					content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=0, interactive-widget=resizes-content"
				/>
				<title>Rein Remote</title>
				<link rel="icon" type="image/svg+xml" href="/app_icon/Icon.svg" />
				<link rel="manifest" href="/manifest.json" />
			</head>
			<body className="bg-(--os-bg) text-(--os-text) overflow-hidden overscroll-none">
				<ThemeInit />
				<div className="flex flex-col h-dvh">
					<Navbar />
					<main className="flex-1 overflow-hidden relative">{children}</main>
				</div>
				<FileShareOverlay />
				<Scripts />
			</body>
		</html>
	)
}

function LatencyBadge() {
	const { latency } = useConnection()
	if (latency === null) return null

	const color =
		latency < 50
			? "text-green-400"
			: latency < 150
				? "text-yellow-400"
				: "text-red-400"

	return (
		<div
			className={`flex items-center gap-1.5 rounded-full bg-(--os-surface-2) px-2.5 py-1 ${color}`}
		>
			<div className="w-1.5 h-1.5 rounded-full bg-current" />
			<span className="text-[11px] font-mono font-semibold whitespace-nowrap">
				{latency}ms
			</span>
		</div>
	)
}

function Navbar() {
	const pathname = useRouterState({ select: (s) => s.location.pathname })
	const isExpandedWorkspace =
		pathname === "/trackpad" || pathname === "/gamepad"

	const navRef = useRef<HTMLElement | null>(null)
	const tabRefs = useRef<Record<string, HTMLAnchorElement | null>>({})
	const [pill, setPill] = useState<{
		left: number
		width: number
		ready: boolean
	}>({ left: 0, width: 0, ready: false })

	const navItems = [
		{
			to: "/trackpad",
			label: t("nav", "trackpad"),
			icon: MousePointer2,
			id: "nav-link-trackpad",
		},
		{
			to: "/gamepad",
			label: t("nav", "gamepad"),
			icon: Gamepad,
			id: "nav-link-gamepad",
		},
		{
			to: "/settings",
			label: t("nav", "settings"),
			icon: SlidersHorizontal,
			id: "nav-link-settings",
		},
	]

	useLayoutEffect(() => {
		const updatePill = () => {
			const activeEl = tabRefs.current[pathname]
			if (!activeEl) {
				setPill((prev) => (prev.ready ? { ...prev, ready: false } : prev))
				return
			}
			setPill({
				left: activeEl.offsetLeft,
				width: activeEl.offsetWidth,
				ready: true,
			})
		}

		updatePill()

		const navEl = navRef.current
		if (!navEl || typeof ResizeObserver === "undefined") return
		const observer = new ResizeObserver(updatePill)
		observer.observe(navEl)
		return () => observer.disconnect()
	}, [pathname])

	return (
		<header className="bg-(--os-bg) z-50 shrink-0 px-3 pt-2.5 pb-1 sm:px-6">
			<div
				className={`mx-auto flex w-full items-center justify-between gap-2 sm:gap-4 rounded-2xl bg-(--os-surface) px-3 py-1.5 sm:px-4 transition-[max-width] duration-400 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${
					isExpandedWorkspace ? "max-w-[100vw]" : "max-w-5xl"
				}`}
			>
				<div className="flex items-center gap-3 sm:gap-5 min-w-0">
					<Link
						to="/trackpad"
						aria-label={t("nav", "logoAlt")}
						className="group inline-flex items-center gap-2.5 rounded-xl py-1 text-(--os-text) transition-opacity duration-150 hover:opacity-85 shrink-0"
					>
						<img
							src="/app_icon/Icon512.png"
							width={28}
							height={28}
							alt=""
							className="size-7 shrink-0 object-contain transition-transform duration-150 group-hover:scale-105"
						/>
						<span className="hidden sm:inline text-[15px] font-bold tracking-tight">
							Rein
						</span>
					</Link>

					<nav
						ref={navRef}
						className="relative flex items-center gap-1 bg-(--os-recessed) p-1 rounded-xl"
					>
						<span
							aria-hidden="true"
							className="absolute top-1 bottom-1 left-0 rounded-lg bg-(--os-pink) pointer-events-none transition-[transform,width,opacity] duration-350 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
							style={{
								transform: `translateX(${pill.left}px)`,
								width: `${pill.width}px`,
								opacity: pill.ready ? 1 : 0,
							}}
						/>
						{navItems.map((item) => (
							<Link
								key={item.to}
								ref={(el) => {
									tabRefs.current[item.to] = el
								}}
								to={item.to}
								id={item.id}
								aria-label={item.label}
								className="relative z-10 inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-(--os-muted) hover:text-(--os-text) hover:bg-(--os-surface-2) transition-colors duration-150 active:scale-95 sm:px-4"
								activeProps={{
									className: pill.ready
										? "text-(--os-pink-fg)! hover:bg-transparent!"
										: "bg-(--os-pink)! text-(--os-pink-fg)!",
								}}
							>
								<item.icon className="w-4 h-4 shrink-0" aria-hidden="true" />
								<span className="hidden md:inline text-xs sm:text-[13px]">
									{item.label}
								</span>
							</Link>
						))}
					</nav>
				</div>

				<div className="flex items-center gap-2 shrink-0">
					<LatencyBadge />
					<SendFileButton />
				</div>
			</div>
		</header>
	)
}

function SendFileButton() {
	const { setOverlayOpen } = useFileShare()
	return (
		<button
			type="button"
			id="navbar-send-files-btn"
			className="inline-flex items-center justify-center size-9 rounded-full bg-(--os-surface-2) text-(--os-text) hover:bg-(--os-lavender) hover:text-(--os-lavender-fg) transition-all duration-150 active:scale-95"
			onClick={() => setOverlayOpen(true)}
			title={t("nav", "sendFile")}
			aria-label={t("nav", "sendFile")}
		>
			<FolderOpen size={17} />
		</button>
	)
}
