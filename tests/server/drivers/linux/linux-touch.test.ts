import { beforeEach, describe, expect, it, vi } from "vitest"
import {
	ABS_MT_POSITION_X,
	ABS_MT_POSITION_Y,
	ABS_MT_SLOT,
	ABS_MT_TRACKING_ID,
	BTN_TOOL_DOUBLETAP,
	BTN_TOOL_FINGER,
	BTN_TOOL_QUADTAP,
	BTN_TOOL_TRIPLETAP,
	BTN_TOUCH,
	EV_ABS,
	EV_KEY,
	KEY_PRESS,
	KEY_RELEASE,
	MAX_CONTACTS,
	MT_TRACKING_ID_RELEASED,
} from "../../../../src/server/drivers/linux/constants.ts"
import {
	LinuxTouch,
	type TouchUinputDevice,
} from "../../../../src/server/drivers/linux/touch.ts"

interface EmittedEvent {
	type: number
	code: number
	value: number
}

function createMockDevice() {
	const events: EmittedEvent[] = []
	let syncCount = 0
	const syncMock = vi.fn(() => {
		syncCount++
	})
	const emitMock = vi.fn((type: number, code: number, value: number) => {
		events.push({ type, code, value })
	})
	const device: TouchUinputDevice = {
		emit: emitMock,
		sync: syncMock,
	}
	return { device, events, getSyncCount: () => syncCount, syncMock, emitMock }
}

