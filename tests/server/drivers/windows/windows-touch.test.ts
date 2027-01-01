import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_CONTACTS } from "../../../../src/server/drivers/windows/constants.ts"

interface FrameEntry {
	type: number
	touchInfo: {
		pointerInfo: {
			pointerId: number
			pointerFlags: number
			ptPixelLocation: { x: number; y: number }
		}
	}
}

const {
	mockDevice,
	createSyntheticPointerDevice,
	injectPointerInput,
	destroySyntheticPointerDevice,
} = vi.hoisted(() => {
	const mockDevice = { handle: "mock-touch-device" }
	return {
		mockDevice,
		createSyntheticPointerDevice: vi.fn(() => mockDevice),
		injectPointerInput: vi.fn(
			(_device: unknown, _frame: FrameEntry[], _count: number) => true,
		),
		destroySyntheticPointerDevice: vi.fn(),
	}
})

vi.mock("@imxade/inject/windows", () => ({
	createSyntheticPointerDevice,
	injectPointerInput,
	destroySyntheticPointerDevice,
	PT_TOUCHPAD: 2,
	POINTER_FLAG_NEW: 0x00000001,
	POINTER_FLAG_INRANGE: 0x00000002,
	POINTER_FLAG_INCONTACT: 0x00000004,
	POINTER_FLAG_PRIMARY: 0x00002000,
	POINTER_FLAG_DOWN: 0x00010000,
	POINTER_FLAG_UPDATE: 0x00020000,
	POINTER_FLAG_UP: 0x00040000,
	TOUCH_MASK_CONTACTAREA: 0x00000001,
}))

import { WindowsTouch } from "../../../../src/server/drivers/windows/touch.ts"

