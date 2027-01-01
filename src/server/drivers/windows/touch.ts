/**
 * Windows synthetic touch implementation.
 *
 * Manages multi-touch contact tracking and injects touch events
 * through the Windows Synthetic Pointer API. Handles pointer allocation,
 * contact lifecycle management, primary contact tracking, and touch
 * frame generation for native touch input emulation.
 */
import {
	createSyntheticPointerDevice,
	injectPointerInput,
	destroySyntheticPointerDevice,
	PT_TOUCH, // PT_TOUCHPAD not supported by createSyntheticPointerDevice
	POINTER_FLAG_NEW,
	POINTER_FLAG_INRANGE,
	POINTER_FLAG_INCONTACT,
	POINTER_FLAG_PRIMARY,
	POINTER_FLAG_DOWN,
	POINTER_FLAG_UPDATE,
	POINTER_FLAG_UP,
	TOUCH_MASK_CONTACTAREA,
} from "@imxade/inject/windows"
import { POINTER_FEEDBACK_DEFAULT, MAX_CONTACTS } from "./constants.ts"
import type { TouchContact } from "../../types.ts"

export class WindowsTouch {
	private device: unknown = null
	private contactIdMap = new Map<number, number>()
	private freePointerIds: number[] = []
	private primarySourceId: number | null = null
	private primaryReleased = false
	private currentFrameId = 1

	constructor() {
		for (let i = MAX_CONTACTS - 1; i >= 0; i--) {
			this.freePointerIds.push(i)
		}
		this.initialize()
	}

	private initialize(): void {
		if (this.device) return

		try {
			this.device = createSyntheticPointerDevice(
				PT_TOUCH,
				MAX_CONTACTS,
				POINTER_FEEDBACK_DEFAULT,
			)
			console.log("[WindowsTouch] Touch device initialized")
		} catch (e) {
			console.error("[WindowsTouch] Failed to initialize touch device:", e)
		}
	}

	private getOrAllocPointerId(sourceId: number): number | null {
		const existing = this.contactIdMap.get(sourceId)
		if (existing !== undefined) return existing

		const id = this.freePointerIds.pop()
		if (id === undefined) {
			console.warn("[WindowsTouch] Max contacts reached")
			return null
		}
		this.contactIdMap.set(sourceId, id)
		return id
	}

	injectTouch(contacts: TouchContact[]): void {
		if (!this.device || contacts.length === 0) return

		const coalesced = new Map<number, TouchContact>()
		for (const contact of contacts) {
			if (contact.state === "up") {
				const existing = coalesced.get(contact.id)
				if (
					existing &&
					(existing.state === "down" ||
						(existing.state === "move" && !this.contactIdMap.has(contact.id)))
				) {
					// Emit pending DOWN (or unmapped MOVE promoted to DOWN) before its UP in separate frames
					this.injectFrame(coalesced.values())
					coalesced.clear()
				}
				if (!this.contactIdMap.has(contact.id)) {
					continue
				}
				coalesced.set(contact.id, contact)
				continue
			}

			const existing = coalesced.get(contact.id)
			if (existing?.state === "up") {
				// Flush the release before starting the restarted contact in a new frame
				this.injectFrame(coalesced.values())
				coalesced.clear()
				coalesced.set(contact.id, contact)
				continue
			}
			coalesced.set(
				contact.id,
				existing?.state === "down" ? { ...contact, state: "down" } : contact,
			)
		}

		if (coalesced.size > 0) {
			this.injectFrame(coalesced.values())
		}
	}

	private injectFrame(contacts: Iterable<TouchContact>): void {
		if (!this.device) return

		const releasedIds: number[] = []
		const admitted: Array<{ contact: TouchContact; winId: number }> = []
		for (const contact of contacts) {
			if (contact.state === "up") {
				const winId = this.contactIdMap.get(contact.id)
				if (winId === undefined) continue
				releasedIds.push(contact.id)
				admitted.push({ contact, winId })
				continue
			}

			const wasMapped = this.contactIdMap.has(contact.id)
			const winId = this.getOrAllocPointerId(contact.id)
			if (winId === null) continue
			admitted.push({
				contact: wasMapped ? contact : { ...contact, state: "down" },
				winId,
			})
		}

		if (this.primarySourceId === null && !this.primaryReleased) {
			const firstDown = admitted.find((entry) => entry.contact.state === "down")
			const firstActive =
				firstDown ?? admitted.find((entry) => entry.contact.state !== "up")
			if (firstActive) {
				this.primarySourceId = firstActive.contact.id
			}
		}

		const frame: Array<{ type: number; touchInfo: Record<string, unknown> }> =
			[]

		for (const { contact, winId } of admitted) {
			let flags = POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT

			switch (contact.state) {
				case "down":
					flags |= POINTER_FLAG_DOWN | POINTER_FLAG_NEW
					break
				case "move":
					flags |= POINTER_FLAG_UPDATE
					break
				case "up":
					// Clearing POINTER_FLAG_INRANGE too fully ends the touch contact before we reuse that pointer ID.
					flags =
						(flags | POINTER_FLAG_UP) &
						~(POINTER_FLAG_INCONTACT | POINTER_FLAG_INRANGE)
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
				type: PT_TOUCH,
				touchInfo: {
					pointerInfo: {
						pointerType: PT_TOUCH,
						pointerId: winId,
						frameId: this.currentFrameId,
						pointerFlags: flags,
						sourceDevice: null,
						hwndTarget: null,
						ptPixelLocation: { x, y },
						ptHimetricLocation: { x: 0, y: 0 },
						ptPixelLocationRaw: { x: 0, y: 0 },
						ptHimetricLocationRaw: { x: 0, y: 0 },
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

		if (frame.length === 0) return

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
			if (id === this.primarySourceId) {
				this.primarySourceId = null
				this.primaryReleased = true
			}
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
			this.primaryReleased = false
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
			for (let i = MAX_CONTACTS - 1; i >= 0; i--) {
				this.freePointerIds.push(i)
			}
			this.primarySourceId = null
			this.primaryReleased = false
		}
	}
}
