/**
 * Windows virtual-desktop & monitor-bounds helpers for extended-display absolute input.
 *
 * Uses Win32 GetSystemMetrics, EnumDisplayDevicesW, and EnumDisplaySettingsW
 * via koffi (lazily loaded on win32) to map normalized display coordinates into
 * the [0, 65535] MOUSEEVENTF_VIRTUALDESK coordinate space.
 */
import { createRequire } from "node:module"

export interface DisplayRect {
	left: number
	top: number
	width: number
	height: number
}

const SM_XVIRTUALSCREEN = 76
const SM_YVIRTUALSCREEN = 77
const SM_CXVIRTUALSCREEN = 78
const SM_CYVIRTUALSCREEN = 79
const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x00000001
const DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004
const ENUM_CURRENT_SETTINGS = 0xffffffff
const CCHDEVICENAME = 32
const CCHFORMNAME = 32

interface Win32DisplayApi {
	getSystemMetrics: (nIndex: number) => number
	enumDisplayDevicesW: (
		lpDevice: string | null,
		iDevNum: number,
		lpDisplayDevice: Record<string, unknown>,
		dwFlags: number,
	) => boolean
	enumDisplaySettingsW: (
		lpszDeviceName: number[],
		iModeNum: number,
		lpDevMode: Record<string, unknown>,
	) => boolean
	devSize: number
	dmSize: number
}

let cachedWin32Api: Win32DisplayApi | null | undefined

function getWin32DisplayApi(): Win32DisplayApi | null {
	if (process.platform !== "win32") return null
	if (cachedWin32Api !== undefined) return cachedWin32Api

	try {
		const req = createRequire(import.meta.url)
		const koffi = req("koffi") as typeof import("koffi")
		const user32 = koffi.load("user32.dll")

		const PointL = koffi.struct("POINTL_REIN", {
			x: "long",
			y: "long",
		})

		const DisplayDeviceW = koffi.struct("DISPLAY_DEVICEW_REIN", {
			cb: "uint32",
			DeviceName: koffi.array("uint16", CCHDEVICENAME),
			DeviceString: koffi.array("uint16", 128),
			StateFlags: "uint32",
			DeviceID: koffi.array("uint16", 128),
			DeviceKey: koffi.array("uint16", 128),
		})

		// DEVMODEW up through dmPelsWidth/dmPelsHeight (wingdi.h)
		const DevModeW = koffi.struct("DEVMODEW_REIN", {
			dmDeviceName: koffi.array("uint16", CCHDEVICENAME),
			dmSpecVersion: "uint16",
			dmDriverVersion: "uint16",
			dmSize: "uint16",
			dmDriverExtra: "uint16",
			dmFields: "uint32",
			dmPosition: PointL,
			dmDisplayOrientation: "uint32",
			dmDisplayFixedOutput: "uint32",
			dmColor: "int16",
			dmDuplex: "int16",
			dmYResolution: "int16",
			dmTTOption: "int16",
			dmCollate: "int16",
			dmFormName: koffi.array("uint16", CCHFORMNAME),
			dmLogPixels: "uint16",
			dmBitsPerPel: "uint32",
			dmPelsWidth: "uint32",
			dmPelsHeight: "uint32",
			dmDisplayFlags: "uint32",
			dmDisplayFrequency: "uint32",
			dmICMMethod: "uint32",
			dmICMIntent: "uint32",
			dmMediaType: "uint32",
			dmDitherType: "uint32",
			dmReserved1: "uint32",
			dmReserved2: "uint32",
			dmPanningWidth: "uint32",
			dmPanningHeight: "uint32",
		})

		cachedWin32Api = {
			getSystemMetrics: user32.func("int GetSystemMetrics(int nIndex)"),
			enumDisplayDevicesW: user32.func(
				"bool EnumDisplayDevicesW(str16 lpDevice, uint32 iDevNum, _Inout_ DISPLAY_DEVICEW_REIN *lpDisplayDevice, uint32 dwFlags)",
			),
			enumDisplaySettingsW: user32.func(
				"bool EnumDisplaySettingsW(const uint16 *lpszDeviceName, uint32 iModeNum, _Inout_ DEVMODEW_REIN *lpDevMode)",
			),
			devSize: koffi.sizeof(DisplayDeviceW),
			dmSize: koffi.sizeof(DevModeW),
		}
	} catch {
		cachedWin32Api = null
	}

	return cachedWin32Api
}

export function getVirtualDesktopBounds(): DisplayRect | null {
	const api = getWin32DisplayApi()
	if (!api) return null

	const left = api.getSystemMetrics(SM_XVIRTUALSCREEN)
	const top = api.getSystemMetrics(SM_YVIRTUALSCREEN)
	const width = api.getSystemMetrics(SM_CXVIRTUALSCREEN)
	const height = api.getSystemMetrics(SM_CYVIRTUALSCREEN)

	if (width <= 0 || height <= 0) return null
	return { left, top, width, height }
}

export function getMonitorBounds(monitorIndex: number): DisplayRect | null {
	const api = getWin32DisplayApi()
	if (!api) return null

	const attached: Array<{ rect: DisplayRect; isPrimary: boolean }> = []
	const { devSize, dmSize } = api

	for (let i = 0; i < 32; i++) {
		const dd: Record<string, unknown> = { cb: devSize }
		if (!api.enumDisplayDevicesW(null, i, dd, 0)) break

		const flags = typeof dd.StateFlags === "number" ? dd.StateFlags : 0
		if ((flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) === 0) continue

		const dm: Record<string, unknown> = { dmSize }
		const deviceName = dd.DeviceName as number[]
		if (!api.enumDisplaySettingsW(deviceName, ENUM_CURRENT_SETTINGS, dm)) {
			continue
		}

		const pos = dm.dmPosition as { x: number; y: number } | undefined
		const width = typeof dm.dmPelsWidth === "number" ? dm.dmPelsWidth : 0
		const height = typeof dm.dmPelsHeight === "number" ? dm.dmPelsHeight : 0
		if (!pos || width <= 0 || height <= 0) continue

		attached.push({
			rect: { left: pos.x, top: pos.y, width, height },
			isPrimary: (flags & DISPLAY_DEVICE_PRIMARY_DEVICE) !== 0,
		})
	}

	if (attached.length === 0) return null
	attached.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
	return attached[monitorIndex]?.rect ?? null
}

function clamp(val: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, val))
}

/**
 * Maps local (x, y) coordinates within a captured display into the [0, 65535]
 * Win32 MOUSEEVENTF_VIRTUALDESK coordinate space using the captured monitor's
 * rectangle and the full virtual desktop bounds.
 */
export function mapDisplayCoordsToVirtualDesktop(
	x: number,
	y: number,
	configWidth: number,
	configHeight: number,
	monitor: DisplayRect,
	virtualDesktop: DisplayRect,
): { absX: number; absY: number } {
	const normX = configWidth > 0 ? clamp(x / configWidth, 0, 1) : 0
	const normY = configHeight > 0 ? clamp(y / configHeight, 0, 1) : 0

	const virtualX = monitor.left + normX * monitor.width
	const virtualY = monitor.top + normY * monitor.height

	const rawAbsX =
		virtualDesktop.width > 0
			? ((virtualX - virtualDesktop.left) / virtualDesktop.width) * 65535
			: 0
	const rawAbsY =
		virtualDesktop.height > 0
			? ((virtualY - virtualDesktop.top) / virtualDesktop.height) * 65535
			: 0

	return {
		absX: Math.round(clamp(rawAbsX, 0, 65535)),
		absY: Math.round(clamp(rawAbsY, 0, 65535)),
	}
}
