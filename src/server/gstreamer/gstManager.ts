import {
	execSync,
	spawn,
	spawnSync,
	type ChildProcess,
} from "node:child_process"
import os from "node:os"
import fs from "node:fs"
import path from "node:path"
import logger from "../../utils/logger.ts"
import {
	type CaptureProvider,
	createCaptureProvider,
} from "./captureProvider.ts"
import { RTP_HOST, RTP_PORT, RTP_PORT_AUDIO } from "../constants.ts"
import {
	loadServerConfig,
	type ServerConfig,
} from "../../utils/configHelper.ts"

const GST_LAUNCH =
	os.platform() === "win32" ? "gst-launch-1.0.exe" : "gst-launch-1.0"

const PROBE_CACHE_TTL_MS = 10_000
let lastProbeResult: { ok: boolean; error?: string } | null = null
let lastProbeTime = 0

export function clearGstreamerProbeCache(): void {
	lastProbeResult = null
	lastProbeTime = 0
}

function runGstreamerProbe(): { ok: boolean; error?: string } {
	const platform = os.platform()
	const binary = platform === "win32" ? "gst-launch-1.0.exe" : "gst-launch-1.0"
	try {
		const res = spawnSync(binary, ["--version"], { stdio: "ignore" })
		if (res.error) {
			return {
				ok: false,
				error: `GStreamer binary '${binary}' not found on system PATH. Please install GStreamer.`,
			}
		}
		if (res.status !== 0) {
			return {
				ok: false,
				error: `GStreamer binary '${binary}' exited with code ${res.status}.`,
			}
		}
		return { ok: true }
	} catch {
		return {
			ok: false,
			error: `GStreamer binary '${binary}' not found on system PATH. Please install GStreamer.`,
		}
	}
}

/**
 * Probes the GStreamer CLI. The check spawns a process synchronously, so the
 * result is cached for a few seconds: /api/host/status is polled by clients and
 * every uncached probe would block the event loop for the duration of the
 * spawn.
 */
export function probeGstreamer(forceRefresh = false): {
	ok: boolean
	error?: string
} {
	const now = Date.now()
	if (
		!forceRefresh &&
		lastProbeResult &&
		now - lastProbeTime < PROBE_CACHE_TTL_MS
	) {
		return lastProbeResult
	}

	const result = runGstreamerProbe()
	lastProbeResult = result
	lastProbeTime = now
	return result
}

function formatGstSpawnError(err: NodeJS.ErrnoException | Error): string {
	const errno = "errno" in err ? err.errno : undefined
	const code = "code" in err ? err.code : undefined
	if (code === "ENOENT" || errno === -4058) {
		return "GStreamer binary ('gst-launch-1.0') was not found on your system. Please install GStreamer and add it to your PATH."
	}
	if (code === "EACCES" || errno === -4019) {
		return "Permission denied while attempting to execute GStreamer binary ('gst-launch-1.0')."
	}
	return `GStreamer process failed to start: ${err.message}`
}
function formatGstExitError(code: number | null): string {
	if (code === -4058) {
		return "GStreamer binary ('gst-launch-1.0') was not found on your system. Please install GStreamer and add it to your PATH."
	}
	if (code === 127) {
		return "GStreamer executable ('gst-launch-1.0') was not found or a required shared library is missing."
	}
	return `GStreamer process exited unexpectedly with code ${code}`
}

export class GstManager {
	private process: ChildProcess | null = null
	private provider: CaptureProvider | null = null
	private stopping = false
	private startPromise: Promise<void> | null = null
	private stopPromise: Promise<void> | null = null
	private startGeneration = 0
	private lastError: string | null = null
	private onErrorCallback?: (errorMsg: string) => void

	public setOnError(cb: (errorMsg: string) => void): void {
		this.onErrorCallback = cb
	}

	public getLastError(): string | null {
		return this.lastError
	}

	public isRunning(): boolean {
		return this.process !== null && !this.stopping
	}

	private getAudioSourceBlocks(cfg: ServerConfig): string[] {
		if (cfg.audioSource) {
			return cfg.audioSource.trim().split(/\s+/)
		}
		const platform = os.platform()
		if (platform === "win32") {
			return ["wasapisrc", "loopback=true"]
		}
		if (platform === "darwin") {
			return ["osxaudiosrc"]
		}

		// Linux (default to pulsesrc with default sink monitor)
		try {
			const sink = execSync("pactl get-default-sink", {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
				timeout: 2000,
			}).trim()
			if (sink) {
				logger.info(`Detected default audio sink: ${sink}`)
				return ["pulsesrc", `device=${sink}.monitor`]
			}
		} catch (e) {
			logger.warn(`Failed to auto-detect monitor sink: ${String(e)}`)
		}
		return ["pulsesrc"]
	}

