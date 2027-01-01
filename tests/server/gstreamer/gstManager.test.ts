import {
	execSync,
	spawn,
	spawnSync,
	type ChildProcess,
} from "node:child_process"
import { EventEmitter } from "node:events"
import os from "node:os"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WindowsInput, WindowsMouseInput } from "@imxade/inject/windows"
import {
	getActiveDisplayState,
	setActiveDisplayState,
	type ServerConfig,
} from "@/utils/configHelper.ts"
import { MOUSEEVENTF_VIRTUALDESK } from "@/server/drivers/windows/constants.ts"
import { GstManager, probeGstreamer } from "@/server/gstreamer/gstManager.ts"

const mocks = vi.hoisted(() => {
	const spawnedProcs: Array<
		EventEmitter & {
			stdout: EventEmitter
			stderr: EventEmitter
			exitCode: number | null
			kill: ReturnType<typeof vi.fn>
		}
	> = []
	const savedConfig: { current: ServerConfig } = {
		current: { displayMode: "extended", monitorIndex: 1 },
	}
	const sendInput = vi.fn((events: WindowsInput[]) => events.length)
	return { spawnedProcs, savedConfig, sendInput }
})

vi.mock("@imxade/inject/windows", () => ({
	sendInput: (events: WindowsInput[]) => mocks.sendInput(events),
	INPUT_MOUSE: 0,
	INPUT_KEYBOARD: 1,
	MOUSEEVENTF_MOVE: 0x0001,
	MOUSEEVENTF_LEFTDOWN: 0x0002,
	MOUSEEVENTF_LEFTUP: 0x0004,
	MOUSEEVENTF_RIGHTDOWN: 0x0008,
	MOUSEEVENTF_RIGHTUP: 0x0010,
	MOUSEEVENTF_MIDDLEDOWN: 0x0020,
	MOUSEEVENTF_MIDDLEUP: 0x0040,
	MOUSEEVENTF_WHEEL: 0x0800,
	MOUSEEVENTF_HWHEEL: 0x1000,
	MOUSEEVENTF_ABSOLUTE: 0x8000,
	KEYEVENTF_EXTENDEDKEY: 0x0001,
	KEYEVENTF_KEYUP: 0x0002,
	KEYEVENTF_UNICODE: 0x0004,
	KEYEVENTF_SCANCODE: 0x0008,
}))

vi.mock("@/server/drivers/windows/touch.ts", () => ({
	WindowsTouch: class {
		destroy() {}
	},
}))

vi.mock("@/server/drivers/windows/gamepad.ts", () => ({
	WindowsGamepad: class {
		destroy() {}
	},
}))

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>()
	const { EventEmitter: EE } = await import("node:events")
	return {
		...actual,
		spawn: vi.fn(() => {
			const proc = Object.assign(new EE(), {
				stdout: new EE(),
				stderr: new EE(),
				exitCode: null as number | null,
				kill: vi.fn(),
			})
			proc.kill.mockImplementation(() => {
				proc.exitCode = 0
				proc.emit("close", 0)
				return true
			})
			mocks.spawnedProcs.push(proc)
			return proc
		}),
		spawnSync: vi.fn(() => ({
			pid: 0,
			output: [],
			stdout: Buffer.alloc(0),
			stderr: Buffer.alloc(0),
			status: 0,
			signal: null,
			error: undefined,
		})),
		execSync: vi.fn(() => ""),
	}
})

vi.mock("@/utils/configHelper.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/utils/configHelper.ts")>()
	return {
		...actual,
		loadServerConfig: vi.fn(() => mocks.savedConfig.current),
	}
})

vi.mock("@/server/gstreamer/captureProvider.ts", () => ({
	createCaptureProvider: vi.fn((monitorIndex = 0) => ({
		initialize: vi.fn(async () => {}),
		getGStreamerSource: vi.fn(async () => [
			"d3d11screencapturesrc",
			`monitor-index=${monitorIndex}`,
		]),
		dispose: vi.fn(async () => {}),
	})),
}))

vi.mock("@/utils/logger.ts", () => ({
	default: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}))


interface GstManagerPrivate {
	getAudioSourceBlocks: (cfg: Record<string, unknown>) => string[]
}

function spawnResult(
	status: number | null,
	error?: Error,
): ReturnType<typeof spawnSync> {
	return {
		pid: 0,
		output: [],
		stdout: Buffer.alloc(0),
		stderr: Buffer.alloc(0),
		status,
		signal: null,
		error,
	}
}

function getMouseInput(event: WindowsInput): WindowsMouseInput {
	if (!("mi" in event.u)) {
		throw new Error("Expected mouse input event")
	}
	return event.u.mi
}