describe("WindowsTouch pointer lifecycle", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.spyOn(console, "log").mockImplementation(() => {})
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "error").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("ignores orphaned up events without allocating a pointer ID or calling injectPointerInput", () => {
		const touch = new WindowsTouch()

		touch.injectTouch([{ id: 42, x: 100, y: 200, state: "up" }])

		expect(injectPointerInput).not.toHaveBeenCalled()

		// Subsequent real down should still receive the primary flag cleanly
		touch.injectTouch([{ id: 7, x: 10, y: 20, state: "down" }])
		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		const frame = injectPointerInput.mock.calls[0][1]
		expect(frame).toHaveLength(1)
		expect(frame[0].touchInfo.pointerInfo.pointerFlags & 0x00002000).toBe(
			0x00002000,
		)
	})

	it("does not throw or drop active contacts when MAX_CONTACTS is exceeded", () => {
		const touch = new WindowsTouch()

		const initial = Array.from({ length: MAX_CONTACTS }, (_, i) => ({
			id: i,
			x: i * 10,
			y: i * 10,
			state: "down" as const,
		}))
		touch.injectTouch(initial)
		injectPointerInput.mockClear()

		// 11th contact down + existing contact 0 up + existing contact 1 move
		expect(() =>
			touch.injectTouch([
				{ id: 99, x: 500, y: 500, state: "down" },
				{ id: 0, x: 0, y: 0, state: "up" },
				{ id: 1, x: 25, y: 35, state: "move" },
			]),
		).not.toThrow()

		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		const frame = injectPointerInput.mock.calls[0][1]
		expect(frame).toHaveLength(2)
	})

	it("splits same-batch up and down for the same contact id into sequential frames", () => {
		const touch = new WindowsTouch()

		touch.injectTouch([{ id: 5, x: 10, y: 10, state: "down" }])
		injectPointerInput.mockClear()

		touch.injectTouch([
			{ id: 5, x: 10, y: 10, state: "up" },
			{ id: 5, x: 20, y: 20, state: "down" },
		])

		expect(injectPointerInput).toHaveBeenCalledTimes(2)
		const releaseFrame = injectPointerInput.mock.calls[0][1]
		expect(releaseFrame).toHaveLength(1)
		// POINTER_FLAG_UP = 0x00040000
		expect(
			releaseFrame[0].touchInfo.pointerInfo.pointerFlags & 0x00040000,
		).toBe(0x00040000)

		const downFrame = injectPointerInput.mock.calls[1][1]
		expect(downFrame).toHaveLength(1)
		// POINTER_FLAG_DOWN = 0x00010000, POINTER_FLAG_NEW = 0x00000001
		expect(downFrame[0].touchInfo.pointerInfo.pointerFlags & 0x00010001).toBe(
			0x00010001,
		)
		expect(downFrame[0].touchInfo.pointerInfo.ptPixelLocation).toEqual({
			x: 20,
			y: 20,
		})

		// Subsequent move updates the restarted contact normally
		injectPointerInput.mockClear()
		touch.injectTouch([{ id: 5, x: 25, y: 25, state: "move" }])
		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		expect(
			injectPointerInput.mock.calls[0][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00020000,
		).toBe(0x00020000)
	})

	it("coalesces same-batch move+up and move+move per contact id", () => {
		const touch = new WindowsTouch()

		touch.injectTouch([
			{ id: 5, x: 10, y: 10, state: "down" },
			{ id: 6, x: 20, y: 20, state: "down" },
		])
		injectPointerInput.mockClear()

		touch.injectTouch([
			{ id: 5, x: 15, y: 15, state: "move" },
			{ id: 5, x: 18, y: 19, state: "up" },
			{ id: 6, x: 22, y: 22, state: "move" },
			{ id: 6, x: 30, y: 40, state: "move" },
		])

		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		const frame = injectPointerInput.mock.calls[0][1]
		expect(frame).toHaveLength(2)

		const contact5 = frame.find((f) => f.touchInfo.pointerInfo.pointerId === 0)
		const contact6 = frame.find((f) => f.touchInfo.pointerInfo.pointerId === 1)
		if (!contact5 || !contact6) {
			throw new Error("Expected both contacts in frame")
		}
		// POINTER_FLAG_UP = 0x00040000
		expect(contact5.touchInfo.pointerInfo.pointerFlags & 0x00040000).toBe(
			0x00040000,
		)
		expect(contact5.touchInfo.pointerInfo.ptPixelLocation).toEqual({
			x: 18,
			y: 19,
		})
		// POINTER_FLAG_UPDATE = 0x00020000
		expect(contact6.touchInfo.pointerInfo.pointerFlags & 0x00020000).toBe(
			0x00020000,
		)
		expect(contact6.touchInfo.pointerInfo.ptPixelLocation).toEqual({
			x: 30,
			y: 40,
		})
	})

	it("selects primarySourceId from admitted contacts rather than skipped overflow contacts", () => {
		const touch = new WindowsTouch()
		const batch = [
			...Array.from({ length: MAX_CONTACTS }, (_, i) => ({
				id: i,
				x: i * 10,
				y: i * 10,
				state: "move" as const,
			})),
			{ id: 99, x: 999, y: 999, state: "down" as const },
		]
		touch.injectTouch(batch)

		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		const frame = injectPointerInput.mock.calls[0][1]
		expect(frame).toHaveLength(MAX_CONTACTS)
		// POINTER_FLAG_PRIMARY = 0x00002000
		const primaryEntries = frame.filter(
			(f) => (f.touchInfo.pointerInfo.pointerFlags & 0x00002000) !== 0,
		)
		expect(primaryEntries).toHaveLength(1)
		expect(primaryEntries[0].touchInfo.pointerInfo.pointerId).toBe(0)
	})

	it("emits ordered DOWN and UP frames and recovers pointer slots for same-batch down+up contacts", () => {
		const touch = new WindowsTouch()

		for (let i = 0; i < MAX_CONTACTS + 2; i++) {
			touch.injectTouch([
				{ id: 100 + i, x: 10, y: 10, state: "down" },
				{ id: 100 + i, x: 12, y: 12, state: "up" },
			])
		}

		expect(injectPointerInput).toHaveBeenCalledTimes((MAX_CONTACTS + 2) * 2)
		for (let i = 0; i < MAX_CONTACTS + 2; i++) {
			const downFrame = injectPointerInput.mock.calls[i * 2][1]
			const upFrame = injectPointerInput.mock.calls[i * 2 + 1][1]
			expect(downFrame).toHaveLength(1)
			expect(upFrame).toHaveLength(1)
			// POINTER_FLAG_DOWN | POINTER_FLAG_NEW = 0x00010001
			expect(downFrame[0].touchInfo.pointerInfo.pointerFlags & 0x00010001).toBe(
				0x00010001,
			)
			// POINTER_FLAG_UP = 0x00040000
			expect(upFrame[0].touchInfo.pointerInfo.pointerFlags & 0x00040000).toBe(
				0x00040000,
			)
		}

		injectPointerInput.mockClear()
		touch.injectTouch([{ id: 999, x: 50, y: 50, state: "down" }])
		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		expect(injectPointerInput.mock.calls[0][1]).toHaveLength(1)
	})

	it("emits DOWN|NEW when a newly allocated contact arrives as move after release or overflow", () => {
		const touch = new WindowsTouch()

		// Path 1: tracked contact receives [up 5, move 5]
		touch.injectTouch([{ id: 5, x: 10, y: 10, state: "down" }])
		injectPointerInput.mockClear()
		touch.injectTouch([
			{ id: 5, x: 10, y: 10, state: "up" },
			{ id: 5, x: 20, y: 20, state: "move" },
		])
		expect(injectPointerInput).toHaveBeenCalledTimes(2)
		expect(
			injectPointerInput.mock.calls[0][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00040000,
		).toBe(0x00040000)
		expect(
			injectPointerInput.mock.calls[1][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00010001,
		).toBe(0x00010001)

		// Path 2: overflow slot reuse ([down 99, up 0] while full, then move 99)
		const fullTouch = new WindowsTouch()
		fullTouch.injectTouch(
			Array.from({ length: MAX_CONTACTS }, (_, i) => ({
				id: i,
				x: i * 10,
				y: i * 10,
				state: "down" as const,
			})),
		)
		fullTouch.injectTouch([
			{ id: 99, x: 90, y: 90, state: "down" },
			{ id: 0, x: 0, y: 0, state: "up" },
		])
		injectPointerInput.mockClear()
		fullTouch.injectTouch([{ id: 99, x: 95, y: 95, state: "move" }])
		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		expect(
			injectPointerInput.mock.calls[0][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00010001,
		).toBe(0x00010001)
	})

	it("flushes unmapped move before up and recovers slots for [move, up] and [up, move, up]", () => {
		const touch = new WindowsTouch()

		// [move, up] on empty driver for > MAX_CONTACTS distinct IDs must not leak slots
		for (let i = 0; i < MAX_CONTACTS + 2; i++) {
			touch.injectTouch([
				{ id: 200 + i, x: 10, y: 10, state: "move" },
				{ id: 200 + i, x: 12, y: 12, state: "up" },
			])
		}
		expect(injectPointerInput).toHaveBeenCalledTimes((MAX_CONTACTS + 2) * 2)
		for (let i = 0; i < MAX_CONTACTS + 2; i++) {
			// Frame 0: DOWN|NEW, Frame 1: UP
			expect(
				injectPointerInput.mock.calls[i * 2][1][0].touchInfo.pointerInfo
					.pointerFlags & 0x00010001,
			).toBe(0x00010001)
			expect(
				injectPointerInput.mock.calls[i * 2 + 1][1][0].touchInfo.pointerInfo
					.pointerFlags & 0x00040000,
			).toBe(0x00040000)
		}

		// [up, move, up] on tracked contact must release, emit DOWN|NEW, then release again
		const trackedTouch = new WindowsTouch()
		trackedTouch.injectTouch([{ id: 5, x: 10, y: 10, state: "down" }])
		injectPointerInput.mockClear()
		trackedTouch.injectTouch([
			{ id: 5, x: 10, y: 10, state: "up" },
			{ id: 5, x: 20, y: 20, state: "move" },
			{ id: 5, x: 22, y: 22, state: "up" },
		])
		expect(injectPointerInput).toHaveBeenCalledTimes(3)
		expect(
			injectPointerInput.mock.calls[0][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00040000,
		).toBe(0x00040000)
		expect(
			injectPointerInput.mock.calls[1][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00010001,
		).toBe(0x00010001)
		expect(
			injectPointerInput.mock.calls[2][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00040000,
		).toBe(0x00040000)
	})

	it("blocks primary re-selection after primary lifts until all contacts lift", () => {
		const touch = new WindowsTouch()

		touch.injectTouch([
			{ id: 1, x: 10, y: 10, state: "down" },
			{ id: 2, x: 20, y: 20, state: "down" },
		])
		// Release primary contact 1 while contact 2 remains active
		touch.injectTouch([
			{ id: 1, x: 10, y: 10, state: "up" },
			{ id: 2, x: 25, y: 25, state: "move" },
		])
		injectPointerInput.mockClear()

		// Reusing source ID 1 while contact 2 is still down must NOT mark it PRIMARY
		touch.injectTouch([
			{ id: 1, x: 30, y: 30, state: "down" },
			{ id: 2, x: 26, y: 26, state: "move" },
		])

		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		const frame = injectPointerInput.mock.calls[0][1]
		expect(frame).toHaveLength(2)
		for (const entry of frame) {
			expect(entry.touchInfo.pointerInfo.pointerFlags & 0x00002000).toBe(0)
		}

		// Once all contacts lift, the next contact becomes primary again
		touch.injectTouch([
			{ id: 1, x: 30, y: 30, state: "up" },
			{ id: 2, x: 26, y: 26, state: "up" },
		])
		injectPointerInput.mockClear()
		touch.injectTouch([{ id: 3, x: 40, y: 40, state: "down" }])
		expect(
			injectPointerInput.mock.calls[0][1][0].touchInfo.pointerInfo
				.pointerFlags & 0x00002000,
		).toBe(0x00002000)
	})

	it("releases all active contacts and destroys the synthetic pointer device on destroy", () => {
		const touch = new WindowsTouch()

		touch.injectTouch([
			{ id: 1, x: 10, y: 10, state: "down" },
			{ id: 2, x: 20, y: 20, state: "down" },
		])
		injectPointerInput.mockClear()

		touch.destroy()

		expect(injectPointerInput).toHaveBeenCalledTimes(1)
		const frame = injectPointerInput.mock.calls[0][1]
		expect(frame).toHaveLength(2)
		expect(destroySyntheticPointerDevice).toHaveBeenCalledWith(mockDevice)
	})
})
