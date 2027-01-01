import {
	execSync,
	spawn,
	spawnSync,
	type ChildProcess,
} from "node:child_process"
import { EventEmitter } from "node:events"
import os from "node:os"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { createCaptureProvider } from "@/server/gstreamer/captureProvider.ts"
import {
	clearGstreamerProbeCache,
	GstManager,
	probeGstreamer,
} from "@/server/gstreamer/gstManager.ts"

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
		clearGstreamerProbeCache()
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

	it("starts again while a crashed capture is still cleaning up", async () => {
		let finishDispose = () => {}
		const disposed = new Promise<void>((resolve) => {
			finishDispose = resolve
		})
		const provider = {
			initialize: async () => {},
			getGStreamerSource: async () => ["videotestsrc"],
			canResumeSilently: () => true,
			dispose: async () => {},
		}
		// Wayland providers share one portal, so the new one waits for the old
		vi.mocked(createCaptureProvider)
			.mockReturnValueOnce({ ...provider, dispose: () => disposed })
			.mockReturnValueOnce({ ...provider, initialize: () => disposed })
		const crashed = new FakeChild()
		const manager = await startedManager(crashed)

		crashed.exit(1)
		vi.mocked(spawn).mockReturnValue(new FakeChild() as unknown as ChildProcess)
		const restarted = manager.start()
		finishDispose()

		await expect(restarted).resolves.toBeUndefined()
		expect(manager.isRunning()).toBe(true)
	})
})

describe("probeGstreamer caching", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		clearGstreamerProbeCache()
		vi.mocked(spawnSync).mockReturnValue(spawnResult(0))
	})

	it("does not spawn the binary on every call", () => {
		probeGstreamer()
		probeGstreamer()
		probeGstreamer()

		expect(spawnSync).toHaveBeenCalledTimes(1)
	})

	it("re-runs the probe when forceRefresh is set", () => {
		probeGstreamer()
		probeGstreamer(true)

		expect(spawnSync).toHaveBeenCalledTimes(2)
	})

	it("re-runs the probe once the cache expires", () => {
		const now = vi.spyOn(Date, "now")
		now.mockReturnValue(1_000)
		probeGstreamer()

		now.mockReturnValue(5_000)
		expect(probeGstreamer().ok).toBe(true)
		expect(spawnSync).toHaveBeenCalledTimes(1)

		now.mockReturnValue(11_001)
		probeGstreamer()
		expect(spawnSync).toHaveBeenCalledTimes(2)

		now.mockRestore()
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
