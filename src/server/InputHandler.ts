import { Button, Key, Point, keyboard, mouse } from "@nut-tree-fork/nut-js"
import { KEY_MAP } from "./KeyMap"
import { moveRelative } from "./ydotool"
import os from "node:os"
import { SCROLL_PIXELS_PER_STEP } from "./constants"

export interface InputMessage {
	type:
		| "move"
		| "paste"
		| "copy"
		| "click"
		| "scroll"
		| "key"
		| "text"
		| "zoom"
		| "combo"
	dx?: number
	dy?: number
	button?: "left" | "right" | "middle"
	press?: boolean
	key?: string
	keys?: string[]
	text?: string
	delta?: number
}

export class InputHandler {
	private lastMoveTime = 0
	private lastScrollTime = 0
	private pendingMove: InputMessage | null = null
	private pendingScroll: InputMessage | null = null
	private moveTimer: ReturnType<typeof setTimeout> | null = null
	private scrollTimer: ReturnType<typeof setTimeout> | null = null
	private throttleMs: number
	private modifier: Key
	private scrollRemainderX = 0
	private scrollRemainderY = 0

	constructor(throttleMs = 8) {
		mouse.config.mouseSpeed = 1000
		this.modifier = os.platform() === "darwin" ? Key.LeftSuper : Key.LeftControl
		this.throttleMs = throttleMs
	}

	setThrottleMs(ms: number) {
		this.throttleMs = ms
	}

	private isFiniteNumber(value: unknown): value is number {
		return typeof value === "number" && Number.isFinite(value)
	}

	private clamp(value: number, min: number, max: number): number {
		return Math.max(min, Math.min(max, value))
	}

