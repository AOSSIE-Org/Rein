import { describe, it, expect, vi, beforeEach } from "vitest"
import { InputHandler } from "../../src/server/InputHandler"
import { mouse } from "@nut-tree-fork/nut-js"

// Mock the nut-js mouse module
vi.mock("@nut-tree-fork/nut-js", () => ({
	mouse: {
		config: { mouseSpeed: 1000 },
		scrollDown: vi.fn().mockResolvedValue(undefined),
		scrollUp: vi.fn().mockResolvedValue(undefined),
		scrollLeft: vi.fn().mockResolvedValue(undefined),
		scrollRight: vi.fn().mockResolvedValue(undefined),
		getPosition: vi.fn().mockResolvedValue({ x: 0, y: 0 }),
		setPosition: vi.fn().mockResolvedValue(undefined),
		pressButton: vi.fn().mockResolvedValue(undefined),
		releaseButton: vi.fn().mockResolvedValue(undefined),
	},
	keyboard: {
		config: {},
		pressKey: vi.fn().mockResolvedValue(undefined),
		releaseKey: vi.fn().mockResolvedValue(undefined),
		type: vi.fn().mockResolvedValue(undefined),
	},
	Button: { LEFT: 0, RIGHT: 1, MIDDLE: 2 },
	Key: {
		LeftControl: "LeftControl",
		LeftSuper: "LeftSuper",
		C: "C",
		V: "V",
	},
	Point: class Point {
		constructor(
			public x: number,
			public y: number,
		) {}
	},
}))

// Mock ydotool module
vi.mock("../../src/server/ydotool", () => ({
	moveRelative: vi.fn().mockResolvedValue(false),
	checkYdotool: vi.fn().mockResolvedValue(false),
}))

describe("InputHandler - Wheel Scroll Conversion", () => {
	let handler: InputHandler

	beforeEach(() => {
		handler = new InputHandler(0) // No throttling for tests
		vi.clearAllMocks()
	})

	it("converts 100 pixels to 1 wheel step", async () => {
		await handler.handleMessage({
			type: "scroll",
			dx: 0,
			dy: 100,
		})

		expect(mouse.scrollDown).toHaveBeenCalledWith(1)
		expect(mouse.scrollDown).toHaveBeenCalledTimes(1)
	})

	it("converts -100 pixels to 1 wheel step upward", async () => {
		await handler.handleMessage({
			type: "scroll",
			dx: 0,
			dy: -100,
		})

		expect(mouse.scrollUp).toHaveBeenCalledWith(1)
		expect(mouse.scrollUp).toHaveBeenCalledTimes(1)
	})

	it("accumulates fractional pixels across multiple events", async () => {
		// 30 events of 10 pixels each should give 3 wheel steps total
		for (let i = 0; i < 30; i++) {
			await handler.handleMessage({
				type: "scroll",
				dx: 0,
				dy: 10,
			})
		}

		// Count total calls to scrollDown
		const calls = vi.mocked(mouse.scrollDown).mock.calls
		const totalSteps = calls.reduce((sum, call) => sum + call[0], 0)

		expect(totalSteps).toBe(3)
	})

	it("handles horizontal scroll with 100 pixels = 1 step", async () => {
		await handler.handleMessage({
			type: "scroll",
			dx: 100,
			dy: 0,
		})

		expect(mouse.scrollRight).toHaveBeenCalledWith(1)
		expect(mouse.scrollRight).toHaveBeenCalledTimes(1)
	})

	it("handles negative horizontal scroll", async () => {
		await handler.handleMessage({
			type: "scroll",
			dx: -100,
			dy: 0,
		})

		expect(mouse.scrollLeft).toHaveBeenCalledWith(1)
		expect(mouse.scrollLeft).toHaveBeenCalledTimes(1)
	})

	it("handles both horizontal and vertical scroll together", async () => {
		await handler.handleMessage({
			type: "scroll",
			dx: 100,
			dy: 100,
		})

		expect(mouse.scrollDown).toHaveBeenCalledWith(1)
		expect(mouse.scrollRight).toHaveBeenCalledWith(1)
	})

	it("does not scroll when pixels are below threshold", async () => {
		await handler.handleMessage({
			type: "scroll",
			dx: 0,
			dy: 50,
		})

		// Should not call any scroll function since 50 pixels < 100
		expect(mouse.scrollDown).not.toHaveBeenCalled()
		expect(mouse.scrollUp).not.toHaveBeenCalled()
	})

	it("handles inverted scrolling direction correctly", async () => {
		// The inversion happens client-side in useTrackpadGesture
		// Here we test that negative values scroll up as expected
		await handler.handleMessage({
			type: "scroll",
			dx: 0,
			dy: -200,
		})

		expect(mouse.scrollUp).toHaveBeenCalledWith(2)
	})

	it("handles floating-point precision correctly", async () => {
		// Ten events of 10 pixels each should give exactly 1 step
		// This tests that 10 * 0.1 = 1.0 without floating-point error
		for (let i = 0; i < 10; i++) {
			await handler.handleMessage({
				type: "scroll",
				dx: 0,
				dy: 10,
			})
		}

		const calls = vi.mocked(mouse.scrollDown).mock.calls
		const totalSteps = calls.reduce((sum, call) => sum + call[0], 0)

		expect(totalSteps).toBe(1)
	})

	it("clamps large scroll distances", async () => {
		// 20000 pixels gets clamped to MAX_COORD (2000) first,
		// then converted to 20 steps (2000 ÷ 100)
		await handler.handleMessage({
			type: "scroll",
			dx: 0,
			dy: 20000,
		})

		expect(mouse.scrollDown).toHaveBeenCalledWith(20)
	})
})
