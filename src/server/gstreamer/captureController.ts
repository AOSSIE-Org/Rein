import logger from "../../utils/logger.ts"

interface CaptureControllerOptions {
	/** Read fresh on every run, so a missed event cannot leave a stale answer. */
	isWanted: () => boolean
	start: () => Promise<void>
	suspend: () => Promise<void>
	stopDelayMs: number
}

/** Runs capture while a client wants media, and stops it after a delay. */
export class CaptureController {
	private queue: Promise<void> = Promise.resolve()
	private stopTimer: ReturnType<typeof setTimeout> | null = null

	constructor(private readonly options: CaptureControllerOptions) {}

	public demandChanged(): void {
		if (this.options.isWanted()) {
			this.cancelStop()
			this.reconcile()
			return
		}
		if (this.stopTimer) return
		this.stopTimer = setTimeout(() => {
			this.stopTimer = null
			this.reconcile()
		}, this.options.stopDelayMs)
		this.stopTimer.unref()
	}

	public run<T>(task: () => Promise<T>): Promise<T> {
		const result = this.queue.then(task)
		this.queue = result.then(
			() => undefined,
			() => undefined,
		)
		return result
	}

	public cancelStop(): void {
		if (!this.stopTimer) return
		clearTimeout(this.stopTimer)
		this.stopTimer = null
	}

	private reconcile(): void {
		this.run(async () => {
			if (this.options.isWanted()) await this.options.start()
			// A pending timer means the delay is not over, so leave the stop to it.
			else if (!this.stopTimer) await this.options.suspend()
		}).catch((err) => logger.error(`Capture change failed: ${String(err)}`))
	}
}
