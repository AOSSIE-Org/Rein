/**
 * Cross-platform screen capture source provider factory and implementations.
 *
 * Selects the appropriate capture provider (DXGI for Windows, X11 or Wayland
 * Portal for Linux, AVFoundation for macOS) and supplies the GStreamer source pipeline blocks.
 */

import { execFile, execFileSync } from "node:child_process"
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

interface CompositorOutputInfo {
	name?: string
	width?: number
	height?: number
	refreshRate?: number
	scale?: number
	focused?: boolean
	current_mode?: { width?: number; height?: number; refresh?: number }
}

interface PrimaryDisplayMode {
	width: number
	height: number
	refreshRate: number
	scale: number
}

const activeHeadlessDisplays = new Map<string, HeadlessDisplayHandle>()
const pendingHeadlessCreations = new Set<{
	type: "hyprland" | "sway"
	before: Set<string>
}>()

function headlessKey(handle: HeadlessDisplayHandle): string {
	return `${handle.type}:${handle.outputName}`
}

function getTeardownCommand(handle: HeadlessDisplayHandle): [string, string[]] {
	return handle.type === "hyprland"
		? ["hyprctl", ["output", "remove", handle.outputName]]
		: ["swaymsg", ["output", handle.outputName, "unplug"]]
}

function listCompositorOutputsSync(
	type: "hyprland" | "sway",
): CompositorOutputInfo[] {
	const [cmd, args] =
		type === "hyprland"
			? ["hyprctl", ["monitors", "-j"]]
			: ["swaymsg", ["-t", "get_outputs"]]
	const stdout = execFileSync(cmd, args, {
		encoding: "utf-8",
		timeout: COMPOSITOR_TIMEOUT_MS,
	})
	const parsed = JSON.parse(stdout)
	return Array.isArray(parsed) ? (parsed as CompositorOutputInfo[]) : []
}

function reconcilePendingCreationsSync(): void {
	for (const pending of [...pendingHeadlessCreations]) {
		try {
			const details = listCompositorOutputsSync(pending.type)
			const outputName = details
				.map((entry) => entry.name)
				.filter((name): name is string => typeof name === "string")
				.find(
					(name) => !pending.before.has(name) && /^HEADLESS-\d+$/i.test(name),
				)
			pendingHeadlessCreations.delete(pending)
			if (outputName) {
				const handle: HeadlessDisplayHandle = {
					type: pending.type,
					outputName,
				}
				activeHeadlessDisplays.set(headlessKey(handle), handle)
			}
		} catch {}
	}
}

function cleanupAllHeadlessDisplaysSync(): void {
	reconcilePendingCreationsSync()
	for (const [key, handle] of activeHeadlessDisplays) {
		try {
			const [cmd, args] = getTeardownCommand(handle)
			execFileSync(cmd, args, { timeout: COMPOSITOR_TIMEOUT_MS })
			activeHeadlessDisplays.delete(key)
		} catch {}
	}
}

if (typeof process !== "undefined") {
	process.once("exit", cleanupAllHeadlessDisplaysSync)
}

async function listCompositorOutputDetails(
	type: "hyprland" | "sway",
): Promise<CompositorOutputInfo[]> {
	const [cmd, args] =
		type === "hyprland"
			? ["hyprctl", ["monitors", "-j"]]
			: ["swaymsg", ["-t", "get_outputs"]]
	const { stdout } = await execFileAsync(cmd, args, {
		encoding: "utf-8",
		timeout: COMPOSITOR_TIMEOUT_MS,
	})
	const parsed = JSON.parse(stdout)
	return Array.isArray(parsed) ? (parsed as CompositorOutputInfo[]) : []
}

function extractPrimaryMode(
	outputs: CompositorOutputInfo[],
): PrimaryDisplayMode | null {
	const physical = outputs.filter(
		(o) => typeof o.name === "string" && !/^HEADLESS-\d+$/i.test(o.name),
	)
	const target = physical.find((o) => o.focused) ?? physical[0]
	if (!target) return null

	const width = target.width ?? target.current_mode?.width
	const height = target.height ?? target.current_mode?.height
	if (
		typeof width !== "number" ||
		typeof height !== "number" ||
		width <= 0 ||
		height <= 0
	) {
		return null
	}

	const rawRefresh =
		target.refreshRate ??
		(typeof target.current_mode?.refresh === "number"
			? target.current_mode.refresh / 1000
			: 60)
	const refreshRate =
		typeof rawRefresh === "number" &&
		Number.isFinite(rawRefresh) &&
		rawRefresh > 0
			? Math.round(rawRefresh)
			: 60
	const scale =
		typeof target.scale === "number" &&
		Number.isFinite(target.scale) &&
		target.scale > 0
			? target.scale
			: 1

	return { width, height, refreshRate, scale }
}