	private getX264Params(quality: string): string[] {
		const validQuality: "performance" | "intermediate" | "quality" =
			quality === "intermediate" || quality === "quality"
				? quality
				: "performance"
		const presets = {
			performance: [
				"tune=zerolatency",
				"speed-preset=ultrafast",
				"key-int-max=30",
				"bitrate=2000",
				"byte-stream=false",
			],
			intermediate: [
				"tune=zerolatency",
				"speed-preset=superfast",
				"key-int-max=30",
				"bitrate=4000",
				"byte-stream=false",
				"cabac=false",
				"vbv-buf-capacity=600",
			],
			quality: [
				"tune=zerolatency",
				"speed-preset=veryfast",
				"key-int-max=30",
				"bitrate=8000",
				"byte-stream=false",
				"cabac=false",
				"vbv-buf-capacity=500",
			],
		} as const
		return [...presets[validQuality]]
	}

	private buildPipelineArgs(sourceBlocks: string[]): string[] {
		const args = [...sourceBlocks]
		const cfg = loadServerConfig()
		// framerate: null/undefined → omit videorate and the framerate cap so
		// GStreamer passes frames at the source's native rate.
		const framerate =
			typeof cfg.framerate === "number" && cfg.framerate > 0
				? cfg.framerate
				: null

		args.push(
			"!",
			"queue",
			"max-size-buffers=1",
			"leaky=downstream",
			"!",
			"videoconvert",
		)

		if (framerate !== null) {
			args.push("!", "videorate", "!", `video/x-raw,framerate=${framerate}/1`)
		}

		const quality = cfg.streamQuality ?? "performance"
		const x264Params = this.getX264Params(quality)

		args.push(
			"!",
			"x264enc",
			...x264Params,
			"!",
			"h264parse",
			"!",
			"video/x-h264,profile=baseline",
			"!",
			"rtph264pay",
			"config-interval=-1",
			"pt=96",
			"!",
			"udpsink",
			`host=${RTP_HOST}`,
			`port=${RTP_PORT}`,
			"sync=false",
			"async=false",
		)

		// Audio pipeline branch (independent chain)
		const audioSource = this.getAudioSourceBlocks(cfg)
		args.push(
			...audioSource,
			"!",
			"queue",
			"max-size-buffers=10",
			"leaky=downstream",
			"!",
			"audioconvert",
			"!",
			"audioresample",
			"!",
			"audio/x-raw,rate=48000,channels=2",
			"!",
			"opusenc",
			"!",
			"rtpopuspay",
			"pt=111",
			"!",
			"udpsink",
			`host=${RTP_HOST}`,
			`port=${RTP_PORT_AUDIO}`,
			"sync=false",
			"async=false",
		)

		return args
	}

	public start(): Promise<void> {
		if (this.process || this.stopping) return Promise.resolve()
		if (this.startPromise) return this.startPromise

		const myGen = ++this.startGeneration
		const runPromise = this.runStart(myGen).finally(() => {
			if (this.startPromise === runPromise) {
				this.startPromise = null
			}
		})
		this.startPromise = runPromise
		return runPromise
	}

	private async runStart(myGen: number): Promise<void> {
		logger.info("Spawning GStreamer UDP engine")
		this.lastError = null

		const provider = createCaptureProvider()
		this.provider = provider

		try {
			await provider.initialize(async (err) => {
				const errMsg = `Capture provider failed after startup: ${err.message}`
				logger.error(errMsg)
				this.lastError = errMsg
				this.onErrorCallback?.(errMsg)
				await this.stop()
			})
			if (this.stopping || this.startGeneration !== myGen) {
				await this.disposeProvider(provider)
				return
			}

			const sourceBlocks = await provider.getGStreamerSource()
			if (this.stopping || this.startGeneration !== myGen) {
				await this.disposeProvider(provider)
				return
			}

			const pipelineArgs = this.buildPipelineArgs(sourceBlocks)
			this.executePipeline(pipelineArgs)
		} catch (error) {
			if (this.stopping || this.startGeneration !== myGen) {
				await this.disposeProvider(provider)
				return
			}
			const errMsg = `Capture initialization failed: ${error instanceof Error ? error.message : String(error)}`
			logger.error(errMsg)
			this.lastError = errMsg
			this.onErrorCallback?.(errMsg)
			await this.disposeProvider(provider)
			throw error
		}
	}

