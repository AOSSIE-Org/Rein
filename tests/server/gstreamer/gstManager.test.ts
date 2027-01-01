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

describe("GstManager.start / stop async races", () => {
	function deferred<T = void>() {
		let resolve!: (value: T) => void
		let reject!: (reason?: unknown) => void
		const promise = new Promise<T>((res, rej) => {
			resolve = res
			reject = rej
		})
		return { promise, resolve, reject }
	}

	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("aborts cleanly and does not spawn when stop() is called during provider.initialize()", async () => {
		const initDeferred = deferred()
		const dispose = vi.fn(async () => {})
		const getGStreamerSource = vi.fn(async () => ["videotestsrc"])
		vi.mocked(createCaptureProvider).mockReturnValueOnce({
			initialize: vi.fn(() => initDeferred.promise),
			getGStreamerSource,
			dispose,
		})

		const manager = new GstManager()
		const onError = vi.fn()
		manager.setOnError(onError)

		const startPromise = manager.start()
		await manager.stop()

		initDeferred.resolve()
		await expect(startPromise).resolves.toBeUndefined()

		expect(dispose).toHaveBeenCalledTimes(2)
		expect(getGStreamerSource).not.toHaveBeenCalled()
		expect(spawn).not.toHaveBeenCalled()
		expect(onError).not.toHaveBeenCalled()
		expect(manager.isRunning()).toBe(false)
	})

	it("aborts cleanly and does not spawn when stop() is called during getGStreamerSource()", async () => {
		const sourceDeferred = deferred<string[]>()
		const dispose = vi.fn(async () => {})
		vi.mocked(createCaptureProvider).mockReturnValueOnce({
			initialize: vi.fn(async () => {}),
			getGStreamerSource: vi.fn(() => sourceDeferred.promise),
			dispose,
		})

		const manager = new GstManager()
		const onError = vi.fn()
		manager.setOnError(onError)

		const startPromise = manager.start()
		// Let initialize() resolve so start() is awaiting getGStreamerSource()
		await Promise.resolve()
		await manager.stop()

		sourceDeferred.resolve(["videotestsrc"])
		await expect(startPromise).resolves.toBeUndefined()

		expect(dispose).toHaveBeenCalledTimes(2)
		expect(spawn).not.toHaveBeenCalled()
		expect(onError).not.toHaveBeenCalled()
		expect(manager.isRunning()).toBe(false)
	})

	it("coalesces concurrent start() calls and allows restarting after an aborted start", async () => {
		const initDeferred = deferred()
		const dispose1 = vi.fn(async () => {})
		const disposeReplacement = vi.fn(async () => {})
		const fakeProc = Object.assign(new EventEmitter(), {
			pid: 9999,
			exitCode: null as number | null,
			signalCode: null,
			kill: vi.fn(() => {
				fakeProc.exitCode = 0
				fakeProc.emit("close", 0)
				return true
			}),
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
		})
		vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess)

		vi.mocked(createCaptureProvider)
			.mockReturnValueOnce({
				initialize: vi.fn(() => initDeferred.promise),
				getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
				dispose: dispose1,
			})
			.mockReturnValueOnce({
				initialize: vi.fn(async () => {}),
				getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
				dispose: disposeReplacement,
			})

		const manager = new GstManager()
		const p1 = manager.start()
		const p2 = manager.start()
		expect(p1).toBe(p2)
		expect(createCaptureProvider).toHaveBeenCalledTimes(1)

		await manager.stop()
		expect(spawn).not.toHaveBeenCalled()

		// Starting again after stop() succeeds even before the original init settles
		await manager.start()
		expect(createCaptureProvider).toHaveBeenCalledTimes(2)
		expect(spawn).toHaveBeenCalledTimes(1)
		expect(manager.isRunning()).toBe(true)

		// Settling the invalidated original initialization disposes it without clobbering the new pipeline
		initDeferred.resolve()
		await Promise.all([p1, p2])
		expect(dispose1).toHaveBeenCalledTimes(2)
		expect(manager.isRunning()).toBe(true)

		// Stopping afterwards still disposes the replacement provider
		await manager.stop()
		expect(disposeReplacement).toHaveBeenCalledTimes(1)
	})

	it("coalesces overlapping stop() calls so a newer provider is not dropped", async () => {
		const dispose1Deferred = deferred()
		const dispose2 = vi.fn(async () => {})
		const fakeProc = Object.assign(new EventEmitter(), {
			pid: 1234,
			exitCode: null as number | null,
			signalCode: null,
			kill: vi.fn(() => {
				fakeProc.exitCode = 0
				fakeProc.emit("close", 0)
				return true
			}),
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
		})
		vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess)

		vi.mocked(createCaptureProvider)
			.mockReturnValueOnce({
				initialize: vi.fn(async () => {}),
				getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
				dispose: vi.fn(() => dispose1Deferred.promise),
			})
			.mockReturnValueOnce({
				initialize: vi.fn(async () => {}),
				getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
				dispose: dispose2,
			})

		const manager = new GstManager()
		await manager.start()

		const stop1 = manager.stop()
		const stop2 = manager.stop()
		expect(stop1).toBe(stop2)
		fakeProc.emit("close", 0)

		dispose1Deferred.resolve()
		await Promise.all([stop1, stop2])

		await manager.start()
		await manager.stop()
		expect(dispose2).toHaveBeenCalledTimes(1)
	})

	it("resolves without error when aborted provider.initialize() or getGStreamerSource() rejects after stop()", async () => {
		const initDeferred = deferred()
		const disposeInit = vi.fn(async () => {})
		vi.mocked(createCaptureProvider).mockReturnValueOnce({
			initialize: vi.fn(() => initDeferred.promise),
			getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
			dispose: disposeInit,
		})

		const manager1 = new GstManager()
		const onError1 = vi.fn()
		manager1.setOnError(onError1)

		const pInit = manager1.start()
		await manager1.stop()
		initDeferred.reject(new Error("portal cancelled"))
		await expect(pInit).resolves.toBeUndefined()
		expect(spawn).not.toHaveBeenCalled()
		expect(onError1).not.toHaveBeenCalled()
		expect(manager1.getLastError()).toBeNull()
		expect(disposeInit).toHaveBeenCalledTimes(2)

		const sourceDeferred = deferred<string[]>()
		const disposeSrc = vi.fn(async () => {})
		vi.mocked(createCaptureProvider).mockReturnValueOnce({
			initialize: vi.fn(async () => {}),
			getGStreamerSource: vi.fn(() => sourceDeferred.promise),
			dispose: disposeSrc,
		})

		const manager2 = new GstManager()
		const onError2 = vi.fn()
		manager2.setOnError(onError2)

		const pSrc = manager2.start()
		await Promise.resolve()
		await manager2.stop()
		sourceDeferred.reject(new Error("stream cancelled"))
		await expect(pSrc).resolves.toBeUndefined()
		expect(spawn).not.toHaveBeenCalled()
		expect(onError2).not.toHaveBeenCalled()
		expect(manager2.getLastError()).toBeNull()
		expect(disposeSrc).toHaveBeenCalledTimes(2)
	})

	it("keeps a replacement pipeline running if an invalidated start rejects afterward", async () => {
		const initDeferred = deferred()
		const disposeOld = vi.fn(async () => {})
		const disposeReplacement = vi.fn(async () => {})
		const fakeProc = Object.assign(new EventEmitter(), {
			pid: 4321,
			exitCode: null as number | null,
			signalCode: null,
			kill: vi.fn(() => {
				fakeProc.exitCode = 0
				fakeProc.emit("close", 0)
				return true
			}),
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
		})
		vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess)

		vi.mocked(createCaptureProvider)
			.mockReturnValueOnce({
				initialize: vi.fn(() => initDeferred.promise),
				getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
				dispose: disposeOld,
			})
			.mockReturnValueOnce({
				initialize: vi.fn(async () => {}),
				getGStreamerSource: vi.fn(async () => ["videotestsrc"]),
				dispose: disposeReplacement,
			})

		const manager = new GstManager()
		const onError = vi.fn()
		manager.setOnError(onError)

		const oldStart = manager.start()
		await manager.stop()
		await manager.start()
		expect(manager.isRunning()).toBe(true)

		initDeferred.reject(new Error("late portal failure"))
		await expect(oldStart).resolves.toBeUndefined()

		expect(disposeOld).toHaveBeenCalledTimes(2)
		expect(onError).not.toHaveBeenCalled()
		expect(manager.getLastError()).toBeNull()
		expect(manager.isRunning()).toBe(true)

		// Stopping afterwards still disposes the replacement provider
		await manager.stop()
		expect(disposeReplacement).toHaveBeenCalledTimes(1)
	})
})