async function configureHeadlessOutput(
	handle: HeadlessDisplayHandle,
	mode: PrimaryDisplayMode | null,
): Promise<void> {
	if (!mode) return
	try {
		if (handle.type === "hyprland") {
			await execFileAsync(
				"hyprctl",
				[
					"keyword",
					"monitor",
					`${handle.outputName},${mode.width}x${mode.height}@${mode.refreshRate},auto,${mode.scale}`,
				],
				{ encoding: "utf-8", timeout: COMPOSITOR_TIMEOUT_MS },
			)
		} else {
			await execFileAsync(
				"swaymsg",
				[
					"output",
					handle.outputName,
					"mode",
					`${mode.width}x${mode.height}`,
					"scale",
					String(mode.scale),
				],
				{ encoding: "utf-8", timeout: COMPOSITOR_TIMEOUT_MS },
			)
		}
	} catch (err) {
		logger.warn(
			`Failed to configure headless display (${handle.outputName}): ${err}`,
		)
	}
}

async function createCompositorHeadlessOutput(
	type: "hyprland" | "sway",
	cmd: string,
	args: string[],
): Promise<HeadlessDisplayHandle | null> {
	const beforeDetails = await listCompositorOutputDetails(type)
	const before = new Set(
		beforeDetails
			.map((entry) => entry.name)
			.filter((name): name is string => typeof name === "string"),
	)
	const primaryMode = extractPrimaryMode(beforeDetails)

	const { stdout } = await execFileAsync(cmd, args, {
		encoding: "utf-8",
		timeout: COMPOSITOR_TIMEOUT_MS,
	})
	const match = stdout.trim().match(/HEADLESS-\d+/i)
	let outputName: string | undefined = match?.[0]
	if (!outputName) {
		const pending = { type, before }
		pendingHeadlessCreations.add(pending)
		let afterDetails: CompositorOutputInfo[]
		try {
			try {
				afterDetails = await listCompositorOutputDetails(type)
			} catch {
				await new Promise((r) => setTimeout(r, 50))
				afterDetails = await listCompositorOutputDetails(type)
			}
		} finally {
			pendingHeadlessCreations.delete(pending)
		}
		outputName = afterDetails
			.map((entry) => entry.name)
			.filter((name): name is string => typeof name === "string")
			.find((name) => !before.has(name) && /^HEADLESS-\d+$/i.test(name))
	}
	if (!outputName) {
		const label = type === "hyprland" ? "Hyprland" : "Sway"
		logger.warn(
			`${label} created headless output but name could not be determined`,
		)
		return null
	}
	const handle: HeadlessDisplayHandle = { type, outputName }
	activeHeadlessDisplays.set(headlessKey(handle), handle)
	await configureHeadlessOutput(handle, primaryMode)
	const label = type === "hyprland" ? "Hyprland" : "Sway"
	logger.info(`Auto-created ${label} headless output: ${outputName}`)
	return handle
}

export async function setupLinuxHeadlessDisplay(): Promise<HeadlessDisplayHandle | null> {
	if (os.platform() !== "linux") return null

	if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
		try {
			return await createCompositorHeadlessOutput("hyprland", "hyprctl", [
				"output",
				"create",
				"headless",
			])
		} catch (err) {
			logger.warn(`Failed to auto-create Hyprland headless output: ${err}`)
		}
	}

	if (process.env.SWAYSOCK) {
		try {
			return await createCompositorHeadlessOutput("sway", "swaymsg", [
				"create_output",
			])
		} catch (err) {
			logger.warn(`Failed to auto-create Sway headless output: ${err}`)
		}
	}

	return null
}

async function removeHeadlessOutput(
	handle: HeadlessDisplayHandle,
): Promise<void> {
	try {
		const [cmd, args] = getTeardownCommand(handle)
		await execFileAsync(cmd, args, {
			timeout: COMPOSITOR_TIMEOUT_MS,
		})
		activeHeadlessDisplays.delete(headlessKey(handle))
		const label = handle.type === "hyprland" ? "Hyprland" : "Sway"
		logger.info(`Removed ${label} headless output: ${handle.outputName}`)
	} catch (err) {
		logger.warn(
			`Failed to teardown headless display (${handle.outputName}): ${err}`,
		)
	}
}

export async function teardownLinuxHeadlessDisplay(
	handle: HeadlessDisplayHandle | null,
): Promise<void> {
	const recovered: HeadlessDisplayHandle[] = []
	if (pendingHeadlessCreations.size > 0) {
		for (const pending of [...pendingHeadlessCreations]) {
			try {
				const details = await listCompositorOutputDetails(pending.type)
				const outputName = details
					.map((entry) => entry.name)
					.filter((name): name is string => typeof name === "string")
					.find(
						(name) => !pending.before.has(name) && /^HEADLESS-\d+$/i.test(name),
					)
				pendingHeadlessCreations.delete(pending)
				if (outputName) {
					const discovered: HeadlessDisplayHandle = {
						type: pending.type,
						outputName,
					}
					activeHeadlessDisplays.set(headlessKey(discovered), discovered)
					recovered.push(discovered)
				}
			} catch {}
		}
	}
	const handleKey = handle ? headlessKey(handle) : null
	if (handle) {
		await removeHeadlessOutput(handle)
	}
	for (const discovered of recovered) {
		if (headlessKey(discovered) !== handleKey) {
			await removeHeadlessOutput(discovered)
		}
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
