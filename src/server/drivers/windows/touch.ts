/**
 * Windows synthetic touch implementation.
 *
 * Manages multi-touch contact tracking and injects touchpad events
 * through the Windows Synthetic Pointer API. Handles pointer allocation,
 * contact lifecycle management, primary contact tracking, and touch
 * frame generation for native touch input emulation.
 */
import koffi from "koffi"
import {
	injectPointerInput,
	destroySyntheticPointerDevice,
	PT_TOUCHPAD,
	POINTER_FEEDBACK_NONE,
	POINTER_FLAG_NEW,
	POINTER_FLAG_INRANGE,
	POINTER_FLAG_INCONTACT,
	POINTER_FLAG_PRIMARY,
	POINTER_FLAG_DOWN,
	POINTER_FLAG_UPDATE,
	POINTER_FLAG_UP,
	TOUCH_MASK_CONTACTAREA,
} from "@imxade/inject/windows"
import {
	TOUCHPAD_MAX_CONTACTS,
	SDCO_PHYSICAL_SIZE,
	TOUCHPAD_WIDTH_HIMETRIC,
	TOUCHPAD_HEIGHT_HIMETRIC,
} from "./constants.ts"
import type { TouchContact } from "../../types.ts"

koffi.struct("ReinSYNTHETIC_DEVICE_CREATION_PARAMS", {
	pointerType: "uint32",
	maxCount: "uint32",
	feedbackMode: "uint32",
	hMonitor: "void *",
	deviceWidth: "uint32",
	deviceHeight: "uint32",
	options: "uint32",
})

let user32Lib: ReturnType<typeof koffi.load> | null = null
let createSyntheticPointerDevice2Native: ReturnType<
	ReturnType<typeof koffi.load>["func"]
> | null = null

function createSyntheticTouchpadDevice(): unknown {
	if (process.platform !== "win32") {
		throw new Error("Windows touch injection is only available on Windows")
	}
	if (!user32Lib) {
		user32Lib = koffi.load("user32.dll")
	}
	if (!createSyntheticPointerDevice2Native) {
		createSyntheticPointerDevice2Native = user32Lib.func(
			"void * CreateSyntheticPointerDevice2(const ReinSYNTHETIC_DEVICE_CREATION_PARAMS * pParams)",
		)
	}

	// PT_TOUCHPAD requires CreateSyntheticPointerDevice2 with SDCO_PHYSICAL_SIZE,
	// non-zero HIMETRIC dimensions, maxCount <= 5, and POINTER_FEEDBACK_NONE.
	const handle = createSyntheticPointerDevice2Native({
		pointerType: PT_TOUCHPAD,
		maxCount: TOUCHPAD_MAX_CONTACTS,
		feedbackMode: POINTER_FEEDBACK_NONE,
		hMonitor: null,
		deviceWidth: TOUCHPAD_WIDTH_HIMETRIC,
		deviceHeight: TOUCHPAD_HEIGHT_HIMETRIC,
		options: SDCO_PHYSICAL_SIZE,
	})
	if (!handle) {
		throw new Error("CreateSyntheticPointerDevice2 failed")
	}
	return handle
}

export class WindowsTouch {
	private device: unknown = null
	private contactIdMap = new Map<number, number>()
	private freePointerIds: number[] = []
	private primarySourceId: number | null = null
	private currentFrameId = 1

	constructor() {
		for (let i = TOUCHPAD_MAX_CONTACTS - 1; i >= 0; i--) {
			this.freePointerIds.push(i)
		}
		this.initialize()
	}

	private initialize(): void {
		if (this.device) return

		try {
			this.device = createSyntheticTouchpadDevice()
			console.log("[WindowsTouch] Touch device initialized")
		} catch (e) {
			console.error("[WindowsTouch] Failed to initialize touch device:", e)
		}
	}

	private getOrAllocPointerId(sourceId: number): number {
		const existing = this.contactIdMap.get(sourceId)
		if (existing !== undefined) return existing

		const id = this.freePointerIds.pop()
		if (id === undefined) {
			console.warn("[WindowsTouch] Max contacts reached")
			throw new Error("Cannot allocate pointer ID: max contacts reached")
		}
		this.contactIdMap.set(sourceId, id)
		return id
	}

