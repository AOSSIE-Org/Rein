/**
 * Lightweight internationalization resource layer.
 */

export const i18n = {
	en: {
		nav: {
			trackpad: "Trackpad",
			gamepad: "GamePad",
			settings: "Settings",
			sendFile: "Send Files",
			logoAlt: "Rein logo",
		},
		themePicker: {
			selectTheme: "Select {theme} theme",
			themes: {
				dracula: "Dracula",
				night: "Night",
				sunset: "Sunset",
				forest: "Forest",
				cupcake: "Cupcake",
				nord: "Nord",
				lofi: "Lo-Fi",
				lemonade: "Lemonade",
			},
		},
		clientTab: {
			keepAwakeFailed:
				"Could not keep the screen awake. Your device may sleep. Tap to retry.",
			mouseSensitivity: "Mouse Sensitivity",
			slow: "Slow",
			default: "Default",
			fast: "Fast",
			invertScroll: "Invert Scroll",
			traditionalScrolling: "Traditional scrolling enabled",
			naturalScrolling: "Natural scrolling",
			theme: "Theme",
			gamepadButtonLayout: "Gamepad Button Layout",
			stopMirror: "Stop Screen Mirror",
			stopMirrorDesc: "Hides the remote screen",
			resumeMirrorDesc: "Screen mirror is hidden",
			muteAudio: "Mute Audio",
			muteAudioDesc: "Stream audio is muted",
			unmuteAudioDesc: "Stream audio is playing",
			interactionMode: "Toggle Interaction Mode",
			mouseModeDesc: "Interactions will behave like a trackpad",
			touchModeDesc: "Interactions will behave like a touchscreen",
			keepAwake: "Keep Screen Awake",
			keepAwakeDesc: "Screen will stay awake while the remote is active",
			keepAwakeDisabledDesc:
				"Screen will turn off according to system settings",
		},
		gamepad: {
			buttonLayoutPreview: "Button Layout Preview",
			resetAll: "Reset All",
			screenMirrorPreview: "Screen Mirror Preview",
			dragInstruction:
				"Drag any group directly on the preview to reposition it.",
			scale: "Scale",
			reset: "Reset",
			small: "Small",
			defaultSize: "Default",
			large: "Large",
			xPosition: "X Position",
			yPosition: "Y Position",
			leftShoulder: "LT / LB",
			rightShoulder: "RT / RB",
			dpad: "D-Pad",
			leftStick: "Left Stick",
			rightStick: "Right Stick",
			startSelect: "Select / Start",
			faceButtons: "Face Buttons",
			gamepadButtonAriaLabel: "Gamepad {label}",
			lt: "LT",
			lb: "LB",
			rt: "RT",
			rb: "RB",
			select: "select",
			start: "start",
		},
		serverTab: {
			streamQuality: "Stream Quality",
			qualityPerformance: "Performance",
			qualityPerformanceDesc:
				"Ultrafast encode \u00b7 Best for low-end hardware",
			qualityBalanced: "Balanced",
			qualityBalancedDesc: "Superfast encode \u00b7 Good quality & latency",
			qualityQuality: "Quality",
			qualityQualityDesc: "Fast encode \u00b7 Best visual fidelity",
			limitFramerate: "Limit Frame Rate",
			noLimit: "No Limit",
			serverIp: "Server IP (for Remote)",
			lanIpHelp: "This Computer's LAN IP",
			port: "Port",
			firewallAlert:
				"Important: Ensure port {port} is allowed in your computer's firewall!",
			restartWarningAlert:
				"Important: Any changes made to the server requires a restart and clicking save config will restart the server!",
			restartRequired:
				"Server config saved. Please restart Rein for the changes to take effect.",
			saveConfig: "Save Config",
			saving: "Saving\u2026",
			invalidPortAlert: "Please enter a valid port number (1\u201365535).",
			sharedDirectory: "Shared Download & Upload Directory",
			sharedDirectoryHelp:
				"Directory on the host server where files uploaded by connected devices will be stored.",
			sharedDirectoryPlaceholder: "Default: Downloads/ReinShared",
			displaySource: "Operating Mode",
			displaySourceHelp:
				"Choose whether to mirror the host's existing desktop or connect " +
				"to an independent workspace.",
			displayPrimary: "Screen Mirroring (Default)",
			displayPrimaryDesc:
				"Preserve the current behavior, where clients view and interact " +
				"with the host's existing desktop.",
			displaySecondary: "Workspace / Extension Mode",
			displaySecondaryDesc:
				"Allow clients to connect to an independent workspace managed " +
				"by the host operating system.",
			displayDriverNotice:
				"Note: Workspace / Extension Mode requires a secondary display or " +
				"virtual display driver. If not detected, Rein streams the " +
				"primary desktop.",
			displayActive: "Active",
			clientConnected: "Connected",
			clientConnecting: "Connecting",
			waitingForClients: "Waiting for clients",
			saveConfigFailed: "Failed to save configuration: {error}",
			connectServerFailed: "Failed to connect to the server: {error}",
			unknownError: "Unknown error",
		},
		controlBar: {
			scrollMode: "Toggle scroll",
			leftClick: "Left click",
			rightClick: "Right click",
			copy: "Copy",
			paste: "Paste",
			keyboard: "Keyboard",
			modifier: "Modifier",
			press: "Press",
			release: "Release",
			hold: "Hold",
		},
		buffer: {
			hold: "HOLD",
		},
		touchArea: {
			scrollMode: "Scroll Mode",
			touchArea: "Touch Area",
		},
		trackpad: {
			scrollActive: "SCROLL Active",
		},
		extraKeys: {
			mute: "Mute",
			volDown: "Vol Down",
			volUp: "Vol Up",
			prev: "Previous",
			playPause: "Play/Pause",
			next: "Next",
			esc: "Esc",
			tab: "Tab",
			ptrSc: "PtrSc",
			end: "End",
			pgUp: "PgUp",
			pgDn: "PgDn",
			meta: "Meta",
			alt: "Alt",
			space: "Space",
			shift: "Shift",
			up: "Up",
			enter: "Enter",
			ctrl: "Ctrl",
			menu: "Menu",
			del: "Del",
			left: "Left",
			down: "Down",
			right: "Right",
		},
		settings: {
			title: "Settings",
			clientTab: "Client Settings",
			serverTab: "Server Settings",
			copy: "Copy",
			copied: "Copied to Clipboard!",
			appVersion: "Rein Remote v{version}",
			copyFailed:
				"Could not copy the link automatically. Please copy it manually.",
			noOnscreenKeyboard: "No on-screen keyboard found",
			connectMobile: "Connect Mobile",
			scanQr: "Scan to open remote",
		},
		screenMirror: {
			ariaLabel: "Remote desktop screen share",
			disabled: "Screen mirror is disabled",
			connecting: "Connecting to host...",
			disconnected: "Disconnected from host",
			connectedButNoVideo: "Establishing stream...",
			establishingSecure: "Establishing secure connection",
			settingUpScreen: "Setting up screen sharing",
			checkNetwork: "Attempting to connect to the host.",
			establishingConnection: "Establishing Connection",
			negotiatingWebRtc: "Negotiating WebRTC session, please wait\u2026",
			mouseLockedHint: "Mouse locked. Press {key} to unlock.",
			enterFullscreen: "Enter Fullscreen",
			exitFullscreen: "Exit Fullscreen",
		},
		errorComponent: {
			unknownError: "Unknown Error",
			unexpectedNetworkError: "An unexpected network error occurred.",
			connectionFailedTitle: "Connection Failed",
			connectionFailedBody: "Unable to establish WebRTC stream connection.",
			hostErrorTitle: "Host Error",
			hostErrorFallback: "The host reported an error",
			unauthorizedTitle: "Authentication Failed",
			unauthorizedBody: "Session token is invalid or expired.",
			gstreamerCaptureError: "GStreamer Capture Error",
			captureEngineError: "Capture Engine Error",
			inputDriverError: "Input Driver Error",
			errorPrefix: "Error: ",
			reconnect: "Reconnect",
		},
		server: {
			welcomeTitle: "Welcome to Rein",
			localLabel: "Local",
			scanQr: "Scan QR code to connect the client:",
			networkLabel: "Network",
			remoteLabel: "Remote",
			debugLabel: "Debug",
			settingsLabel: "Settings",
			readyLine: "Listening for connections",
			statusLabel: "Status",
			runningLabel: "Running",
			portLabel: "Port",
		},
		debug: {
			gstreamer: "GStreamer",
			activeSessions: "Active Sessions",
			viewersSse: "Viewers (SSE)",
			inputChannels: "Input Channels",
			statusStopped: "stopped",
			statusStarting: "starting",
			statusRunning: "running",
			statusError: "error",
			network: "Network",
			allSessions: "all sessions",
			latency: "Latency",
			latencyMs: "{ms} ms",
			peakMs: "peak {ms} ms",
			videoRecv: "Video Recv",
			kbpsValue: "{val} KB/s",
			peakKbps: "peak {val} KB/s",
			inputSent: "Input Sent",
			clientSessions: "Client Sessions",
			noActiveSessions: "No active sessions",
			sessionConnected: "connected",
			sessionAnswered: "answered",
			sessionOffering: "offering",
			wsPeers: "WS peers",
			inputDc: "Input DC",
			dcOpen: "open",
			dcNone: "none",
			logConsole: "Log Console",
			serverTab: "Server ({count})",
			clientTab: "Client ({count})",
			filterPlaceholder: "Filter",
			filterAll: "ALL",
			filterInfo: "INFO",
			filterWarn: "WARN",
			filterError: "ERROR",
			clear: "Clear",
			noLogRecords: "No log records for the current filter.",
			copied: "Copied!",
			secondsAgo: "{s}s ago",
			minutesAgo: "{m}m ago",
			hoursAgo: "{h}h ago",
			yes: "yes",
			no: "no",
		},
		notFound: {
			code: "404",
			title: "Page not found",
			description:
				"The page you're looking for doesn't exist or may have been moved.",
			backToApp: "Back to Trackpad",
		},
		sendFile: {
			close: "Close",
			removeFile: "Remove file",
			download: "Download file",
			delete: "Delete file",
			fileExplorer: "File Explorer",
			upload: "Upload",
			uploadTitle: "Upload file to host",
			refreshDirectory: "Refresh directory",
			upOneFolder: "Up one folder",
			sharedRoot: "Shared Root",
			loadingFolder: "Loading folder...",
			directoryEmpty: "Directory is empty",
			folder: "Folder",
			clearSelection: "Clear selection",
			dropZoneAriaLabel: "File explorer drop zone",
			searchPlaceholder: "Search files...",
			clearSearch: "Clear search",
			noSearchResults: "No matching files or folders",
			filterSort: "Sort",
			sortBy: "Sort by",
			sortOrder: "Order",
			sortModifiedAt: "Last modified",
			sortName: "Name",
			sortSize: "Size",
			sortType: "Type",
			orderDesc: "Descending",
			orderAsc: "Ascending",
			groupRecent: "Recent",
			groupWeekAgo: "A week ago",
			groupMonthPlus: "More than a month ago",
		},
	},
} as const

export type Locale = keyof typeof i18n
export type TranslationKeys = typeof i18n.en

const currentLocale: Locale = "en"

/**
 * Basic translation helper to retrieve localized strings.
 */
export function t<
	K1 extends keyof TranslationKeys,
	K2 extends keyof TranslationKeys[K1],
>(category: K1, key: K2, params?: Record<string, string | number>): string {
	let str = ((i18n[currentLocale][category] as Record<string, string>)[
		key as unknown as string
	] ??
		(i18n.en[category] as Record<string, string>)[key as unknown as string] ??
		"") as string

	if (params) {
		for (const [pKey, pVal] of Object.entries(params)) {
			str = str.replace(new RegExp(`\\{${pKey}\\}`, "g"), String(pVal))
		}
	}

	return str
}