describe("probeGstreamer", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("returns ok: true when gst-launch-1.0 exits with 0", () => {
		vi.mocked(spawnSync).mockReturnValue(spawnResult(0))

		const result = probeGstreamer()
		expect(result.ok).toBe(true)
		expect(result.error).toBeUndefined()
	})

	it("returns ok: false when binary is not found", () => {
		vi.mocked(spawnSync).mockReturnValue(spawnResult(null, new Error("ENOENT")))

		const result = probeGstreamer()
		expect(result.ok).toBe(false)
		expect(result.error).toContain("not found on system PATH")
	})

	it("returns ok: false when binary exits with non-zero code", () => {
		vi.mocked(spawnSync).mockReturnValue(spawnResult(1))

		const result = probeGstreamer()
		expect(result.ok).toBe(false)
		expect(result.error).toContain("exited with code 1")
	})
})

describe("GstManager.stop", () => {
	class FakeChild extends EventEmitter {
		pid = 4242
		exitCode: number | null = null
		signalCode: NodeJS.Signals | null = null
		kills: Array<string | undefined> = []

		kill(signal?: string) {
			this.kills.push(signal)
			return true
		}

		stdout = new EventEmitter()
		stderr = new EventEmitter()

		exit(code: number) {
			this.exitCode = code
			this.emit("close", code)
		}
	}

	/**
	 * Run the real lifecycle: mock `spawn`, then call `start()` so the production
	 * handlers are attached. The private `process` field is never touched.
	 * One assertion stays because a fake child cannot cover the whole
	 * `ChildProcess` surface.
	 */
	async function startedManager(proc: FakeChild): Promise<GstManager> {
		vi.mocked(spawn).mockReturnValueOnce(proc as unknown as ChildProcess)
		const manager = new GstManager()
		await manager.start()
		return manager
	}

	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("resolves when the pipeline already exited before stop()", async () => {
		const proc = new FakeChild()
		const manager = await startedManager(proc)
		proc.exitCode = 0

		await expect(manager.stop()).resolves.toBeUndefined()
		expect(proc.kills).toEqual([])
	})

	it("resolves once the process closes after SIGTERM", async () => {
		const proc = new FakeChild()
		const manager = await startedManager(proc)
		const stopped = manager.stop()

		proc.exit(0)

		await expect(stopped).resolves.toBeUndefined()
		expect(proc.kills).toEqual(["SIGTERM"])
	})

	it("force-kills and resolves when SIGTERM is ignored", async () => {
		vi.useFakeTimers()
		try {
			const proc = new FakeChild()
			const manager = await startedManager(proc)
			const stopped = manager.stop()

			await vi.advanceTimersByTimeAsync(2000)

			await expect(stopped).resolves.toBeUndefined()
			expect(proc.kills).toEqual(["SIGTERM", "SIGKILL"])
		} finally {
			vi.useRealTimers()
		}
	})

	it("ignores the late close of a child that stop() already retired", async () => {
		vi.useFakeTimers()
		try {
			const proc = new FakeChild()
			const manager = await startedManager(proc)
			const onError = vi.fn()
			manager.setOnError(onError)

			const stopped = manager.stop()
			await vi.advanceTimersByTimeAsync(2000)
			await expect(stopped).resolves.toBeUndefined()

			// The SIGKILL timer resolved first; `close` arrives afterwards.
			proc.exit(137)
			await vi.advanceTimersByTimeAsync(0)

			expect(onError).not.toHaveBeenCalled()
			expect(manager.getLastError()).toBeNull()
			expect(manager.isRunning()).toBe(false)
		} finally {
			vi.useRealTimers()
		}
	})
})

describe("GstManager - Audio source detection on Linux", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("detects default PulseAudio/PipeWire monitor sink using execSync on Linux", () => {
		const originalPlatform = os.platform
		try {
			os.platform = () => "linux"

			vi.mocked(execSync).mockReturnValue(
				"alsa_output.pci-0000_00_1f.3.analog-stereo\n",
			)

			const manager = new GstManager()
			const blocks = (
				manager as unknown as GstManagerPrivate
			).getAudioSourceBlocks({})

			expect(execSync).toHaveBeenCalledWith(
				"pactl get-default-sink",
				expect.objectContaining({
					encoding: "utf-8",
					timeout: 2000,
				}),
			)
			expect(blocks).toEqual([
				"pulsesrc",
				"device=alsa_output.pci-0000_00_1f.3.analog-stereo.monitor",
			])
		} finally {
			os.platform = originalPlatform
		}
	})

	it("falls back to pulsesrc if execSync throws or pactl fails", () => {
		const originalPlatform = os.platform
		try {
			os.platform = () => "linux"

			vi.mocked(execSync).mockImplementation(() => {
				throw new Error("pactl: command not found")
			})

			const manager = new GstManager()
			const blocks = (
				manager as unknown as GstManagerPrivate
			).getAudioSourceBlocks({})

			expect(blocks).toEqual(["pulsesrc"])
		} finally {
			os.platform = originalPlatform
		}
	})

	it("respects custom audioSource if specified in config", () => {
		const manager = new GstManager()
		const blocks = (
			manager as unknown as GstManagerPrivate
		).getAudioSourceBlocks({
			audioSource: "customaudiosrc device=hw:0",
		})
		expect(blocks).toEqual(["customaudiosrc", "device=hw:0"])
	})
})