describe("LinuxTouch MT slot tracking", () => {
	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
	})

	it("re-selects slot after liftContact in the same frame so subsequent moves target the right slot", () => {
		const { device, events } = createMockDevice()
		const touch = new LinuxTouch(device)

		// Press two fingers: id=1 -> slot 0, id=2 -> slot 1
		touch.injectTouch([
			{ id: 1, x: 100, y: 100, state: "down" },
			{ id: 2, x: 200, y: 200, state: "down" },
		])
		events.length = 0

		// Same frame: id=1 moves (slot 0), id=2 lifts (switches to slot 1), id=1 moves again (must switch back to slot 0)
		touch.injectTouch([
			{ id: 1, x: 110, y: 110, state: "move" },
			{ id: 2, x: 200, y: 200, state: "up" },
			{ id: 1, x: 120, y: 125, state: "move" },
		])

		const slotEvents = events.filter(
			(e) => e.type === EV_ABS && e.code === ABS_MT_SLOT,
		)
		expect(slotEvents.map((e) => e.value)).toEqual([0, 1, 0])

		// Verify the final X/Y (120, 125) were emitted after the switch back to slot 0
		const lastSlot0Idx = events
			.map((e) => e.type === EV_ABS && e.code === ABS_MT_SLOT && e.value === 0)
			.lastIndexOf(true)
		const xAfterSlot0 = events
			.slice(lastSlot0Idx)
			.find((e) => e.type === EV_ABS && e.code === ABS_MT_POSITION_X)
		const yAfterSlot0 = events
			.slice(lastSlot0Idx)
			.find((e) => e.type === EV_ABS && e.code === ABS_MT_POSITION_Y)
		expect(xAfterSlot0?.value).toBe(120)
		expect(yAfterSlot0?.value).toBe(125)
	})

	it("handles up followed by down for the same contact id in a single batch", () => {
		const { device, events } = createMockDevice()
		const touch = new LinuxTouch(device)

		touch.injectTouch([{ id: 7, x: 50, y: 60, state: "down" }])
		events.length = 0

		touch.injectTouch([
			{ id: 7, x: 50, y: 60, state: "up" },
			{ id: 7, x: 300, y: 400, state: "down" },
		])

		const trackingEvents = events.filter(
			(e) => e.type === EV_ABS && e.code === ABS_MT_TRACKING_ID,
		)
		expect(trackingEvents).toHaveLength(2)
		expect(trackingEvents[0].value).toBe(MT_TRACKING_ID_RELEASED)
		expect(trackingEvents[1].value).toBeGreaterThan(0)

		// Contact 7 must still be active on the next move
		events.length = 0
		touch.injectTouch([{ id: 7, x: 310, y: 410, state: "move" }])
		const posX = events.find(
			(e) => e.type === EV_ABS && e.code === ABS_MT_POSITION_X,
		)
		expect(posX?.value).toBe(310)
		// No new tracking ID should be allocated on move
		expect(
			events.some((e) => e.type === EV_ABS && e.code === ABS_MT_TRACKING_ID),
		).toBe(false)
	})

	it("ignores up events for unknown contact ids without emitting sync", () => {
		const { device, events, getSyncCount } = createMockDevice()
		const touch = new LinuxTouch(device)

		touch.injectTouch([{ id: 999, x: 0, y: 0, state: "up" }])

		expect(events).toHaveLength(0)
		expect(getSyncCount()).toBe(0)
	})

	it("releases all active slots and multi-finger tool buttons on releaseAll", () => {
		const { device, events, getSyncCount } = createMockDevice()
		const touch = new LinuxTouch(device)

		touch.injectTouch([
			{ id: 1, x: 10, y: 10, state: "down" },
			{ id: 2, x: 20, y: 20, state: "down" },
		])
		events.length = 0

		touch.releaseAll()

		const releasedTrackingIds = events.filter(
			(e) =>
				e.type === EV_ABS &&
				e.code === ABS_MT_TRACKING_ID &&
				e.value === MT_TRACKING_ID_RELEASED,
		)
		expect(releasedTrackingIds).toHaveLength(2)

		const keyReleases = events
			.filter((e) => e.type === EV_KEY && e.value === KEY_RELEASE)
			.map((e) => e.code)
		expect(keyReleases).toContain(BTN_TOUCH)
		expect(keyReleases).toContain(BTN_TOOL_FINGER)
		expect(keyReleases).toContain(BTN_TOOL_DOUBLETAP)
		expect(keyReleases).toContain(BTN_TOOL_TRIPLETAP)
		expect(keyReleases).toContain(BTN_TOOL_QUADTAP)
		expect(getSyncCount()).toBe(2)

		// Subsequent releaseAll should be a no-op
		events.length = 0
		touch.releaseAll()
		expect(events).toHaveLength(0)
	})

	it("warns and skips contacts beyond MAX_CONTACTS without losing active contacts", () => {
		const { device, events } = createMockDevice()
		const touch = new LinuxTouch(device)

		const contacts = Array.from({ length: MAX_CONTACTS + 2 }, (_, i) => ({
			id: i,
			x: i * 10,
			y: i * 10,
			state: "down" as const,
		}))

		touch.injectTouch(contacts)

		const allocated = events.filter(
			(e) =>
				e.type === EV_ABS &&
				e.code === ABS_MT_TRACKING_ID &&
				e.value !== MT_TRACKING_ID_RELEASED,
		)
		expect(allocated).toHaveLength(MAX_CONTACTS)
		expect(
			events.some(
				(e) =>
					e.type === EV_KEY &&
					e.code === BTN_TOOL_QUADTAP &&
					e.value === KEY_PRESS,
			),
		).toBe(true)
	})

	it("retries failed sync on subsequent injectTouch or releaseAll even when contact map is empty", () => {
		const { device, syncMock, getSyncCount } = createMockDevice()
		const touch = new LinuxTouch(device)

		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "down" }])

		syncMock.mockImplementationOnce(() => {
			throw new Error("uinput write failed")
		})
		expect(() =>
			touch.injectTouch([{ id: 1, x: 10, y: 20, state: "up" }]),
		).toThrow("uinput write failed")

		const countBeforeRetry = getSyncCount()
		// Retrying the same up (now unknown) still flushes the pending SYN_REPORT
		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "up" }])
		expect(getSyncCount()).toBe(countBeforeRetry + 1)

		// If sync fails in releaseAll, a subsequent releaseAll also retries sync
		touch.injectTouch([{ id: 2, x: 30, y: 40, state: "down" }])
		syncMock.mockImplementationOnce(() => {
			throw new Error("uinput release failed")
		})
		expect(() => touch.releaseAll()).toThrow("uinput release failed")

		const countBeforeReleaseRetry = getSyncCount()
		touch.releaseAll()
		expect(getSyncCount()).toBe(countBeforeReleaseRetry + 1)
	})

	it("replays pending tool-button releases and sync when emitToolButtons throws after final up or releaseAll", () => {
		const { device, events, emitMock, getSyncCount } = createMockDevice()
		const touch = new LinuxTouch(device)

		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "down" }])

		// Fail on the first BTN_TOUCH release inside emitToolButtons
		let failedOnce = false
		emitMock.mockImplementation((type: number, code: number, value: number) => {
			if (
				!failedOnce &&
				type === EV_KEY &&
				code === BTN_TOUCH &&
				value === KEY_RELEASE
			) {
				failedOnce = true
				throw new Error("emit BTN_TOUCH failed")
			}
			events.push({ type, code, value })
		})

		expect(() =>
			touch.injectTouch([{ id: 1, x: 10, y: 20, state: "up" }]),
		).toThrow("emit BTN_TOUCH failed")

		events.length = 0
		const countBeforeRetry = getSyncCount()
		// Retrying the same up (now unknown) must replay emitToolButtons and sync
		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "up" }])
		expect(
			events.some(
				(e) =>
					e.type === EV_KEY &&
					codeIsTouchOrTool(e.code) &&
					e.value === KEY_RELEASE,
			),
		).toBe(true)
		expect(getSyncCount()).toBe(countBeforeRetry + 1)

		// Also verify releaseAll retries tool buttons when emitToolButtons throws
		touch.injectTouch([{ id: 2, x: 30, y: 40, state: "down" }])
		failedOnce = false
		expect(() => touch.releaseAll()).toThrow("emit BTN_TOUCH failed")

		events.length = 0
		const countBeforeReleaseRetry = getSyncCount()
		touch.releaseAll()
		expect(
			events.some(
				(e) =>
					e.type === EV_KEY && e.code === BTN_TOUCH && e.value === KEY_RELEASE,
			),
		).toBe(true)
		expect(getSyncCount()).toBe(countBeforeReleaseRetry + 1)
	})

	it("preserves pending tool-button and sync recovery when a later contact write fails after liftContact", () => {
		const { device, events, emitMock, getSyncCount } = createMockDevice()
		const touch = new LinuxTouch(device)

		touch.injectTouch([
			{ id: 1, x: 10, y: 20, state: "down" },
			{ id: 2, x: 30, y: 40, state: "down" },
		])

		// Fail on ABS_MT_POSITION_X for contact 2 after contact 1 has already been lifted
		let failedOnce = false
		emitMock.mockImplementation((type: number, code: number, value: number) => {
			if (
				!failedOnce &&
				type === EV_ABS &&
				code === ABS_MT_POSITION_X &&
				value === 35
			) {
				failedOnce = true
				throw new Error("uinput position write failed")
			}
			events.push({ type, code, value })
		})

		expect(() =>
			touch.injectTouch([
				{ id: 1, x: 10, y: 20, state: "up" },
				{ id: 2, x: 35, y: 45, state: "move" },
			]),
		).toThrow("uinput position write failed")

		events.length = 0
		const countBeforeRetry = getSyncCount()
		// Retrying up for contact 1 (already unmapped) must still emit updated tool buttons and sync
		touch.injectTouch([{ id: 1, x: 10, y: 20, state: "up" }])
		expect(
			events.some(
				(e) =>
					e.type === EV_KEY &&
					e.code === BTN_TOOL_FINGER &&
					e.value === KEY_PRESS,
			),
		).toBe(true)
		expect(getSyncCount()).toBe(countBeforeRetry + 1)
	})

	it("preserves pending tool-button and sync recovery when position write fails after tracking-id emission", () => {
		const { device, events, emitMock, getSyncCount } = createMockDevice()
		const touch = new LinuxTouch(device)

		let failedOnce = false
		emitMock.mockImplementation((type: number, code: number, value: number) => {
			if (!failedOnce && type === EV_ABS && code === ABS_MT_POSITION_X) {
				failedOnce = true
				throw new Error("position X failed")
			}
			events.push({ type, code, value })
		})

		expect(() =>
			touch.injectTouch([{ id: 1, x: 50, y: 60, state: "down" }]),
		).toThrow("position X failed")

		events.length = 0
		const countBeforeRetry = getSyncCount()
		// Subsequent unknown up must still flush pending tool buttons and sync
		touch.injectTouch([{ id: 999, x: 0, y: 0, state: "up" }])
		expect(
			events.some(
				(e) =>
					e.type === EV_KEY &&
					e.code === BTN_TOOL_FINGER &&
					e.value === KEY_PRESS,
			),
		).toBe(true)
		expect(getSyncCount()).toBe(countBeforeRetry + 1)
	})

	it("returns popped slot and allows retry when tracking-id emission fails during same-batch up/down reuse", () => {
		const { device, events, emitMock } = createMockDevice()
		const touch = new LinuxTouch(device)

		// Fill all MAX_CONTACTS slots so no spare slots remain
		const initialContacts = Array.from({ length: MAX_CONTACTS }, (_, i) => ({
			id: i + 1,
			x: (i + 1) * 10,
			y: (i + 1) * 10,
			state: "down" as const,
		}))
		touch.injectTouch(initialContacts)

		let failedOnce = false
		emitMock.mockImplementation((type: number, code: number, value: number) => {
			if (
				!failedOnce &&
				type === EV_ABS &&
				code === ABS_MT_TRACKING_ID &&
				value !== MT_TRACKING_ID_RELEASED
			) {
				failedOnce = true
				throw new Error("tracking id write failed")
			}
			events.push({ type, code, value })
		})

		expect(() =>
			touch.injectTouch([
				{ id: 1, x: 10, y: 20, state: "up" },
				{ id: 1, x: 30, y: 40, state: "down" },
			]),
		).toThrow("tracking id write failed")

		// Retrying down for id=1 must allocate a slot and emit a fresh positive tracking ID
		events.length = 0
		touch.injectTouch([{ id: 1, x: 30, y: 40, state: "down" }])
		expect(
			events.some(
				(e) =>
					e.type === EV_ABS && e.code === ABS_MT_TRACKING_ID && e.value > 0,
			),
		).toBe(true)
	})
})

function codeIsTouchOrTool(code: number): boolean {
	return code === BTN_TOUCH || code === BTN_TOOL_FINGER
}