	private executePipeline(pipelineArgs: string[]): void {
		const spawnedEnv = { ...process.env }
		if (!spawnedEnv.DISPLAY) spawnedEnv.DISPLAY = ":0"
		if (!spawnedEnv.XAUTHORITY) {
			const homeDir = os.homedir()
			const candidates = [
				process.env.XAUTHORITY,
				path.join(homeDir, ".Xauthority"),
				`/run/user/${process.getuid?.() ?? 1000}/Xauthority`,
				`/run/user/${process.getuid?.() ?? 1000}/gdm/Xauthority`,
			].filter(Boolean) as string[]

			for (const candidate of candidates) {
				if (fs.existsSync(candidate)) {
					spawnedEnv.XAUTHORITY = candidate
					logger.info(`Xauthority set: ${candidate}`)
					break
				}
			}
		}

		logger.info(`GStreamer args: gst-launch-1.0 ${pipelineArgs.join(" ")}`)
		const proc = spawn(GST_LAUNCH, pipelineArgs, { env: spawnedEnv })
		this.process = proc

		proc.on("error", async (err: NodeJS.ErrnoException) => {
			// A retired child must not report an error or clear a newer pipeline.
			if (this.process !== proc) return
			const errMsg = formatGstSpawnError(err)
			logger.error(`GStreamer spawn failed: ${errMsg} (${err.message})`)
			this.lastError = errMsg
			this.onErrorCallback?.(errMsg)
			this.process = null
			await this.cleanup()
			return
		})

		proc.stdout?.on("data", (data: Buffer) => {
			const output = data.toString()
			if (output.includes("State change") && output.includes("PLAYING")) {
				logger.info("GStreamer pipeline running")
			}
		})

		proc.stderr?.on("data", (data: Buffer) => {
			const logStr = data.toString()
			if (
				logStr.includes("WARN") ||
				logStr.includes("error") ||
				logStr.includes("ERROR")
			) {
				logger.warn(`GStreamer: ${logStr.trim()}`)
			}
		})

		proc.on("close", async (code) => {
			// `stop()` may already have retired this child (the SIGKILL timer
			// resolves before `close` arrives). Ignore that late event, and any
			// event from a child that a newer pipeline has replaced.
			if (this.process !== proc) {
				logger.info(
					`Ignoring close from a retired GStreamer child (status: ${code})`,
				)
				return
			}
			logger.info(`GStreamer process exited with status: ${code}`)
			if (!this.stopping) {
				// Don't overwrite an already specific spawn error (e.g. from error event)
				const errMsg =
					this.lastError ??
					(code !== 0
						? formatGstExitError(code)
						: "GStreamer pipeline closed unexpectedly")
				this.lastError = errMsg
				this.onErrorCallback?.(errMsg)
			}
			this.process = null
			await this.cleanup()
		})
	}

	public stop(): Promise<void> {
		this.stopping = true
		this.startGeneration++
		this.startPromise = null
		if (this.stopPromise) return this.stopPromise

		const runPromise = this.runStop().finally(() => {
			if (this.stopPromise === runPromise) {
				this.stopPromise = null
				this.stopping = false
			}
		})
		this.stopPromise = runPromise
		return runPromise
	}

	private async runStop(): Promise<void> {
		if (this.process) {
			logger.info("Terminating GStreamer video pipeline")
			const proc = this.process
			// The child may already be gone (it crashed, or exited on its own). In
			// that case "close" fired before this listener could be attached, so
			// waiting for it would hang forever.
			if (proc.exitCode === null && proc.signalCode === null) {
				await new Promise<void>((resolve) => {
					let settled = false
					let killTimer: NodeJS.Timeout | undefined
					const finish = () => {
						if (settled) return
						settled = true
						if (killTimer) clearTimeout(killTimer)
						resolve()
					}
					killTimer = setTimeout(() => {
						if (proc.exitCode === null && proc.signalCode === null) {
							logger.warn(
								"GStreamer process did not exit on SIGTERM, sending SIGKILL",
							)
							proc.kill("SIGKILL")
						}
						finish()
					}, 2000)
					proc.once("close", finish)
					proc.kill("SIGTERM")
				})
			}
			this.process = null
		}
		await this.cleanup()
	}

	private async disposeProvider(provider: CaptureProvider): Promise<void> {
		await provider.dispose()
		if (this.provider === provider) {
			this.provider = null
		}
	}

	private async cleanup(): Promise<void> {
		const provider = this.provider
		if (!provider) return
		await this.disposeProvider(provider)
	}
}
