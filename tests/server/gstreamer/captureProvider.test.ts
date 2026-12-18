import { execFile } from "node:child_process"
import os from "node:os"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	createCaptureProvider,
	LinuxWaylandPortalCaptureProvider,
	LinuxX11CaptureProvider,
	WindowsCaptureProvider,
	setupLinuxHeadlessDisplay,
	teardownLinuxHeadlessDisplay,
} from "@/server/gstreamer/captureProvider.ts"

vi.mock("node:child_process", () => ({
	execFile: vi.fn(),
	execFileSync: vi.fn(),
}))

const mockInitializeDbus = vi.fn().mockResolvedValue(undefined)
const mockDisposeDbus = vi.fn().mockResolvedValue(undefined)

vi.mock("@/server/gstreamer/utils.ts", () => {
	class MockImplementDbus {
		public pipewireNodeId = 42
		public onFailure?: (err: Error) => void
		public initializeDbus = mockInitializeDbus
		public dispose = mockDisposeDbus
		constructor(public displayMode: "duplicate" | "extended" = "duplicate") {}
	}
	return {
		ImplementDbus: MockImplementDbus,
	}
})

vi.mock("@/utils/logger.ts", () => ({
	default: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}))

type ExecFileCallback = (
	err: Error | null,
	res?: { stdout: string; stderr: string },
) => void

function mockExecFileSequence(responses: Array<string | Error>): void {
	let idx = 0
	vi.mocked(execFile).mockImplementation(((
		_cmd: string,
		_args: readonly string[],
		_opts: unknown,
		cb: ExecFileCallback,
	) => {
		const next = responses[idx++] ?? ""
		if (next instanceof Error) {
			cb(next)
		} else {
			cb(null, { stdout: next, stderr: "" })
		}
		return {} as ReturnType<typeof execFile>
	}) as unknown as typeof execFile)
}

describe("CaptureProvider - Monitor selection", () => {
	it("WindowsCaptureProvider uses monitor-index 0 by default", async () => {
		const provider = new WindowsCaptureProvider()
		const source = await provider.getGStreamerSource()
		expect(source).toContain("d3d11screencapturesrc")
		expect(source).toContain("monitor-index=0")
	})

	it("WindowsCaptureProvider uses custom monitor-index", async () => {
		const provider = new WindowsCaptureProvider(1)
		const source = await provider.getGStreamerSource()
		expect(source).toContain("d3d11screencapturesrc")
		expect(source).toContain("monitor-index=1")
	})

	describe("createCaptureProvider factory", () => {
		const originalPlatform = os.platform
		const originalSession = process.env.XDG_SESSION_TYPE
		const originalWayland = process.env.WAYLAND_DISPLAY

		afterEach(() => {
			os.platform = originalPlatform
			if (originalSession === undefined) {
				delete process.env.XDG_SESSION_TYPE
			} else {
				process.env.XDG_SESSION_TYPE = originalSession
			}
			if (originalWayland === undefined) {
				delete process.env.WAYLAND_DISPLAY
			} else {
				process.env.WAYLAND_DISPLAY = originalWayland
			}
		})

		it("instantiates WindowsCaptureProvider with monitorIndex", async () => {
			os.platform = () => "win32"
			const provider = createCaptureProvider(1)
			expect(provider).toBeInstanceOf(WindowsCaptureProvider)
			const source = await provider.getGStreamerSource()
			expect(source).toContain("monitor-index=1")
		})

		it("instantiates LinuxWaylandPortalCaptureProvider", () => {
			os.platform = () => "linux"
			process.env.XDG_SESSION_TYPE = "wayland"
			const provider = createCaptureProvider(0, "extended")
			expect(provider).toBeInstanceOf(LinuxWaylandPortalCaptureProvider)
		})

		it("instantiates LinuxX11CaptureProvider with monitorIndex", () => {
			os.platform = () => "linux"
			delete process.env.XDG_SESSION_TYPE
			delete process.env.WAYLAND_DISPLAY
			const provider = createCaptureProvider(1)
			expect(provider).toBeInstanceOf(LinuxX11CaptureProvider)
		})
	})
})

