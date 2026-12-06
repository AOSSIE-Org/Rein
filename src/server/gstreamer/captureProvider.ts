/**
 * Cross-platform screen capture source provider factory and implementations.
 *
 * Selects the appropriate capture provider (DXGI for Windows, X11 or Wayland
 * Portal for Linux, AVFoundation for macOS) and supplies the GStreamer source pipeline blocks.
 */

import { execFile } from "node:child_process"
import os from "node:os"
import { promisify } from "node:util"
import logger from "../../utils/logger.ts"
import { ImplementDbus } from "./utils.ts"

const execFileAsync = promisify(execFile)
const COMPOSITOR_TIMEOUT_MS = 2000

export interface CaptureProvider {
	initialize(onFailure?: (err: Error) => void): Promise<void>
	getGStreamerSource(): Promise<string[]>
	dispose(): Promise<void>
}

export interface HeadlessDisplayHandle {
	type: "hyprland" | "sway"
	outputName: string
}

async function listCompositorOutputs(
	type: "hyprland" | "sway",
): Promise<Set<string>> {
	try {
		const [cmd, args] =
			type === "hyprland"
				? ["hyprctl", ["monitors", "-j"]]
				: ["swaymsg", ["-t", "get_outputs"]]
		const { stdout } = await execFileAsync(cmd, args, {
			encoding: "utf-8",
			timeout: COMPOSITOR_TIMEOUT_MS,
		})
		const parsed = JSON.parse(stdout) as Array<{ name?: string }>
		return new Set(
			parsed
				.map((entry) => entry.name)
				.filter((name): name is string => typeof name === "string"),
		)
	} catch {
		return new Set()
	}
}

export async function setupLinuxHeadlessDisplay(): Promise<HeadlessDisplayHandle | null> {
	if (os.platform() !== "linux") return null

	// Hyprland compositor
	if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
		try {
			const before = await listCompositorOutputs("hyprland")
			const { stdout } = await execFileAsync(
				"hyprctl",
				["output", "create", "headless"],
				{ encoding: "utf-8", timeout: COMPOSITOR_TIMEOUT_MS },
			)
			const match = stdout.trim().match(/HEADLESS-\d+/i)
			let outputName: string | undefined = match?.[0]
			if (!outputName) {
				const after = await listCompositorOutputs("hyprland")
				outputName = [...after].find(
					(name) => !before.has(name) && /^HEADLESS-\d+$/i.test(name),
				)
			}
			if (!outputName) {
				logger.warn(
					"Hyprland created headless output but name could not be determined",
				)
				return null
			}
			logger.info(`Auto-created Hyprland headless output: ${outputName}`)
			return { type: "hyprland", outputName }
		} catch (err) {
			logger.warn(`Failed to auto-create Hyprland headless output: ${err}`)
		}
	}

	// Sway / wlroots compositor
	if (process.env.SWAYSOCK) {
		try {
			const before = await listCompositorOutputs("sway")
			const { stdout } = await execFileAsync(
				"swaymsg",
				["create_output"],
				{ encoding: "utf-8", timeout: COMPOSITOR_TIMEOUT_MS },
			)
			const match = stdout.trim().match(/HEADLESS-\d+/i)
			let outputName: string | undefined = match?.[0]
			if (!outputName) {
				const after = await listCompositorOutputs("sway")
				outputName = [...after].find(
					(name) => !before.has(name) && /^HEADLESS-\d+$/i.test(name),
				)
			}
			if (!outputName) {
				logger.warn(
					"Sway created headless output but name could not be determined",
				)
				return null
			}
			logger.info(`Auto-created Sway headless output: ${outputName}`)
			return { type: "sway", outputName }
		} catch (err) {
			logger.warn(`Failed to auto-create Sway headless output: ${err}`)
		}
	}

	return null
}

export async function teardownLinuxHeadlessDisplay(
	handle: HeadlessDisplayHandle | null,
): Promise<void> {
	if (!handle) return
	try {
		if (handle.type === "hyprland") {
			await execFileAsync("hyprctl", ["output", "remove", handle.outputName], {
				timeout: COMPOSITOR_TIMEOUT_MS,
			})
			logger.info(`Removed Hyprland headless output: ${handle.outputName}`)
		} else if (handle.type === "sway") {
			await execFileAsync("swaymsg", ["output", handle.outputName, "unplug"], {
				timeout: COMPOSITOR_TIMEOUT_MS,
			})
			logger.info(`Removed Sway headless output: ${handle.outputName}`)
		}
	} catch (err) {
		logger.warn(
			`Failed to teardown headless display (${handle.outputName}): ${err}`,
		)
	}
}