describe("GstManager - Fallback Input Synchronization", () => {
	const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
		process,
		"platform",
	)

	beforeEach(() => {
		mocks.spawnedProcs.length = 0
		mocks.sendInput.mockClear()
		vi.mocked(spawnSync).mockReturnValue(spawnResult(0))
		setActiveDisplayState(null)
		mocks.savedConfig.current = { displayMode: "extended", monitorIndex: 1 }
	})

	afterEach(() => {
		vi.useRealTimers()
		setActiveDisplayState(null)
		if (originalPlatformDescriptor) {
			Object.defineProperty(process, "platform", originalPlatformDescriptor)
		}
	})

	it("syncs input state on fallback and restores on start", async () => {
		vi.useFakeTimers()
		Object.defineProperty(process, "platform", {
			value: "win32",
			configurable: true,
		})
		const { WindowsInputInjector } = await import(
			"@/server/drivers/windows/index.ts"
		)
		const injector = new WindowsInputInjector({
			screenWidth: 1920,
			screenHeight: 1080,
		})

		const gst = new GstManager()
		await gst.start()
		expect(getActiveDisplayState()).toEqual({
			displayMode: "extended",
			monitorIndex: 1,
		})

		// Before fallback: absolute clicks target extended display (VIRTUALDESK)
		injector.injectMouseAbsolute(960, 540)
		const before = getMouseInput(mocks.sendInput.mock.calls[0][0][0])
		expect(before.dwFlags & MOUSEEVENTF_VIRTUALDESK).toBe(
			MOUSEEVENTF_VIRTUALDESK,
		)

		// Trigger GStreamer non-zero exit fallback to monitor 0
		mocks.spawnedProcs[0].exitCode = 1
		mocks.spawnedProcs[0].emit("close", 1)
		await vi.advanceTimersByTimeAsync(350)

		expect(getActiveDisplayState()).toEqual({
			displayMode: "duplicate",
			monitorIndex: 0,
		})
		expect(mocks.savedConfig.current.displayMode).toBe("extended")

		// After fallback: absolute clicks target primary display (no VIRTUALDESK)
		mocks.sendInput.mockClear()
		injector.injectMouseAbsolute(960, 540)
		const after = getMouseInput(mocks.sendInput.mock.calls[0][0][0])
		expect(after.dwFlags & MOUSEEVENTF_VIRTUALDESK).toBe(0)
		expect(after.dx).toBe(32768)

		await gst.stop()
		expect(getActiveDisplayState()).toBeNull()

		// Normal capture startup restores extended state from saved preference
		await gst.start()
		expect(getActiveDisplayState()).toEqual({
			displayMode: "extended",
			monitorIndex: 1,
		})
		mocks.sendInput.mockClear()
		injector.injectMouseAbsolute(960, 540)
		const restored = getMouseInput(mocks.sendInput.mock.calls[0][0][0])
		expect(restored.dwFlags & MOUSEEVENTF_VIRTUALDESK).toBe(
			MOUSEEVENTF_VIRTUALDESK,
		)

		await gst.stop()
	})

	it("aborts fallback if stop() is called during the fallback wait", async () => {
		vi.useFakeTimers()
		const { spawn } = await import("node:child_process")
		vi.mocked(spawn).mockClear()

		const gst = new GstManager()
		await gst.start()
		expect(spawn).toHaveBeenCalledTimes(1)

		// Emit nonzero exit to enter the 300ms fallback wait
		mocks.spawnedProcs[0].exitCode = 1
		mocks.spawnedProcs[0].emit("close", 1)

		// Stop before the 300ms timer fires
		await gst.stop()
		await vi.advanceTimersByTimeAsync(400)

		expect(spawn).toHaveBeenCalledTimes(1)
		expect(getActiveDisplayState()).toBeNull()
	})
})