	async handleMessage(msg: InputMessage) {
		if (msg.text && typeof msg.text === "string" && msg.text.length > 500) {
			msg.text = msg.text.substring(0, 500)
		}

		const MAX_COORD = 2000
		if (this.isFiniteNumber(msg.dx)) {
			msg.dx = this.clamp(msg.dx, -MAX_COORD, MAX_COORD)
		} else {
			msg.dx = 0
		}
		if (this.isFiniteNumber(msg.dy)) {
			msg.dy = this.clamp(msg.dy, -MAX_COORD, MAX_COORD)
		} else {
			msg.dy = 0
		}
		if (this.isFiniteNumber(msg.delta)) {
			msg.delta = this.clamp(msg.delta, -MAX_COORD, MAX_COORD)
		} else {
			msg.delta = 0
		}

		// Throttling: Limit high-frequency events (configurable via inputThrottleMs)
		if (msg.type === "move") {
			const now = Date.now()
			if (now - this.lastMoveTime < this.throttleMs) {
				this.pendingMove = msg
				if (!this.moveTimer) {
					this.moveTimer = setTimeout(() => {
						this.moveTimer = null
						if (this.pendingMove) {
							const pending = this.pendingMove
							this.pendingMove = null
							this.handleMessage(pending).catch((err) => {
								console.error("Error processing pending move event:", err)
							})
						}
					}, this.throttleMs)
				}
				return
			}
			this.lastMoveTime = now
		} else if (msg.type === "scroll") {
			const now = Date.now()
			if (now - this.lastScrollTime < this.throttleMs) {
				this.pendingScroll = msg
				if (!this.scrollTimer) {
					this.scrollTimer = setTimeout(() => {
						this.scrollTimer = null
						if (this.pendingScroll) {
							const pending = this.pendingScroll
							this.pendingScroll = null
							this.handleMessage(pending).catch((err) => {
								console.error("Error processing pending move event:", err)
							})
						}
					}, this.throttleMs)
				}
				return
			}
			this.lastScrollTime = now
		}

		switch (msg.type) {
			case "move":
				if (
					typeof msg.dx === "number" &&
					typeof msg.dy === "number" &&
					Number.isFinite(msg.dx) &&
					Number.isFinite(msg.dy)
				) {
					try {
						// Attempt ydotool relative movement first
						const success = await moveRelative(msg.dx, msg.dy)

						// Fallback to absolute positioning if ydotool is unavailable or fails
						if (!success) {
							const currentPos = await mouse.getPosition()

							await mouse.setPosition(
								new Point(
									Math.round(currentPos.x + msg.dx),
									Math.round(currentPos.y + msg.dy),
								),
							)
						}
					} catch (err) {
						console.error("Move event failed:", err)
					}
				}
				break

			case "click": {
				const VALID_BUTTONS = ["left", "right", "middle"]
				if (msg.button && VALID_BUTTONS.includes(msg.button)) {
					const btn =
						msg.button === "left"
							? Button.LEFT
							: msg.button === "right"
								? Button.RIGHT
								: Button.MIDDLE

					try {
						if (msg.press) {
							await mouse.pressButton(btn)
						} else {
							await mouse.releaseButton(btn)
						}
					} catch (err) {
						console.error("Click event failed:", err)
						// ensure release just in case
						await mouse.releaseButton(btn).catch(() => {})
					}
				}
				break
			}

			case "copy": {
				try {
					await keyboard.pressKey(this.modifier, Key.C)
				} catch (err) {
					console.warn("Error while copying:", err)
				} finally {
					await Promise.allSettled([
						keyboard.releaseKey(Key.C),
						keyboard.releaseKey(this.modifier),
					])
				}
				break
			}
			case "paste": {
				try {
					await keyboard.pressKey(this.modifier, Key.V)
				} catch (err) {
					console.warn("Error while pasting:", err)
				} finally {
					await Promise.allSettled([
						keyboard.releaseKey(Key.V),
						keyboard.releaseKey(this.modifier),
					])
				}
				break
			}

			case "scroll": {
				const MAX_SCROLL = 100
				const promises: Promise<unknown>[] = []

				// Convert pixels to wheel steps and accumulate fractional remainders
				// to avoid losing precision over time
				const pixelsToSteps = (pixels: number, remainder: number): [number, number] => {
					const totalPixels = pixels + remainder
					const steps = totalPixels / SCROLL_PIXELS_PER_STEP
					const wholeSteps = Math.trunc(steps)
					const newRemainder = totalPixels - wholeSteps * SCROLL_PIXELS_PER_STEP
					
					// Handle floating-point error: if remainder is very close to a full step,
					// snap it to avoid accumulation errors (e.g., ten times 0.1 should give 1)
					const EPSILON = 0.01
					if (Math.abs(newRemainder - SCROLL_PIXELS_PER_STEP) < EPSILON) {
						return [wholeSteps + Math.sign(newRemainder), 0]
					}
					if (Math.abs(newRemainder + SCROLL_PIXELS_PER_STEP) < EPSILON) {
						return [wholeSteps - Math.sign(newRemainder), 0]
					}
					
					return [wholeSteps, newRemainder]
				}

				// Vertical scroll
				if (this.isFiniteNumber(msg.dy) && msg.dy !== 0) {
					const [steps, newRemainder] = pixelsToSteps(msg.dy, this.scrollRemainderY)
					this.scrollRemainderY = newRemainder
					
					const amount = this.clamp(steps, -MAX_SCROLL, MAX_SCROLL)
					if (amount > 0) {
						promises.push(mouse.scrollDown(amount))
					} else if (amount < 0) {
						promises.push(mouse.scrollUp(-amount))
					}
				}

				// Horizontal scroll
				if (this.isFiniteNumber(msg.dx) && msg.dx !== 0) {
					const [steps, newRemainder] = pixelsToSteps(msg.dx, this.scrollRemainderX)
					this.scrollRemainderX = newRemainder
					
					const amount = this.clamp(steps, -MAX_SCROLL, MAX_SCROLL)
					if (amount > 0) {
						promises.push(mouse.scrollRight(amount))
					} else if (amount < 0) {
						promises.push(mouse.scrollLeft(-amount))
					}
				}

				if (promises.length) {
					const results = await Promise.allSettled(promises)
					for (const result of results) {
						if (result.status === "rejected") {
							console.error("Scroll event failed:", result.reason)
						}
					}
				}
				break
			}

			case "zoom":
				if (this.isFiniteNumber(msg.delta) && msg.delta !== 0) {
					const sensitivityFactor = 0.5
					const MAX_ZOOM_STEP = 5

					const scaledDelta =
						Math.sign(msg.delta) *
						Math.min(Math.abs(msg.delta) * sensitivityFactor, MAX_ZOOM_STEP)

					const amount = Math.round(-scaledDelta)

					if (amount !== 0) {
						await keyboard.pressKey(Key.LeftControl)
						try {
							if (amount > 0) {
								await mouse.scrollDown(amount)
							} else {
								await mouse.scrollUp(-amount)
							}
						} finally {
							await keyboard.releaseKey(Key.LeftControl)
						}
					}
				}
				break

			case "key":
				if (msg.key && typeof msg.key === "string" && msg.key.length <= 50) {
					console.log(`Processing key: ${msg.key}`)
					const nutKey = KEY_MAP[msg.key.toLowerCase()]

					try {
						if (nutKey !== undefined) {
							await keyboard.pressKey(nutKey)
							await keyboard.releaseKey(nutKey)
						} else if (msg.key === " " || msg.key?.toLowerCase() === "space") {
							const spaceKey = KEY_MAP.space
							await keyboard.pressKey(spaceKey)
							await keyboard.releaseKey(spaceKey)
						} else if (msg.key.length === 1) {
							await keyboard.type(msg.key)
						} else {
							console.log(`Unmapped key: ${msg.key}`)
						}
					} catch (err) {
						console.warn("Key press failed:", err)
						// ensure release just in case
						if (nutKey !== undefined)
							await keyboard.releaseKey(nutKey).catch(() => {})
						if (msg.key === " " || msg.key?.toLowerCase() === "space")
							await keyboard.releaseKey(KEY_MAP.space).catch(() => {})
					}
				}
				break

			case "combo":
				if (
					msg.keys &&
					Array.isArray(msg.keys) &&
					msg.keys.length > 0 &&
					msg.keys.length <= 10
				) {
					const nutKeys: (Key | string)[] = []

					for (const k of msg.keys) {
						const lowerKey = k.toLowerCase()
						const nutKey = KEY_MAP[lowerKey]

						if (nutKey !== undefined) {
							nutKeys.push(nutKey)
						} else if (lowerKey.length === 1) {
							nutKeys.push(lowerKey)
						} else {
							console.warn(`Unknown key in combo: ${k}`)
						}
					}

					if (nutKeys.length === 0) {
						console.error("No valid keys in combo")
						return
					}

					console.log("Pressing keys:", nutKeys)
					const pressedKeys: Key[] = []

					try {
						for (const k of nutKeys) {
							if (typeof k === "string") {
								await keyboard.type(k)
							} else {
								await keyboard.pressKey(k)
								pressedKeys.push(k)
							}
						}

						await new Promise((resolve) => setTimeout(resolve, 10))
					} catch (err) {
						console.error("Combo execution failed:", err)
					} finally {
						const releasePromises = pressedKeys
							.reverse()
							.map((k) => keyboard.releaseKey(k))
						await Promise.allSettled(releasePromises)
					}

					console.log(`Combo complete: ${msg.keys.join("+")}`)
				}
				break

			case "text":
				if (msg.text && typeof msg.text === "string") {
					try {
						await keyboard.type(msg.text)
					} catch (err) {
						console.error("Failed to type text:", err)
					}
				}
				break
		}
	}
}
