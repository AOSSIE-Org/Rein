export type StreamQuality = "performance" | "intermediate" | "quality"

export interface QualitySample {
	packetsLost: number
	packetsReceived: number
	now: number
}

export interface QualityDecision {
	quality: StreamQuality
	reason: string
}

const ORDER: StreamQuality[] = ["performance", "intermediate", "quality"]

export interface AutoQualityOptions {
	initial?: StreamQuality
	downgradeLossRate?: number
	upgradeLossRate?: number
	downgradeHoldMs?: number
	upgradeHoldMs?: number
	minSamples?: number
}

/**
 * Decides when to change encoding quality based on rolling RTP packet loss
 * computed from cumulative-counter deltas. Uses hysteresis (separate
 * downgrade/upgrade loss thresholds) and hold times so a brief loss spike
 * cannot cause flapping. Pure: takes timestamps from caller samples instead of
 * reading the clock.
 */
export class AutoQualityController {
	private quality: StreamQuality
	private readonly downgradeLossRate: number
	private readonly upgradeLossRate: number
	private readonly downgradeHoldMs: number
	private readonly upgradeHoldMs: number
	private readonly minSamples: number
	private prevLost = 0
	private prevReceived = 0
	private hasPrev = false
	private samples = 0
	private candidate: StreamQuality | null = null
	private candidateSince: number | null = null

	constructor(options: AutoQualityOptions = {}) {
		this.quality = options.initial ?? "performance"
		this.downgradeLossRate = options.downgradeLossRate ?? 0.05
		this.upgradeLossRate = options.upgradeLossRate ?? 0.01
		this.downgradeHoldMs = options.downgradeHoldMs ?? 10_000
		this.upgradeHoldMs = options.upgradeHoldMs ?? 30_000
		this.minSamples = options.minSamples ?? 2
	}

	public current(): StreamQuality {
		return this.quality
	}

	public reset(quality: StreamQuality = this.quality): void {
		this.quality = quality
		this.prevLost = 0
		this.prevReceived = 0
		this.hasPrev = false
		this.samples = 0
		this.candidate = null
		this.candidateSince = null
	}

	/**
	 * Feeds a cumulative stats snapshot (packetsLost / packetsReceived counters)
	 * and returns a decision only when a quality change should be applied.
	 * Loss is computed from the delta since the previous snapshot, so a long
	 * healthy history cannot mask recent loss (or vice versa). Snapshots without
	 * packet progress do not advance warmup or hold processing.
	 */
	public sample(input: QualitySample): QualityDecision | null {
		const lost = input.packetsLost
		const received = input.packetsReceived
		if (!Number.isFinite(lost) || !Number.isFinite(received)) return null

		if (!this.hasPrev || received < this.prevReceived) {
			// First sample, or the RTP source / packetsReceived counter reset: rebaseline.
			// A decrease in packetsLost alone is valid (RFC 3550 §6.4.1 late packets).
			this.prevLost = lost
			this.prevReceived = received
			this.hasPrev = true
			this.samples = 0
			this.candidate = null
			this.candidateSince = null
			return null
		}

		const deltaLost = Math.max(0, lost - this.prevLost)
		const deltaReceived = received - this.prevReceived
		const deltaTotal = deltaLost + deltaReceived
		this.prevLost = lost
		this.prevReceived = received
		if (deltaTotal === 0) return null

		this.samples += 1
		if (this.samples < this.minSamples) return null

		const lossRate = deltaLost / deltaTotal
		const index = ORDER.indexOf(this.quality)

		let target: StreamQuality | null = null
		let reason = ""
		if (lossRate >= this.downgradeLossRate && index > 0) {
			target = ORDER[index - 1]
			reason = `packet loss ${(lossRate * 100).toFixed(1)}% exceeded downgrade threshold`
		} else if (lossRate <= this.upgradeLossRate && index < ORDER.length - 1) {
			target = ORDER[index + 1]
			reason = `packet loss ${(lossRate * 100).toFixed(1)}% within upgrade threshold`
		} else {
			this.candidate = null
			this.candidateSince = null
			return null
		}

		if (this.candidate !== null && this.candidate !== target) {
			// A reversal starts a fresh hold on the next sample instead of
			// carrying over the cancelled candidate's elapsed time.
			this.candidate = null
			this.candidateSince = null
			return null
		}
		if (this.candidate === null) {
			this.candidate = target
			this.candidateSince = input.now
			return null
		}

		const holdMs =
			ORDER.indexOf(target) < index ? this.downgradeHoldMs : this.upgradeHoldMs
		if (
			this.candidateSince === null ||
			input.now - this.candidateSince < holdMs
		) {
			return null
		}

		this.quality = target
		this.candidate = null
		this.candidateSince = null
		return { quality: target, reason }
	}
}