export class WindowsCaptureProvider implements CaptureProvider {
	constructor(private monitorIndex = 0) {}

	public async initialize(_onFailure?: (err: Error) => void): Promise<void> {
		logger.info(`Initialized DXGI capture on monitor ${this.monitorIndex}`)
	}

	public async getGStreamerSource(): Promise<string[]> {
		return [
			"d3d11screencapturesrc",
			`monitor-index=${this.monitorIndex}`,
			"do-timestamp=true",
			"show-cursor=true",
			"!",
			"queue",
			"max-size-buffers=5",
			"leaky=downstream",
			"!",
			"d3d11convert",
			"!",
			"d3d11download",
		]
	}

	public async dispose(): Promise<void> {}
}

export class LinuxX11CaptureProvider implements CaptureProvider {
	constructor(private monitorIndex = 0) {}

	public async initialize(_onFailure?: (err: Error) => void): Promise<void> {
		if (this.monitorIndex > 0) {
			logger.warn(
				`X11 multi-monitor capture on index ${this.monitorIndex} is not ` +
					"supported; using root display capture.",
			)
		} else {
			logger.info("Initialized X11 capture")
		}
	}

	public async getGStreamerSource(): Promise<string[]> {
		const activeDisplay = process.env.DISPLAY || ":0"
		return [
			"ximagesrc",
			`display-name=${activeDisplay}`,
			"use-damage=false",
			"show-pointer=true",
		]
	}

	public async dispose(): Promise<void> {}
}

export class MacOSCaptureProvider implements CaptureProvider {
	public async initialize(_onFailure?: (err: Error) => void): Promise<void> {
		logger.info("Initialized AVFoundation capture")
	}

	public async getGStreamerSource(): Promise<string[]> {
		return ["avfvideosrc", "capture-screen=true", "capture-screen-cursor=true"]
	}

	public async dispose(): Promise<void> {}
}

export class LinuxWaylandPortalCaptureProvider implements CaptureProvider {
	private readonly dbus: ImplementDbus
	private initialized = false
	private headlessHandle: HeadlessDisplayHandle | null = null

	constructor(private displayMode: "duplicate" | "extended" = "duplicate") {
		this.dbus = new ImplementDbus(displayMode)
	}

	public async initialize(onFailure?: (err: Error) => void): Promise<void> {
		logger.info("Initializing Wayland Portal capture")
		if (this.displayMode === "extended") {
			this.headlessHandle = await setupLinuxHeadlessDisplay()
			logger.warn(
				"Wayland extended mode uses relative pointer movement; absolute pointer input is not mapped to headless output geometry.",
			)
		}
		if (onFailure) {
			this.dbus.onFailure = (err) => {
				if (this.initialized) {
					onFailure(err)
				}
			}
		}
		try {
			await this.dbus.initializeDbus()
			this.initialized = true
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error)
			logger.error(`Wayland portal initialization failed: ${msg}`)
			await teardownLinuxHeadlessDisplay(this.headlessHandle)
			this.headlessHandle = null
			throw error
		}
	}

	public async getGStreamerSource(): Promise<string[]> {
		if (this.dbus.pipewireNodeId !== null && this.dbus.pipewireNodeId > 0) {
			return [
				"pipewiresrc",
				`path=${this.dbus.pipewireNodeId}`,
				"do-timestamp=true",
			]
		}
		throw new Error("PipeWire node ID not found")
	}

	public async dispose(): Promise<void> {
		await this.dbus.dispose()
		await teardownLinuxHeadlessDisplay(this.headlessHandle)
		this.headlessHandle = null
		logger.info("Wayland portal disposed")
	}
}

export function createCaptureProvider(
	monitorIndex = 0,
	displayMode: "duplicate" | "extended" = "duplicate",
): CaptureProvider {
	const platform = os.platform()

	if (platform === "win32") {
		return new WindowsCaptureProvider(monitorIndex)
	}

	if (platform === "darwin") {
		return new MacOSCaptureProvider()
	}

	if (platform === "linux") {
		const isWayland =
			process.env.XDG_SESSION_TYPE === "wayland" ||
			!!process.env.WAYLAND_DISPLAY
		if (isWayland) {
			return new LinuxWaylandPortalCaptureProvider(displayMode)
		}
		return new LinuxX11CaptureProvider(monitorIndex)
	}

	throw new Error(`Unsupported OS platform: ${platform}`)
}
