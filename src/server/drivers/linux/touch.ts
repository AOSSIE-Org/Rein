/**
 * Linux virtual touch device implementation.
 *
 * Manages multi-touch contact tracking using the Linux MT slot protocol,
 * handling contact allocation, movement, release, and synchronization
 * while emitting the appropriate touch and tool events to a uinput device.
 */
import {
	EV_ABS,
	EV_KEY,
	ABS_MT_SLOT,
	ABS_MT_TRACKING_ID,
	ABS_MT_POSITION_X,
	ABS_MT_POSITION_Y,
	ABS_MT_PRESSURE,
	ABS_MT_TOUCH_MAJOR,
	BTN_TOUCH,
	BTN_TOOL_FINGER,
	BTN_TOOL_DOUBLETAP,
	BTN_TOOL_TRIPLETAP,
	BTN_TOOL_QUADTAP,
	KEY_PRESS,
	KEY_RELEASE,
	MAX_CONTACTS,
	MT_TRACKING_ID_RELEASED,
} from "./constants.ts"
import type { TouchContact } from "../../types.ts"

export interface TouchUinputDevice {
	emit(type: number, code: number, value: number): void
	sync(): void
}

export class LinuxTouch {
	private device: TouchUinputDevice
	// slot :tracking id
	private slotTrackingIds: Int32Array
	// sourceId :slot index
	private contactSlotMap = new Map<number, number>()
	private freeSlots: number[] = []
	private nextTrackingId = 1
	private activeContactCount = 0
	private pendingToolButtons = false
	private pendingSync = false

	constructor(device: TouchUinputDevice) {
		this.device = device
		this.slotTrackingIds = new Int32Array(MAX_CONTACTS).fill(
			MT_TRACKING_ID_RELEASED,
		)
		for (let i = MAX_CONTACTS - 1; i >= 0; i--) {
			this.freeSlots.push(i)
		}
	}

	injectTouch(contacts: TouchContact[]): void {
		if (contacts.length === 0) return

		let slotChanged = -1
		let emitted = false

		for (const contact of contacts) {
			if (contact.state === "up") {
				const nextSlot = this.liftContact(contact.id, slotChanged)
				if (nextSlot !== null) {
					slotChanged = nextSlot
					emitted = true
				}
				continue
			}

			let slot = this.contactSlotMap.get(contact.id)

			if (slot === undefined) {
				// New contact — allocate a slot and commit mapping only after tracking ID succeeds
				const free = this.freeSlots.pop()
				if (free === undefined) {
					console.warn("[LinuxTouch] Max contacts reached")
					continue
				}
				slot = free
				const trackingId = (this.nextTrackingId % 0x7fffffff) + 1
				try {
					this.selectSlot(slot, slotChanged)
					slotChanged = slot
					this.device.emit(EV_ABS, ABS_MT_TRACKING_ID, trackingId)
				} catch (err) {
					this.freeSlots.push(slot)
					throw err
				}
				this.nextTrackingId = trackingId
				this.contactSlotMap.set(contact.id, slot)
				this.slotTrackingIds[slot] = trackingId
				this.activeContactCount++
				this.pendingToolButtons = true
				this.pendingSync = true
			} else if (slot !== slotChanged) {
				this.selectSlot(slot, slotChanged)
				slotChanged = slot
			}

			// Mark sync pending before partial position writes so a mid-contact throw can recover
			this.pendingSync = true
			this.device.emit(EV_ABS, ABS_MT_POSITION_X, Math.round(contact.x))
			this.device.emit(EV_ABS, ABS_MT_POSITION_Y, Math.round(contact.y))
			this.device.emit(EV_ABS, ABS_MT_PRESSURE, 128)
			this.device.emit(EV_ABS, ABS_MT_TOUCH_MAJOR, 4)
			emitted = true
		}

		if (!emitted && !this.pendingToolButtons && !this.pendingSync) return

		// Update BTN_TOUCH / BTN_TOOL_* based on live contact count when events were emitted or a prior emission failed
		if (emitted || this.pendingToolButtons) {
			this.emitToolButtons()
		}
		this.sync()
	}

	releaseAll(): void {
		if (this.contactSlotMap.size === 0) {
			if (this.pendingToolButtons) {
				this.emitToolButtons()
				this.sync()
			} else if (this.pendingSync) {
				this.sync()
			}
			return
		}

		for (const [, slot] of this.contactSlotMap) {
			this.device.emit(EV_ABS, ABS_MT_SLOT, slot)
			this.device.emit(EV_ABS, ABS_MT_TRACKING_ID, MT_TRACKING_ID_RELEASED)
		}

		this.activeContactCount = 0
		this.contactSlotMap.clear()
		this.slotTrackingIds.fill(MT_TRACKING_ID_RELEASED)
		this.freeSlots = Array.from(
			{ length: MAX_CONTACTS },
			(_, i) => MAX_CONTACTS - 1 - i,
		)

		this.emitToolButtons()
		this.sync()
	}

	private liftContact(sourceId: number, currentSlot: number): number | null {
		const slot = this.contactSlotMap.get(sourceId)
		if (slot === undefined) return null

		this.selectSlot(slot, currentSlot)
		this.device.emit(EV_ABS, ABS_MT_TRACKING_ID, MT_TRACKING_ID_RELEASED)
		this.slotTrackingIds[slot] = MT_TRACKING_ID_RELEASED
		this.activeContactCount = Math.max(0, this.activeContactCount - 1)
		// Mark button update and frame sync as pending before removing the mapping,
		// so a failure later in the same contact loop can still recover on retry.
		this.pendingToolButtons = true
		this.pendingSync = true
		this.contactSlotMap.delete(sourceId)
		this.freeSlots.push(slot)
		return slot
	}

	private selectSlot(slot: number, currentSlot: number): void {
		if (slot !== currentSlot) {
			this.device.emit(EV_ABS, ABS_MT_SLOT, slot)
		}
	}

	private emitToolButtons(): void {
		this.pendingToolButtons = true
		const n = this.activeContactCount
		this.device.emit(EV_KEY, BTN_TOUCH, n > 0 ? KEY_PRESS : KEY_RELEASE)
		this.device.emit(EV_KEY, BTN_TOOL_FINGER, n === 1 ? KEY_PRESS : KEY_RELEASE)
		this.device.emit(
			EV_KEY,
			BTN_TOOL_DOUBLETAP,
			n === 2 ? KEY_PRESS : KEY_RELEASE,
		)
		this.device.emit(
			EV_KEY,
			BTN_TOOL_TRIPLETAP,
			n === 3 ? KEY_PRESS : KEY_RELEASE,
		)
		this.device.emit(EV_KEY, BTN_TOOL_QUADTAP, n >= 4 ? KEY_PRESS : KEY_RELEASE)
		this.pendingToolButtons = false
	}

	private sync(): void {
		this.pendingSync = true
		this.device.sync()
		this.pendingSync = false
	}
}
