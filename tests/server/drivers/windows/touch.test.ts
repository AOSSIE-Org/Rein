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

vi.mock("@imxade/inject/windows", () => ({
	injectPointerInput: injectPointerInputMock,
	destroySyntheticPointerDevice: destroyDeviceMock,
	PT_TOUCHPAD: 5,
	POINTER_FEEDBACK_NONE: 3,
	POINTER_FLAG_NEW: 0x00000001,
	POINTER_FLAG_INRANGE: 0x00000002,
	POINTER_FLAG_INCONTACT: 0x00000004,
	POINTER_FLAG_PRIMARY: 0x00002000,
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
	beforeEach(() => {
		vi.clearAllMocks()
		createDevice2Mock.mockReturnValue({ handle: 1 })
		injectPointerInputMock.mockReturnValue(true)
		vi.spyOn(console, "log").mockImplementation(() => {})
		vi.spyOn(console, "error").mockImplementation(() => {})
		vi.spyOn(console, "warn").mockImplementation(() => {})
	})

	afterEach(() => {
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
			expect.any(Error),
		)

		touch.injectTouch([{ id: 1, x: 100, y: 200, state: "down" }])
		expect(injectPointerInputMock).not.toHaveBeenCalled()
	})

	it("injects PT_TOUCHPAD frames with HIMETRIC coordinates and releases on destroy", () => {
		const touch = new WindowsTouch()
		touch.injectTouch([{ id: 10, x: 500, y: 300, state: "down" }])

		expect(injectPointerInputMock).toHaveBeenCalledTimes(1)
		const [, frame, count] = injectPointerInputMock.mock.calls[0]
		expect(count).toBe(1)
		expect(frame[0].type).toBe(5)
		expect(frame[0].touchInfo.pointerInfo.pointerType).toBe(5)
		expect(frame[0].touchInfo.pointerInfo.ptHimetricLocation).toEqual({
			x: 500,
			y: 300,
		})

		touch.destroy()
		expect(injectPointerInputMock).toHaveBeenCalledTimes(2)
		expect(destroyDeviceMock).toHaveBeenCalledWith({ handle: 1 })
	})
})
