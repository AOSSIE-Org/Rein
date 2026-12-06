import {
	type ChildProcess,
	execSync,
	spawn,
	spawnSync,
} from "node:child_process"
import { EventEmitter } from "node:events"
import os from "node:os"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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

interface GstManagerPrivate {
	getAudioSourceBlocks: (cfg: Record<string, unknown>) => string[]
}

class FakeChild extends EventEmitter {
	kill = vi.fn()
}

function nextChild(): FakeChild {
	const child = new FakeChild()
	vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess)
	return child
}

describe("probeGstreamer", () => {
	let platformSpy: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		vi.useFakeTimers()
		vi.mocked(spawn).mockReset()
		vi.mocked(spawnSync).mockReset()
		platformSpy = vi.spyOn(os, "platform").mockReturnValue("linux")
		clearGstreamerProbeCache()
	})

	afterEach(() => {
		platformSpy.mockRestore()
		vi.useRealTimers()
	})

	it("resolves ok when the binary exits with code 0", async () => {
		const child = nextChild()
		const p = probeGstreamer()
		child.emit("close", 0)
		await expect(p).resolves.toEqual({ ok: true })
		expect(vi.mocked(spawn)).toHaveBeenCalledWith(
			"gst-launch-1.0",
			["--version"],
			{
				stdio: "ignore",
			},
		)
	})

	it("reports a missing binary on spawn error", async () => {
		const child = nextChild()
		const p = probeGstreamer()
		child.emit("error", Object.assign(new Error("spawn"), { code: "ENOENT" }))
		const result = await p
		expect(result.ok).toBe(false)
		expect(result.error).toContain("gst-launch-1.0")
		expect(result.error).toContain("not found")
	})

	it("reports a synchronous spawn throw as a missing binary", async () => {
		vi.mocked(spawn).mockImplementationOnce(() => {
			throw new Error("boom")
		})
		const result = await probeGstreamer()
		expect(result.ok).toBe(false)
		expect(result.error).toContain("not found")
	})

	it("reports the exit code on non-zero exit", async () => {
		const child = nextChild()
		const p = probeGstreamer()
		child.emit("close", 1)
		const result = await p
		expect(result.ok).toBe(false)
		expect(result.error).toContain("exited with code 1")
	})

	it("kills a hung process and resolves with a timeout error", async () => {
		const child = nextChild()
		const p = probeGstreamer()
		await vi.advanceTimersByTimeAsync(5_000)
		const result = await p
		expect(child.kill).toHaveBeenCalledTimes(1)
		expect(result.ok).toBe(false)
		expect(result.error).toContain("did not respond")
		// A late close after the timeout must not change anything.
		child.emit("close", 0)
	})

	it("clears the timeout timer once the process closes", async () => {
		const child = nextChild()
		const p = probeGstreamer()
		child.emit("close", 0)
		await p
		expect(vi.getTimerCount()).toBe(0)
		expect(child.kill).not.toHaveBeenCalled()
	})

	it("ignores a close event after an error event", async () => {
		const child = nextChild()
		const p = probeGstreamer()
		child.emit("error", new Error("x"))
		child.emit("close", 0)
		expect((await p).ok).toBe(false)
	})

	it("serves repeat calls from cache and refreshes after the TTL or when forced", async () => {
		const first = nextChild()
		const p1 = probeGstreamer()
		first.emit("close", 0)
		await p1

		await expect(probeGstreamer()).resolves.toEqual({ ok: true })
		expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1)

		vi.advanceTimersByTime(10_001)
		const second = nextChild()
		const p2 = probeGstreamer()
		second.emit("close", 0)
		await p2
		expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2)

		const third = nextChild()
		const p3 = probeGstreamer(true)
		third.emit("close", 0)
		await p3
		expect(vi.mocked(spawn)).toHaveBeenCalledTimes(3)
	})

	it("shares one spawn between concurrent callers", async () => {
		const child = nextChild()
		const a = probeGstreamer()
		const b = probeGstreamer()
		expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1)
		child.emit("close", 0)
		const [ra, rb] = await Promise.all([a, b])
		expect(ra).toEqual(rb)
		expect(ra.ok).toBe(true)
		expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1)
	})

	it("spawns gst-launch-1.0.exe on Windows", async () => {
		platformSpy.mockReturnValue("win32")
		const child = nextChild()
		const p = probeGstreamer()
		child.emit("close", 0)
		await p
		expect(vi.mocked(spawn).mock.calls[0]?.[0]).toBe("gst-launch-1.0.exe")
	})

	it("never uses spawnSync and yields to the event loop while waiting", async () => {
		const child = nextChild()
		let ticked = false
		const p = probeGstreamer()
		// Runs only if probeGstreamer returned control instead of blocking.
		setImmediate(() => {
			ticked = true
			child.emit("close", 0)
		})
		expect(ticked).toBe(false)
		await vi.advanceTimersByTimeAsync(0)
		vi.useRealTimers()
		await p
		expect(ticked).toBe(true)
		expect(spawnSync).not.toHaveBeenCalled()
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
