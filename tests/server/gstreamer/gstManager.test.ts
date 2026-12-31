import {
	execSync,
	spawn,
	spawnSync,
	type ChildProcess,
} from "node:child_process"
import { EventEmitter } from "node:events"
import os from "node:os"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { GstManager, probeGstreamer } from "@/server/gstreamer/gstManager.ts"

vi.mock("node:child_process", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
	execSync: vi.fn(),
}))

vi.mock("@/utils/logger.ts", () => ({
	default: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}))

vi.mock("@/utils/configHelper.ts", () => ({
	loadServerConfig: vi.fn(() => ({})),
}))

vi.mock("@/server/gstreamer/captureProvider.ts", () => ({
	createCaptureProvider: vi.fn(() => ({
		initialize: vi.fn(async () => {}),
		getGStreamerSource: vi.fn(async () => ["videotestsrc pattern=smpte"]),
		dispose: vi.fn(async () => {}),
	})),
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
		vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcess)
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

	it("aborts cleanly when stop() is called while CaptureProvider.initialize() is pending", async () => {
		const { createCaptureProvider } = await import(
			"@/server/gstreamer/captureProvider.ts"
		)
		let resolveInit!: () => void
		const dispose = vi.fn(async () => {})
		vi.mocked(createCaptureProvider).mockReturnValueOnce({
			initialize: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						resolveInit = resolve
					}),
			),
			getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
			dispose,
		})

		const manager = new GstManager()
		const startPromise = manager.start()
		await vi.waitFor(() => expect(resolveInit).toBeTypeOf("function"))

		const stopPromise = manager.stop()
		resolveInit()

		await expect(startPromise).resolves.toBeUndefined()
		await expect(stopPromise).resolves.toBeUndefined()
		expect(spawn).not.toHaveBeenCalled()
		expect(dispose).toHaveBeenCalled()
		expect(manager.isRunning()).toBe(false)
	})

	it("invalidates a pending start without spawning, and permits a fresh start afterwards", async () => {
		const { createCaptureProvider } = await import(
			"@/server/gstreamer/captureProvider.ts"
		)
		let resolveInit!: () => void
		const dispose = vi.fn(async () => {})
		vi.mocked(createCaptureProvider).mockReturnValueOnce({
			initialize: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						resolveInit = resolve
					}),
			),
			getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
			dispose,
		})
		const manager = new GstManager()
		const start = manager.start()
		await vi.waitFor(() => expect(resolveInit).toBeTypeOf("function"))
		manager.cancelPendingStart()
		resolveInit()
		await start
		expect(spawn).not.toHaveBeenCalled()
		expect(dispose).toHaveBeenCalledTimes(1)
		expect(manager.isRunning()).toBe(false)
		const proc = new FakeChild()
		vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcess)
		await manager.start()
		expect(spawn).toHaveBeenCalledTimes(1)
		expect(manager.isRunning()).toBe(true)
	})

	it("coalesces concurrent start() calls into a single pipeline startup", async () => {
		const proc = new FakeChild()
		vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcess)
		const manager = new GstManager()

		await Promise.all([manager.start(), manager.start()])

		expect(spawn).toHaveBeenCalledTimes(1)
		expect(manager.isRunning()).toBe(true)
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
