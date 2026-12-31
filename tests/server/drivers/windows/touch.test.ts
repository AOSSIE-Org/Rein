import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const {
	createDevice2Mock,
	injectPointerInputMock,
	destroyDeviceMock,
	koffiStructMock,
} = vi.hoisted(() => ({
	createDevice2Mock: vi.fn(),
	injectPointerInputMock: vi.fn(),
	destroyDeviceMock: vi.fn(),
	koffiStructMock: vi.fn(() => ({})),
}))

vi.mock("koffi", () => ({
	default: {
		struct: koffiStructMock,
		load: vi.fn(() => ({
			func: vi.fn(() => createDevice2Mock),
		})),
	},
}))

const POINTER_FLAG_NEW = 0x00000001
const POINTER_FLAG_INCONTACT = 0x00000004
const POINTER_FLAG_CONFIDENCE = 0x00004000
const POINTER_FLAG_DOWN = 0x00010000
const POINTER_FLAG_UP = 0x00040000

vi.mock("@imxade/inject/windows", () => ({
	injectPointerInput: injectPointerInputMock,
	destroySyntheticPointerDevice: destroyDeviceMock,
	PT_TOUCHPAD: 5,
	POINTER_FEEDBACK_NONE: 3,
	POINTER_FLAG_NEW: 0x00000001,
	POINTER_FLAG_INRANGE: 0x00000002,
	POINTER_FLAG_INCONTACT: 0x00000004,
	POINTER_FLAG_PRIMARY: 0x00002000,
	POINTER_FLAG_CONFIDENCE: 0x00004000,
	POINTER_FLAG_DOWN: 0x00010000,
	POINTER_FLAG_UPDATE: 0x00020000,
	POINTER_FLAG_UP: 0x00040000,
	TOUCH_MASK_CONTACTAREA: 0x00000001,
}))

import { WindowsTouch } from "@/server/drivers/windows/touch.ts"
import {
	SDCO_PHYSICAL_SIZE,
	TOUCHPAD_HEIGHT_HIMETRIC,
	TOUCHPAD_MAX_CONTACTS,
	TOUCHPAD_WIDTH_HIMETRIC,
} from "@/server/drivers/windows/constants.ts"

