import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CaptureController } from "@/server/gstreamer/captureController.ts"

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const STOP_DELAY_MS = 5_000
const LIFECYCLE_MS = 100

function setup() {
	const state = { wanted: false, running: false, active: 0, maxActive: 0 }
	const lifecycle = (running: boolean) => async () => {
		if (state.running === running) return
		state.active += 1
		state.maxActive = Math.max(state.maxActive, state.active)
		await new Promise((resolve) => setTimeout(resolve, LIFECYCLE_MS))
		state.running = running
		state.active -= 1
	}
	const start = vi.fn(lifecycle(true))
	const suspend = vi.fn(lifecycle(false))
	const controller = new CaptureController({
		isWanted: () => state.wanted,
		start,
		suspend,
		stopDelayMs: STOP_DELAY_MS,
	})
	const want = (wanted: boolean) => {
		state.wanted = wanted
		controller.demandChanged()
	}
	return { state, controller, start, suspend, want }
}

describe("CaptureController", () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("starts at once and stops only after the delay", async () => {
		const { state, suspend, want } = setup()

		want(true)
		await vi.advanceTimersByTimeAsync(LIFECYCLE_MS)
		expect(state.running).toBe(true)

		want(false)
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS - 1)
		expect(suspend).not.toHaveBeenCalled()

		await vi.advanceTimersByTimeAsync(1 + LIFECYCLE_MS)
		expect(state.running).toBe(false)
	})

	it("keeps running through a quick reconnect", async () => {
		const { state, suspend, want } = setup()
		want(true)
		await vi.advanceTimersByTimeAsync(LIFECYCLE_MS)

		want(false)
		await vi.advanceTimersByTimeAsync(2000)
		want(true)
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS * 2)

		expect(suspend).not.toHaveBeenCalled()
		expect(state.running).toBe(true)
	})

	it("does not postpone the stop when demand is reported again", async () => {
		const { suspend, want } = setup()

		want(false)
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS - 1)
		want(false)
		await vi.advanceTimersByTimeAsync(1)

		expect(suspend).toHaveBeenCalledTimes(1)
	})

	it("keeps the delay when demand ends during another lifecycle task", async () => {
		const { controller, suspend, want } = setup()
		controller.run(
			() => new Promise((resolve) => setTimeout(resolve, LIFECYCLE_MS)),
		)

		want(true)
		want(false)
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS - 1)
		expect(suspend).not.toHaveBeenCalled()

		await vi.advanceTimersByTimeAsync(1)
		expect(suspend).toHaveBeenCalledTimes(1)
	})

	it("matches the last choice after many toggles without overlapping", async () => {
		const { state, want } = setup()

		for (let i = 0; i <= 40; i++) want(i % 2 === 0)
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS * 2)

		expect(state.running).toBe(true)
		expect(state.maxActive).toBe(1)
	})

	it("starts again when media is wanted while a stop is in progress", async () => {
		const { state, want } = setup()
		want(true)
		await vi.advanceTimersByTimeAsync(LIFECYCLE_MS)

		want(false)
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS + LIFECYCLE_MS / 2)
		expect(state.active).toBe(1)
		want(true)
		await vi.advanceTimersByTimeAsync(LIFECYCLE_MS * 2)

		expect(state.running).toBe(true)
		expect(state.maxActive).toBe(1)
	})

	it("carries on after a failed start", async () => {
		const { state, start, want } = setup()
		start.mockRejectedValueOnce(new Error("no encoder"))

		want(true)
		await vi.advanceTimersByTimeAsync(LIFECYCLE_MS)
		expect(state.running).toBe(false)

		want(true)
		await vi.advanceTimersByTimeAsync(LIFECYCLE_MS)
		expect(state.running).toBe(true)
	})

	it("reports a failed task to its caller and still runs the next one", async () => {
		const { controller } = setup()
		const failed = controller.run(() => Promise.reject(new Error("failed")))
		const next = controller.run(async () => "next")

		await expect(failed).rejects.toThrow("failed")
		await expect(next).resolves.toBe("next")
	})

	it("does not stop after the pending stop is cancelled", async () => {
		const { controller, suspend, want } = setup()

		want(false)
		controller.cancelStop()
		await vi.advanceTimersByTimeAsync(STOP_DELAY_MS * 2)

		expect(suspend).not.toHaveBeenCalled()
	})
})