describe("Linux headless virtual display management", () => {
	const originalPlatform = os.platform
	const originalHyprland = process.env.HYPRLAND_INSTANCE_SIGNATURE
	const originalSwaysock = process.env.SWAYSOCK

	beforeEach(() => {
		vi.clearAllMocks()
		delete process.env.HYPRLAND_INSTANCE_SIGNATURE
		delete process.env.SWAYSOCK
	})

	afterEach(() => {
		os.platform = originalPlatform
		if (originalHyprland === undefined) {
			delete process.env.HYPRLAND_INSTANCE_SIGNATURE
		} else {
			process.env.HYPRLAND_INSTANCE_SIGNATURE = originalHyprland
		}
		if (originalSwaysock === undefined) {
			delete process.env.SWAYSOCK
		} else {
			process.env.SWAYSOCK = originalSwaysock
		}
	})

	describe("setupLinuxHeadlessDisplay", () => {
		it("returns null on non-Linux platforms", async () => {
			os.platform = () => "win32"
			expect(await setupLinuxHeadlessDisplay()).toBeNull()
			expect(execFile).not.toHaveBeenCalled()
		})

		it("creates headless output on Hyprland and detects new output when HEADLESS-1 already exists", async () => {
			os.platform = () => "linux"
			process.env.HYPRLAND_INSTANCE_SIGNATURE = "instance_123"
			mockExecFileSequence([
				JSON.stringify([{ name: "eDP-1" }, { name: "HEADLESS-1" }]),
				"ok\n",
				JSON.stringify([
					{ name: "eDP-1" },
					{ name: "HEADLESS-1" },
					{ name: "HEADLESS-2" },
				]),
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(execFile).toHaveBeenNthCalledWith(
				2,
				"hyprctl",
				["output", "create", "headless"],
				expect.objectContaining({ encoding: "utf-8", timeout: 2000 }),
				expect.any(Function),
			)
			expect(handle).toEqual({
				type: "hyprland",
				outputName: "HEADLESS-2",
			})
		})

		it("returns null if Hyprland output name cannot be determined after creation", async () => {
			os.platform = () => "linux"
			process.env.HYPRLAND_INSTANCE_SIGNATURE = "instance_123"
			mockExecFileSequence([
				JSON.stringify([{ name: "eDP-1" }]),
				"ok\n",
				JSON.stringify([{ name: "eDP-1" }]),
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(handle).toBeNull()
		})

		it("returns null if Hyprland command throws", async () => {
			os.platform = () => "linux"
			process.env.HYPRLAND_INSTANCE_SIGNATURE = "instance_123"
			mockExecFileSequence([
				JSON.stringify([{ name: "eDP-1" }]),
				new Error("command not found"),
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(handle).toBeNull()
		})

		it("stops before creating output if initial Hyprland query fails", async () => {
			os.platform = () => "linux"
			process.env.HYPRLAND_INSTANCE_SIGNATURE = "instance_123"
			mockExecFileSequence([new Error("hyprctl query failed")])

			const handle = await setupLinuxHeadlessDisplay()
			expect(handle).toBeNull()
			expect(execFile).toHaveBeenCalledTimes(1)
		})

		it("creates headless output on Sway compositor with silent stdout", async () => {
			os.platform = () => "linux"
			process.env.SWAYSOCK = "/run/user/1000/sway.sock"
			mockExecFileSequence([
				JSON.stringify([{ name: "DP-1" }]),
				"",
				JSON.stringify([{ name: "DP-1" }, { name: "HEADLESS-1" }]),
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(execFile).toHaveBeenNthCalledWith(
				2,
				"swaymsg",
				["create_output"],
				expect.objectContaining({ encoding: "utf-8", timeout: 2000 }),
				expect.any(Function),
			)
			expect(handle).toEqual({
				type: "sway",
				outputName: "HEADLESS-1",
			})
		})

		it("returns null if Sway command throws", async () => {
			os.platform = () => "linux"
			process.env.SWAYSOCK = "/run/user/1000/sway.sock"
			mockExecFileSequence([
				JSON.stringify([{ name: "DP-1" }]),
				new Error("command failed"),
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(handle).toBeNull()
		})

		it("returns null when no known compositor is active", async () => {
			os.platform = () => "linux"
			expect(await setupLinuxHeadlessDisplay()).toBeNull()
			expect(execFile).not.toHaveBeenCalled()
		})

		it("configures Hyprland headless output to match primary monitor resolution and scale", async () => {
			os.platform = () => "linux"
			process.env.HYPRLAND_INSTANCE_SIGNATURE = "instance_123"
			mockExecFileSequence([
				JSON.stringify([
					{
						name: "eDP-1",
						width: 2560,
						height: 1600,
						refreshRate: 120.0,
						scale: 1.5,
						focused: true,
					},
				]),
				"HEADLESS-1",
				"ok\n",
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(handle).toEqual({
				type: "hyprland",
				outputName: "HEADLESS-1",
			})
			expect(execFile).toHaveBeenNthCalledWith(
				3,
				"hyprctl",
				["keyword", "monitor", "HEADLESS-1,2560x1600@120,auto,1.5"],
				expect.objectContaining({ encoding: "utf-8", timeout: 2000 }),
				expect.any(Function),
			)
		})

		it("configures Sway headless output to match primary monitor resolution and scale", async () => {
			os.platform = () => "linux"
			process.env.SWAYSOCK = "/run/user/1000/sway.sock"
			mockExecFileSequence([
				JSON.stringify([
					{
						name: "DP-1",
						focused: true,
						scale: 2,
						current_mode: { width: 3840, height: 2160, refresh: 60000 },
					},
				]),
				"HEADLESS-1",
				"",
			])

			const handle = await setupLinuxHeadlessDisplay()
			expect(handle).toEqual({
				type: "sway",
				outputName: "HEADLESS-1",
			})
			expect(execFile).toHaveBeenNthCalledWith(
				3,
				"swaymsg",
				["output", "HEADLESS-1", "mode", "3840x2160", "scale", "2"],
				expect.objectContaining({ encoding: "utf-8", timeout: 2000 }),
				expect.any(Function),
			)
		})
	})

	describe("teardownLinuxHeadlessDisplay", () => {
		it("does nothing when handle is null", async () => {
			await teardownLinuxHeadlessDisplay(null)
			expect(execFile).not.toHaveBeenCalled()
		})

		it("removes Hyprland headless output", async () => {
			mockExecFileSequence([""])
			await teardownLinuxHeadlessDisplay({
				type: "hyprland",
				outputName: "HEADLESS-2",
			})
			expect(execFile).toHaveBeenCalledWith(
				"hyprctl",
				["output", "remove", "HEADLESS-2"],
				expect.objectContaining({ timeout: 2000 }),
				expect.any(Function),
			)
		})

		it("unplugs Sway headless output", async () => {
			mockExecFileSequence([""])
			await teardownLinuxHeadlessDisplay({
				type: "sway",
				outputName: "HEADLESS-1",
			})
			expect(execFile).toHaveBeenCalledWith(
				"swaymsg",
				["output", "HEADLESS-1", "unplug"],
				expect.objectContaining({ timeout: 2000 }),
				expect.any(Function),
			)
		})

		it("does not throw if removal fails", async () => {
			mockExecFileSequence([new Error("Failed to remove")])
			await expect(
				teardownLinuxHeadlessDisplay({
					type: "hyprland",
					outputName: "HEADLESS-1",
				}),
			).resolves.toBeUndefined()
		})
	})
})

describe("LinuxWaylandPortalCaptureProvider headless integration", () => {
	const originalPlatform = os.platform
	const originalHyprland = process.env.HYPRLAND_INSTANCE_SIGNATURE

	beforeEach(() => {
		vi.clearAllMocks()
		mockInitializeDbus.mockResolvedValue(undefined)
		mockDisposeDbus.mockResolvedValue(undefined)
		os.platform = () => "linux"
		process.env.HYPRLAND_INSTANCE_SIGNATURE = "instance_123"
	})

	afterEach(() => {
		os.platform = originalPlatform
		if (originalHyprland === undefined) {
			delete process.env.HYPRLAND_INSTANCE_SIGNATURE
		} else {
			process.env.HYPRLAND_INSTANCE_SIGNATURE = originalHyprland
		}
	})

	it("auto-creates and tears down headless display in extended mode", async () => {
		mockExecFileSequence([
			JSON.stringify([{ name: "eDP-1" }]),
			"ok\n",
			JSON.stringify([{ name: "eDP-1" }, { name: "HEADLESS-1" }]),
			"",
		])

		const provider = new LinuxWaylandPortalCaptureProvider("extended")
		await provider.initialize()

		expect(execFile).toHaveBeenCalledWith(
			"hyprctl",
			["output", "create", "headless"],
			expect.anything(),
			expect.any(Function),
		)
		expect(mockInitializeDbus).toHaveBeenCalled()

		await provider.dispose()
		expect(execFile).toHaveBeenCalledWith(
			"hyprctl",
			["output", "remove", "HEADLESS-1"],
			expect.anything(),
			expect.any(Function),
		)
		expect(mockDisposeDbus).toHaveBeenCalled()
	})

	it("tears down headless display if portal initialization fails", async () => {
		mockExecFileSequence([
			JSON.stringify([{ name: "eDP-1" }]),
			"ok\n",
			JSON.stringify([{ name: "eDP-1" }, { name: "HEADLESS-1" }]),
			"",
		])
		mockInitializeDbus.mockRejectedValueOnce(new Error("portal error"))

		const provider = new LinuxWaylandPortalCaptureProvider("extended")
		await expect(provider.initialize()).rejects.toThrow("portal error")

		expect(execFile).toHaveBeenCalledWith(
			"hyprctl",
			["output", "remove", "HEADLESS-1"],
			expect.anything(),
			expect.any(Function),
		)
	})

	it("does not create headless display in duplicate mode", async () => {
		const provider = new LinuxWaylandPortalCaptureProvider("duplicate")
		await provider.initialize()

		expect(execFile).not.toHaveBeenCalled()
		expect(mockInitializeDbus).toHaveBeenCalled()

		await provider.dispose()
		expect(mockDisposeDbus).toHaveBeenCalled()
	})
})