describe("WindowsTouch", () => {
	const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
		process,
		"platform",
	)

	beforeEach(() => {
		vi.clearAllMocks()
		Object.defineProperty(process, "platform", {
			value: "win32",
			configurable: true,
		})
		createDevice2Mock.mockReturnValue({ handle: 1 })
		injectPointerInputMock.mockReturnValue(true)
		vi.spyOn(console, "log").mockImplementation(() => {})
		vi.spyOn(console, "error").mockImplementation(() => {})
		vi.spyOn(console, "warn").mockImplementation(() => {})
	})

	afterEach(() => {
		if (originalPlatformDescriptor) {
			Object.defineProperty(process, "platform", originalPlatformDescriptor)
		}
		vi.restoreAllMocks()
	})

	it("initializes a PT_TOUCHPAD device via CreateSyntheticPointerDevice2", () => {
		new WindowsTouch()

		expect(createDevice2Mock).toHaveBeenCalledTimes(1)
		expect(createDevice2Mock).toHaveBeenCalledWith({
			pointerType: 5,
			maxCount: TOUCHPAD_MAX_CONTACTS,
			feedbackMode: 3,
			hMonitor: null,
			deviceWidth: TOUCHPAD_WIDTH_HIMETRIC,
			deviceHeight: TOUCHPAD_HEIGHT_HIMETRIC,
			options: SDCO_PHYSICAL_SIZE,
		})
	})

	it("logs an error and becomes a no-op when CreateSyntheticPointerDevice2 returns null", () => {
		createDevice2Mock.mockReturnValue(null)
		const touch = new WindowsTouch()

		expect(console.error).toHaveBeenCalledWith(
			"[WindowsTouch] Failed to initialize touch device:",
			expect.objectContaining({
				message: "CreateSyntheticPointerDevice2 failed",
			}),
		)

		touch.injectTouch([{ id: 1, x: 100, y: 200, state: "down" }])
		expect(injectPointerInputMock).not.toHaveBeenCalled()
	})

	it("injects PT_TOUCHPAD frames with HIMETRIC coordinates and releases on destroy", () => {
		const touch = new WindowsTouch({ screenWidth: 1920, screenHeight: 1080 })
		touch.injectTouch([{ id: 10, x: 500, y: 300, state: "down" }])

		expect(injectPointerInputMock).toHaveBeenCalledTimes(1)
		const [, frame, count] = injectPointerInputMock.mock.calls[0]
		expect(count).toBe(1)
		expect(frame[0].type).toBe(5)
		expect(frame[0].touchInfo.pointerInfo.pointerType).toBe(5)
		expect(frame[0].touchInfo.pointerInfo.ptPixelLocation).toEqual({
			x: 500,
			y: 300,
		})
		expect(frame[0].touchInfo.pointerInfo.ptHimetricLocation).toEqual({
			x: 2604,
			y: 1667,
		})
		expect(frame[0].touchInfo.pointerInfo.ptHimetricLocationRaw).toEqual({
			x: 2604,
			y: 1667,
		})

		const originalPointerId = frame[0].touchInfo.pointerInfo.pointerId
		expect(
			frame[0].touchInfo.pointerInfo.pointerFlags & POINTER_FLAG_CONFIDENCE,
		).toBe(POINTER_FLAG_CONFIDENCE)
		expect(
			frame[0].touchInfo.pointerInfo.pointerFlags &
				(POINTER_FLAG_DOWN | POINTER_FLAG_NEW | POINTER_FLAG_INCONTACT),
		).toBe(POINTER_FLAG_DOWN | POINTER_FLAG_NEW | POINTER_FLAG_INCONTACT)

		touch.destroy()
		expect(injectPointerInputMock).toHaveBeenCalledTimes(2)
		const [, releaseFrame, releaseCount] = injectPointerInputMock.mock.calls[1]
		expect(releaseCount).toBe(1)
		const releaseInfo = releaseFrame[0].touchInfo.pointerInfo
		expect(releaseInfo.pointerId).toBe(originalPointerId)
		expect(releaseInfo.pointerFlags & POINTER_FLAG_UP).toBe(POINTER_FLAG_UP)
		expect(releaseInfo.pointerFlags & POINTER_FLAG_INCONTACT).toBe(0)
		expect(releaseInfo.pointerFlags & POINTER_FLAG_CONFIDENCE).toBe(
			POINTER_FLAG_CONFIDENCE,
		)
		expect(destroyDeviceMock).toHaveBeenCalledWith({ handle: 1 })
		expect(injectPointerInputMock.mock.invocationCallOrder[1]).toBeLessThan(
			destroyDeviceMock.mock.invocationCallOrder[0],
		)
	})

	it("releases occupied pointer IDs before allocating replacements at max contacts", () => {
		const touch = new WindowsTouch({ screenWidth: 1000, screenHeight: 500 })
		touch.injectTouch([
			{ id: 1, x: 100, y: 100, state: "down" },
			{ id: 2, x: 200, y: 100, state: "down" },
			{ id: 3, x: 300, y: 100, state: "down" },
			{ id: 4, x: 400, y: 100, state: "down" },
			{ id: 5, x: 500, y: 100, state: "down" },
		])

		const initialFrame = injectPointerInputMock.mock.calls[0][1]
		const releasedPointerId = initialFrame[0].touchInfo.pointerInfo.pointerId

		touch.injectTouch([
			{ id: 1, x: 100, y: 100, state: "up" },
			{ id: 6, x: 600, y: 250, state: "down" },
		])

		expect(injectPointerInputMock).toHaveBeenCalledTimes(3)
		const [, releaseFrame, releaseCount] = injectPointerInputMock.mock.calls[1]
		expect(releaseCount).toBe(1)
		expect(releaseFrame[0].touchInfo.pointerInfo.pointerId).toBe(
			releasedPointerId,
		)
		expect(
			releaseFrame[0].touchInfo.pointerInfo.pointerFlags & POINTER_FLAG_UP,
		).toBe(POINTER_FLAG_UP)
		expect(
			releaseFrame[0].touchInfo.pointerInfo.pointerFlags &
				POINTER_FLAG_INCONTACT,
		).toBe(0)

		const [, replacementFrame, replacementCount] =
			injectPointerInputMock.mock.calls[2]
		expect(replacementCount).toBe(1)
		expect(replacementFrame[0].touchInfo.pointerInfo.pointerId).toBe(
			releasedPointerId,
		)
		expect(
			replacementFrame[0].touchInfo.pointerInfo.pointerFlags &
				(POINTER_FLAG_DOWN | POINTER_FLAG_NEW | POINTER_FLAG_INCONTACT),
		).toBe(POINTER_FLAG_DOWN | POINTER_FLAG_NEW | POINTER_FLAG_INCONTACT)
	})

	it("does not reuse a pointer ID when the release frame fails to inject", () => {
		const touch = new WindowsTouch({ screenWidth: 1000, screenHeight: 500 })
		touch.injectTouch([
			{ id: 1, x: 100, y: 100, state: "down" },
			{ id: 2, x: 200, y: 100, state: "down" },
			{ id: 3, x: 300, y: 100, state: "down" },
			{ id: 4, x: 400, y: 100, state: "down" },
			{ id: 5, x: 500, y: 100, state: "down" },
		])

		injectPointerInputMock.mockReturnValueOnce(false)
		touch.injectTouch([
			{ id: 1, x: 100, y: 100, state: "up" },
			{ id: 6, x: 600, y: 250, state: "down" },
		])

		// Only the failed release frame was sent; replacement was not attempted.
		expect(injectPointerInputMock).toHaveBeenCalledTimes(2)

		// Source ID 1 must still be tracked, so allocating ID 6 alone fails.
		expect(() =>
			touch.injectTouch([{ id: 6, x: 600, y: 250, state: "down" }]),
		).toThrow("Cannot allocate pointer ID: max contacts reached")
	})

	it("defers updateConfig changes until active contacts are released", () => {
		const touch = new WindowsTouch({ screenWidth: 1000, screenHeight: 500 })
		touch.injectTouch([{ id: 1, x: 500, y: 250, state: "down" }])
		touch.updateConfig({ screenWidth: 2000, screenHeight: 1000 })

		touch.injectTouch([{ id: 1, x: 500, y: 250, state: "move" }])
		const [, moveFrame] = injectPointerInputMock.mock.calls[1]
		expect(moveFrame[0].touchInfo.pointerInfo.ptHimetricLocation).toEqual({
			x: 5000,
			y: 3000,
		})

		touch.injectTouch([{ id: 1, x: 500, y: 250, state: "up" }])
		touch.injectTouch([{ id: 2, x: 500, y: 250, state: "down" }])
		const [, nextGestureFrame] = injectPointerInputMock.mock.calls[3]
		expect(
			nextGestureFrame[0].touchInfo.pointerInfo.ptHimetricLocation,
		).toEqual({
			x: 2500,
			y: 1500,
		})
	})

	it("updates screen dimensions via updateConfig and clamps HIMETRIC bounds", () => {
		const touch = new WindowsTouch({ screenWidth: 1920, screenHeight: 1080 })
		touch.updateConfig({ screenWidth: 1000, screenHeight: 500 })

		touch.injectTouch([{ id: 1, x: 500, y: 250, state: "down" }])
		const [, midFrame] = injectPointerInputMock.mock.calls[0]
		expect(midFrame[0].touchInfo.pointerInfo.ptHimetricLocation).toEqual({
			x: 5000,
			y: 3000,
		})

		touch.injectTouch([{ id: 1, x: 2000, y: -50, state: "move" }])
		const [, clampedFrame] = injectPointerInputMock.mock.calls[1]
		expect(clampedFrame[0].touchInfo.pointerInfo.ptHimetricLocation).toEqual({
			x: TOUCHPAD_WIDTH_HIMETRIC - 1,
			y: 0,
		})
	})
})