	injectTouch(contacts: TouchContact[]): void {
		if (!this.device || contacts.length === 0) return

		if (this.primarySourceId === null) {
			const firstDown = contacts.find((c) => c.state === "down")
			this.primarySourceId = firstDown ? firstDown.id : contacts[0].id
		}

		const releasedIds: number[] = []
		const frame: Array<{ type: number; touchInfo: Record<string, unknown> }> =
			[]

		for (const contact of contacts) {
			const winId = this.getOrAllocPointerId(contact.id)
			let flags = POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT

			switch (contact.state) {
				case "down":
					flags |= POINTER_FLAG_DOWN | POINTER_FLAG_NEW
					break
				case "move":
					flags |= POINTER_FLAG_UPDATE
					break
				case "up":
					flags = (flags | POINTER_FLAG_UP) & ~POINTER_FLAG_INCONTACT
					releasedIds.push(contact.id)
					break
			}

			if (contact.id === this.primarySourceId) {
				flags |= POINTER_FLAG_PRIMARY
			}

			const x = Math.round(contact.x)
			const y = Math.round(contact.y)
			const contactSize = 2

			frame.push({
				type: PT_TOUCHPAD,
				touchInfo: {
					pointerInfo: {
						pointerType: PT_TOUCHPAD,
						pointerId: winId,
						frameId: this.currentFrameId,
						pointerFlags: flags,
						sourceDevice: null,
						hwndTarget: null,
						ptPixelLocation: { x, y },
						ptHimetricLocation: { x, y },
						ptPixelLocationRaw: { x: 0, y: 0 },
						ptHimetricLocationRaw: { x, y },
						dwTime: 0,
						historyCount: 0,
						InputData: 0,
						dwKeyStates: 0,
						PerformanceCount: 0,
						ButtonChangeType: 0,
					},
					touchFlags: 0,
					touchMask: TOUCH_MASK_CONTACTAREA,
					rcContact: {
						left: x - contactSize,
						top: y - contactSize,
						right: x + contactSize,
						bottom: y + contactSize,
					},
					rcContactRaw: {
						left: x - contactSize,
						top: y - contactSize,
						right: x + contactSize,
						bottom: y + contactSize,
					},
					orientation: 0,
					pressure: 512,
				},
			})
		}

		frame.sort(
			(a, b) =>
				(a.touchInfo as { pointerInfo: { pointerId: number } }).pointerInfo
					.pointerId -
				(b.touchInfo as { pointerInfo: { pointerId: number } }).pointerInfo
					.pointerId,
		)

		try {
			if (injectPointerInput(this.device, frame, frame.length)) {
				this.currentFrameId = (this.currentFrameId % 0xffffffff) + 1
			}
		} catch (e) {
			console.error("[WindowsTouch] Error injecting pointer input:", e)
		}

		for (const id of releasedIds) {
			const winId = this.contactIdMap.get(id)
			if (winId !== undefined) {
				this.contactIdMap.delete(id)
				if (!this.freePointerIds.includes(winId)) {
					this.freePointerIds.push(winId)
				}
			}
		}

		if (this.contactIdMap.size === 0) {
			this.primarySourceId = null
		}
	}

	destroy(): void {
		if (this.device) {
			const releases: TouchContact[] = []
			for (const sourceId of this.contactIdMap.keys()) {
				releases.push({ id: sourceId, x: 0, y: 0, state: "up" })
			}
			if (releases.length > 0) {
				this.injectTouch(releases)
			}

			try {
				destroySyntheticPointerDevice(this.device)
			} catch (e) {
				console.error("[WindowsTouch] Error destroying pointer device:", e)
			}

			this.device = null
			this.contactIdMap.clear()
			this.freePointerIds = []
			for (let i = TOUCHPAD_MAX_CONTACTS - 1; i >= 0; i--) {
				this.freePointerIds.push(i)
			}
			this.primarySourceId = null
		}
	}
}
