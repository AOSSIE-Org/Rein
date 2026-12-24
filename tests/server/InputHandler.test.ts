import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InputHandler } from "@/server/InputHandler.ts"
import { DEFAULT_CONFIG, MAX_COORD } from "@/server/constants.ts"
import type { InputConfig, PlatformInjector } from "@/server/types.ts"

// Force the stub injector so these tests never touch real input devices.
vi.mock("node:os", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:os")>()
	return { ...real, default: { ...real, platform: () => "other" } }
})

vi.mock("@imxade/inject/windows", async (importOriginal) => ({
	...(await importOriginal<typeof import("@imxade/inject/windows")>()),
	sendInput: vi.fn(),
}))

function setup(
	options: {
		invertScroll?: boolean
		sensitivity?: number
		acceleration?: boolean
		throttleMs?: number
		failKeyRelease?: string
		failClickDown?: boolean
		failWheel?: boolean
	} = {},
) {
	const config: InputConfig = {
		...DEFAULT_CONFIG,
		invertScroll: options.invertScroll ?? false,
		sensitivity: options.sensitivity ?? 1,
		acceleration: options.acceleration ?? false,
	}
	const handler = new InputHandler(config, options.throttleMs ?? 0)
	const moves: [number, number][] = []
	const calls: string[] = []
	const wheelCalls: string[] = []
	const osWheel: number[] = []
	const touchPayloads: Array<
		Array<{ id: number; x: number; y: number; state: string }>
	> = []
	let clickDownFailed = false

	const injector: PlatformInjector = {
		updateConfig: (c: Partial<InputConfig>) => {
			Object.assign(config, c)
		},
		injectMouseMove: (dx, dy) => {
			calls.push(`move:${dx},${dy}`)
			moves.push([dx, dy])
			return "ok"
		},
		injectMouseAbsolute: () => calls.push("absolute"),
		injectMouseButton: (button, isDown) => {
			calls.push(`mouse:${button}:${isDown}`)
			if (options.failClickDown && isDown && !clickDownFailed) {
				clickDownFailed = true
				throw new Error("mouse press failed")
			}
		},
		injectMouseWheel: (dx: number, dy: number) => {
			calls.push("wheel")
			wheelCalls.push(`wheel:${dx},${dy}`)
			osWheel.push(config.invertScroll ? -dy : dy)
			if (options.failWheel) {
				throw new Error("wheel failed")
			}
		},
		injectKey: (key: string, pos = "") => {
			calls.push(`key:${key}:${pos}`)
			wheelCalls.push(`${key}:${pos}`)
			if (key === options.failKeyRelease && pos === "RELEASE") {
				throw new Error("key release failed")
			}
		},
		injectCombo: () => {},
		injectText: () => {},
		injectTouch: (contacts) => {
			touchPayloads.push(contacts)
		},
		injectGamepadButton: (button, isDown) =>
			calls.push(`gamepad:${button}:${isDown}`),
		injectGamepadAxis: () => {},
		destroy: () => calls.push("destroy"),
	}
	Object.defineProperty(handler, "injector", { value: injector })

	const zoom = (delta: number) => handler.handleMessage({ type: "zoom", delta })
	const total = () => osWheel.reduce((a, b) => a + b, 0)
	const move = (dx: number, dy = 0) =>
		handler.handleMessage({ type: "move", dx, dy })
	return {
		handler,
		injector,
		calls,
		wheelCalls,
		osWheel,
		touchPayloads,
		zoom,
		total,
		move,
		moves,
	}
}

describe("InputHandler relative movement", () => {
	// Independent reference: decode binary64 directly and round the full
	// signed coordinate, without using the handler's carry or parity.
	const unit = 1n << 1074n
	function exactUnits(value: number): bigint {
		const view = new DataView(new ArrayBuffer(8))
		view.setFloat64(0, Math.abs(value))
		const bits = view.getBigUint64(0)
		const exponent = bits >> 52n
		const mantissa = bits & ((1n << 52n) - 1n)
		const magnitude =
			exponent === 0n ? mantissa : ((1n << 52n) | mantissa) << (exponent - 1n)
		return value < 0 ? -magnitude : magnitude
	}

	function nearestEven(target: bigint): number {
		const lower = target >> 1074n
		const upper = lower + 1n
		const down = target - lower * unit
		const up = upper * unit - target
		return Number(
			down < up || (down === up && lower % 2n === 0n) ? lower : upper,
		)
	}

	function position(moves: [number, number][]): [number, number] {
		return moves.reduce<[number, number]>(
			([x, y], [dx, dy]) => [x + dx, y + dy],
			[0, 0],
		)
	}

	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1000)
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "log").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it.each([1, -1])(
		"returns to the same half-unit target with direction %i",
		async (sign) => {
			const spaced = setup({ sensitivity: 0.25, throttleMs: 8 })
			const batched = setup({ sensitivity: 0.25, throttleMs: 8 })
			for (const dx of [2, 4, -4]) {
				await spaced.move(sign * dx)
				vi.advanceTimersByTime(10)
			}
			for (const dx of [2, 4, -4]) await batched.move(sign * dx)
			vi.advanceTimersByTime(8)
			expect(position(spaced.moves)).toEqual([0, 0])
			expect(position(batched.moves)).toEqual(position(spaced.moves))
			expect(spaced.moves).toEqual([
				[2 * sign, 0],
				[-2 * sign, 0],
			])
			expect(batched.moves).toEqual([])
		},
	)

	it("chooses the even cumulative position independently on each axis", async () => {
		const { move, moves } = setup({ sensitivity: 0.5 })
		await move(0, -2)
		for (const [x, y] of [
			[0, -2],
			[1, -2],
			[2, -2],
			[2, -3],
			[2, -4],
			[3, -4],
		]) {
			await move(1, -1)
			expect(position(moves)).toEqual([x, y])
		}
		await move(-6, 8)
		expect(position(moves)).toEqual([0, 0])
	})

	it("matches the cumulative target for every grouping of mixed two-axis moves", async () => {
		// dx, dy, and the expected rounded coordinates at each prefix.
		const sequence = [
			[4, -2, 1, 0],
			[2, 4, 2, 0],
			[-4, -8, 0, -2],
			[8, 4, 2, 0],
			[-4, 8, 2, 2],
			[-6, -6, 0, 0],
		]
		// Each bit places a flush between two successive events.
		for (let mask = 0; mask < 2 ** (sequence.length - 1); mask++) {
			const { move, moves } = setup({ sensitivity: 0.25, throttleMs: 8 })
			// Open the throttle window without shifting the sequence's origin.
			await move(1, -1)
			await move(-1, 1)
			for (const [i, [dx, dy, x, y]] of sequence.entries()) {
				await move(dx, dy)
				if (mask & (1 << i)) {
					vi.advanceTimersByTime(8)
					expect(position(moves)).toEqual([x, y])
				}
			}
			vi.advanceTimersByTime(8)
			expect(position(moves)).toEqual([0, 0])
			expect(vi.getTimerCount()).toBe(0)
		}
	})

	it("preserves the exact represented decimal sum across a throttle boundary", async () => {
		const spaced = setup({ sensitivity: 0.1 })
		const batched = setup({ sensitivity: 0.1, throttleMs: 8 })
		// The three binary64 operands sum to exactly 0.5 + 2^-55.
		let target = 0n
		for (const dx of [-1, 2, 4]) {
			target += exactUnits(dx * 0.1)
			await spaced.move(dx, -dx)
			await batched.move(dx, -dx)
		}
		vi.advanceTimersByTime(8)
		expect(target).toBe(unit / 2n + (unit >> 55n))
		expect(position(spaced.moves)).toEqual([1, -1])
		expect(position(batched.moves)).toEqual(position(spaced.moves))
	})

	describe.each([0, 8])("exact target with %i ms throttle", (throttleMs) => {
		const tiny = 2 ** -55
		it.each([
			{ sensitivity: 1, inputs: [tiny, 0.5] },
			{ sensitivity: 1, inputs: [-tiny, 1.5] },
			{ sensitivity: 1, inputs: [1, -tiny, 0.5] },
			{ sensitivity: 0.1, inputs: [1, 4] },
			{ sensitivity: 1, inputs: [Number.MIN_VALUE, 0.5] },
			{
				sensitivity: 1,
				inputs: [0.25, 2 ** -60, 2 ** -120, -(2 ** -60), 0.25],
			},
		])(
			"distinguishes near ties for $inputs at $sensitivity",
			async ({ sensitivity, inputs }) => {
				for (const sign of [1, -1]) {
					const { move, moves } = setup({ sensitivity, throttleMs })
					let target = 0n
					for (const dx of inputs) {
						target += exactUnits(sign * dx * sensitivity)
						await move(sign * dx)
					}
					vi.advanceTimersByTime(8)
					expect(nearestEven(target)).toBe(sign)
					expect(position(moves)).toEqual([sign, 0])
					await move(0, 1 / sensitivity)
					vi.advanceTimersByTime(8)
					expect(position(moves)).toEqual([sign, 1])
					for (const dx of [...inputs].reverse()) await move(-sign * dx)
					await move(0, -1 / sensitivity)
					vi.advanceTimersByTime(8)
					expect(position(moves)).toEqual([0, 0])
				}
			},
		)

		it("accepts a value just inside the positive native limit", async () => {
			const { handler, move, moves } = setup({ throttleMs })
			const limit = 2 ** 31
			await move(-(2 ** -24))
			handler.updateConfig({ sensitivity: limit })
			await move(1 - 0.5 / limit, 1 / limit)
			vi.advanceTimersByTime(8)
			expect(position(moves)).toEqual([limit - 1, 1])
		})

		it("rejects both axes just beyond the negative native limit and retains prior input", async () => {
			const { handler, move, moves } = setup({ throttleMs })
			const limit = 2 ** 31
			await move(-(2 ** -24))
			await move(0, 3)
			handler.updateConfig({ sensitivity: limit })
			await move(-1 - 0.5 / limit, 1 / limit)
			vi.advanceTimersByTime(8)
			expect(position(moves)).toEqual([0, 3])
			handler.updateConfig({ sensitivity: 1 })
			await move(-0.5)
			vi.advanceTimersByTime(8)
			expect(position(moves)).toEqual([-1, 3])
		})
	})

	it("matches exact cumulative coordinates across mixed exponents and flush schedules", async () => {
		const spaced = setup()
		const grouped = setup({ throttleMs: 8 })
		let x = 0n
		let y = 0n
		let emittedX = 0
		let emittedY = 0
		const sequence: [number, number][] = []
		for (let i = 0; i < 1074; i++) {
			const small = 2 ** (i - 1074)
			const large = (((i * 37) % 103) - 51) * 0.1
			sequence.push(i % 2 ? [large, small] : [-small, large])
		}
		const reverse = [...sequence]
			.reverse()
			.map(([dx, dy]): [number, number] => [-dx, -dy])
		for (const [i, [dx, dy]] of [...sequence, ...reverse].entries()) {
			x += exactUnits(dx)
			y += exactUnits(dy)
			const previous = spaced.moves.length
			await spaced.move(dx, dy)
			await grouped.move(dx, dy)
			if (spaced.moves.length > previous) {
				emittedX += spaced.moves[previous][0]
				emittedY += spaced.moves[previous][1]
			}
			const expected = [nearestEven(x), nearestEven(y)]
			expect([emittedX, emittedY]).toEqual(expected)
			if (i % 17 === 0 || i % 29 === 0) {
				vi.advanceTimersByTime(8)
				expect(position(grouped.moves)).toEqual(expected)
			}
		}
		vi.advanceTimersByTime(8)
		expect(position(spaced.moves)).toEqual([0, 0])
		expect(position(grouped.moves)).toEqual([0, 0])
	})

	it.each([0, 8])(
		"returns to a half-unit target after opposing decimal moves with a %i ms throttle",
		async (throttleMs) => {
			const { move, moves } = setup({ sensitivity: 0.1, throttleMs })
			await move(5, -5)
			for (const dx of [7, 3, 13, 1007]) {
				await move(dx, -dx)
				await move(-dx, dx)
				vi.advanceTimersByTime(8)
				expect(position(moves)).toEqual([0, 0])
			}
		},
	)

	it.each([
		[0.1, 10, 1],
		[0.3, 10, 3],
		[0.5, 4, 2],
		[0.75, 4, 3],
	])(
		"preserves unit moves in both directions at %sx",
		async (sensitivity, count, distance) => {
			const { move, moves } = setup({ sensitivity })
			for (let i = 0; i < count; i++) await move(1)
			expect(moves).toEqual(Array(distance).fill([1, 0]))
			for (let i = 0; i < count; i++) await move(-1)
			expect(moves.slice(distance)).toEqual(Array(distance).fill([-1, 0]))
		},
	)

	it.each([
		[0, 1],
		[0, -1],
		[1, 1],
		[-1, 1],
		[1, -1],
		[-1, -1],
	])("preserves vertical and diagonal motion (%i, %i)", async (dx, dy) => {
		const { move, moves } = setup({ sensitivity: 0.5 })
		for (let i = 0; i < 4; i++) await move(dx, dy)
		expect(moves).toEqual([
			[dx, dy],
			[dx, dy],
		])
	})

	it("carries each axis across idle time and cancels fractions before and after emission", async () => {
		const { move, moves } = setup()
		await move(0.5, -0.25)
		await move(-0.5, -0.25)
		expect(moves).toEqual([])
		vi.advanceTimersByTime(5000)
		await move(0.25, -0.25)
		expect(moves).toEqual([[0, -1]])
		await move(0.5, 0.75)
		expect(moves).toEqual([
			[0, -1],
			[1, 1],
		])
		await move(-0.75)
		expect(moves.at(-1)).toEqual([-1, 0])
	})

	it("keeps the error around whole numbers and ignores non-finite input", async () => {
		const { move, moves } = setup()
		await move(Number.NaN, Number.POSITIVE_INFINITY)
		await move(1 - Number.EPSILON / 2, -1 - Number.EPSILON)
		await move(1 + Number.EPSILON, -1 + Number.EPSILON / 2)
		expect(moves).toEqual([
			[1, -1],
			[1, -1],
		])
	})

	it("mirrors every injection and bounds cumulative error over mixed fractions", async () => {
		const forward = setup({ sensitivity: 0.1 })
		const reverse = setup({ sensitivity: 0.1 })
		let tenths = 0
		let emitted = 0
		for (let i = 0; i < 1000; i++) {
			const dx = [3, 4, -2, -8, 5][i % 5]
			const previous = forward.moves.length
			await forward.move(dx)
			await reverse.move(-dx)
			tenths += dx
			if (forward.moves.length > previous) emitted += forward.moves[previous][0]
			expect(Math.abs(tenths / 10 - emitted)).toBeLessThanOrEqual(0.5)
		}
		expect(emitted).toBe(40)
		expect(forward.moves.some(([x]) => x < 0)).toBe(true)
		expect(
			forward.moves.every(
				([x, y]) => Number.isInteger(x) && x !== 0 && y === 0,
			),
		).toBe(true)
		expect(reverse.moves).toEqual(forward.moves.map(([x]) => [-x, 0]))
	})

	it("flushes the net movement once at the window boundary and carries into the next window", async () => {
		const { move, moves } = setup({ sensitivity: 0.5, throttleMs: 8 })
		await move(1)
		vi.advanceTimersByTime(2)
		await move(4, -3)
		await move(-2, 1)
		await move(0)
		vi.advanceTimersByTime(5)
		expect(moves).toEqual([])
		vi.advanceTimersByTime(1)
		// X reaches 1.5, which rounds to 2 and leaves -0.5 for the next window.
		expect(moves).toEqual([[2, -1]])
		await move(1)
		expect(vi.getTimerCount()).toBe(1)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([[2, -1]])
		expect(position(moves)).toEqual([2, -1])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("includes arrivals while a due flush is waiting to run", async () => {
		const { move, moves } = setup({ throttleMs: 8 })
		await move(1)
		vi.advanceTimersByTime(7)
		await move(2)
		vi.setSystemTime(1009)
		await move(3)
		expect(moves).toEqual([[1, 0]])
		vi.advanceTimersByTime(1)
		expect(moves).toEqual([
			[1, 0],
			[5, 0],
		])
		expect(vi.getTimerCount()).toBe(0)
	})

	it.each([0.1, 0.3, 0.5, 0.75])(
		"conserves both axes across repeated windows at %sx",
		async (sensitivity) => {
			const { move, moves } = setup({ sensitivity, throttleMs: 8 })
			for (let i = 0; i < 40; i++) {
				await move(1, -1)
				vi.advanceTimersByTime(4)
			}
			vi.runAllTimers()
			expect(
				moves.every(([x, y]) => Number.isInteger(x) && x > 0 && y === -x),
			).toBe(true)
			expect(moves.reduce((sum, [x]) => sum + x, 0)).toBe(40 * sensitivity)
		},
	)

	it("shares residuals between immediate and delayed moves without rescaling pending input", async () => {
		const { handler, move, moves } = setup({ sensitivity: 0.25, throttleMs: 8 })
		await move(1)
		await move(1)
		expect(moves).toEqual([])
		expect(vi.getTimerCount()).toBe(1)

		handler.updateConfig({ sensitivity: 0.5 })
		// The queued 0.25 and the original 0.25 leave exactly half a unit.
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([])
		expect(vi.getTimerCount()).toBe(0)

		vi.advanceTimersByTime(12)
		await move(0.25)
		expect(moves).toEqual([[1, 0]])
		expect(vi.getTimerCount()).toBe(0)

		// The delayed -0.5 needs the immediate move's -0.375 residual to emit.
		await move(-1)
		expect(moves).toEqual([[1, 0]])
		expect(vi.getTimerCount()).toBe(1)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([
			[1, 0],
			[-1, 0],
		])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("keeps the carry and dispatches immediately after a cancelled batch", async () => {
		const { move, moves } = setup({ throttleMs: 8 })
		await move(0.5, -0.5)
		vi.advanceTimersByTime(2)
		await move(2, -3)
		await move(-2, 3)
		expect(vi.getTimerCount()).toBe(1)
		vi.advanceTimersByTime(6)
		expect(moves).toEqual([])
		expect(vi.getTimerCount()).toBe(0)

		await move(0.25, -0.25)
		expect(moves).toEqual([[1, -1]])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("rejects non-finite scaling and sums that would overflow without poisoning the carry", async () => {
		const { handler, move, moves } = setup({ throttleMs: 8 })
		await move(0.25, -0.25)
		await move(0.25, -0.25)
		// Bypass normal API config limits to exercise the handler's own guards.
		handler.updateConfig({ sensitivity: Number.MAX_VALUE })
		await move(2, -2)
		await move(1, -1)
		await move(1, -1)
		handler.updateConfig({ sensitivity: Number.NaN })
		await move(1)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([])

		handler.updateConfig({ sensitivity: 1 })
		await move(0.125, -0.125)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([[1, -1]])
	})

	it("accepts both signed 32-bit endpoints and rejects out-of-range vectors atomically", async () => {
		const { handler, move, moves } = setup()
		const limit = 2 ** 31
		await move(1)
		handler.updateConfig({ sensitivity: limit })
		// Odd X and even Y make both outer ties round inward.
		await move(1 - 0.5 / limit, -1 - 0.5 / limit)
		expect(position(moves)).toEqual([limit, -limit])
		await move(1, 1 / limit)
		await move(1 / limit, -1 - 1 / limit)
		handler.updateConfig({ sensitivity: 1 })
		await move(0.25, -0.25)
		expect(moves).toEqual([
			[1, 0],
			[limit - 1, -limit],
			[1, -1],
		])
	})

	it.each([0, 8])(
		"rejects outward half ties on either native limit with a %i ms throttle",
		async (throttleMs) => {
			const { handler, move, moves } = setup({ throttleMs })
			const limit = 2 ** 31
			await move(0, 1)
			handler.updateConfig({ sensitivity: limit })
			// Even X rounds MAX + 0.5 up. Odd Y rounds MIN - 0.5 down.
			await move(1 - 0.5 / limit, 1 / limit)
			await move(1 / limit, -1 - 0.5 / limit)
			expect(vi.getTimerCount()).toBe(0)
			expect(position(moves)).toEqual([0, 1])
			handler.updateConfig({ sensitivity: 1 })
			await move(0.5, 0.5)
			vi.advanceTimersByTime(8)
			expect(position(moves)).toEqual([0, 2])
		},
	)

	it("keeps the last valid pending vector if another event would exceed the native range", async () => {
		const { handler, move, moves } = setup({ throttleMs: 8 })
		const max = 2 ** 31 - 1
		await move(0.25)
		handler.updateConfig({ sensitivity: max })
		await move(1)
		handler.updateConfig({ sensitivity: 1 })
		await move(0.5, 2)
		await move(0, 3)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([[max, 3]])
		await move(0.5)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([
			[max, 3],
			[1, 0],
		])
	})

	it("applies acceleration per event below, at and above the threshold", async () => {
		const spaced = setup({ acceleration: true })
		const batched = setup({ acceleration: true, throttleMs: 8 })
		for (const dx of [0.5, 0.5, 1, 1, 1, 1, 2, 2]) {
			await spaced.move(dx)
			await batched.move(dx)
		}
		vi.advanceTimersByTime(8)
		// 2 * 0.5 + 4 * 0.8 + 2 * (0.8 * 2 ** 1.2) ≈ 7.876.
		expect(spaced.moves.reduce((sum, [x]) => sum + x, 0)).toBe(8)
		expect(batched.moves).toEqual([[8, 0]])
	})

	it.each([0, 8])(
		"retains the previous carry and parity after a rejected move (%i ms)",
		async (throttleMs) => {
			const { injector, move, moves } = setup({ throttleMs })
			const error = vi.spyOn(console, "error").mockImplementation(() => {})
			await move(1.25, -1.25)
			vi.spyOn(injector, "injectMouseMove").mockImplementationOnce(() => {
				throw new Error("write failed")
			})
			await move(0.75, -0.75)
			vi.advanceTimersByTime(8)
			expect(error).toHaveBeenCalledOnce()
			await move(0.25, -0.25)
			vi.advanceTimersByTime(8)
			expect(position(moves)).toEqual([2, -2])
		},
	)

	it("detects a rejected Windows mouse input", async () => {
		const native = await import("@imxade/inject/windows")
		const send = vi.mocked(native.sendInput).mockReturnValue(0)
		vi.stubGlobal("process", { ...process, platform: "win32" })
		try {
			const { WindowsInputInjector } = await import(
				"@/server/drivers/windows/index.ts"
			)
			const driver = WindowsInputInjector.prototype
			expect(() => driver.injectMouseMove(1, -1)).toThrow("SendInput")
			expect(() =>
				driver.injectMouseAbsolute.call({ config: DEFAULT_CONFIG }, 1, 1),
			).toThrow("SendInput")
			expect(send).toHaveBeenCalledTimes(2)
		} finally {
			vi.unstubAllGlobals()
		}
	})

	// Exercise the real uinput write order without constructing native devices.
	async function linuxMouse({
		initialized = true,
		hasAbsoluteDevice = true,
	} = {}) {
		const { LinuxInputInjector } = await import(
			"@/server/drivers/linux/index.ts"
		)
		const mouseDev = { emit: vi.fn(), sync: vi.fn() }
		const absMouseDev = { emit: vi.fn(), sync: vi.fn() }
		const device = {
			initialized,
			mouseDev,
			absMouseDev: hasAbsoluteDevice ? absMouseDev : null,
			config: DEFAULT_CONFIG,
		}
		const driver = LinuxInputInjector.prototype
		Object.setPrototypeOf(device, driver)
		return {
			mouseDev,
			absMouseDev,
			move: driver.injectMouseMove.bind(device),
			warp: driver.injectMouseAbsolute.bind(device),
		}
	}

	it("finishes an uncertain Linux report before emitting the next relative move", async () => {
		const {
			move,
			mouseDev: { emit, sync },
		} = await linuxMouse()
		vi.spyOn(console, "error").mockImplementation(() => {})
		sync.mockImplementationOnce(() => {
			throw new Error("sync failed")
		})
		expect(move(3, -4)).toEqual({ unsyncedX: true, unsyncedY: true })
		expect(move(0, 2)).toBe("ok")
		expect(emit.mock.calls.map((call) => call[2])).toEqual([3, -4, 2])
		expect(sync).toHaveBeenCalledTimes(3)
		expect(sync.mock.invocationCallOrder[1]).toBeLessThan(
			emit.mock.invocationCallOrder[2],
		)
		expect(emit.mock.invocationCallOrder[2]).toBeLessThan(
			sync.mock.invocationCallOrder[2],
		)
	})

	it("rejects new movement while Linux sync keeps failing and preserves the last confirmed Y state", async () => {
		const { injector, move } = setup({ throttleMs: 8 })
		const linux = await linuxMouse()
		const { emit, sync } = linux.mouseDev
		vi.spyOn(console, "error").mockImplementation(() => {})
		const fail = () => {
			throw new Error("sync failed")
		}
		sync.mockImplementationOnce(fail).mockImplementationOnce(fail)
		await move(0, 1.25)
		vi.spyOn(injector, "injectMouseMove").mockImplementation(linux.move)
		await move(3)
		vi.advanceTimersByTime(8)
		await move(2, 0.75)
		vi.advanceTimersByTime(8)
		expect(sync).toHaveBeenCalledTimes(2)
		expect(emit).toHaveBeenCalledOnce()
		// The rejected vector leaves Y at 1.25. Its next tie rounds to 2.
		await move(0, 0.25)
		vi.advanceTimersByTime(8)
		expect(emit.mock.calls.map((call) => call[2])).toEqual([3, 1])
		expect(sync).toHaveBeenCalledTimes(4)
		expect(sync.mock.invocationCallOrder[2]).toBeLessThan(
			emit.mock.invocationCallOrder[1],
		)
	})

	it("blocks a Linux warp when recovery fails and finishes the report before the next move", async () => {
		const { handler, injector, move, calls } = setup()
		const linux = await linuxMouse()
		const { emit, sync } = linux.mouseDev
		vi.spyOn(console, "error").mockImplementation(() => {})
		vi.spyOn(injector, "injectMouseMove").mockImplementation(linux.move)
		vi.spyOn(injector, "injectMouseAbsolute").mockImplementation(linux.warp)
		const fail = () => {
			throw new Error("sync failed")
		}
		sync.mockImplementationOnce(fail).mockImplementationOnce(fail)
		await move(3)
		await handler.handleMessage({
			type: "absoluteClick",
			button: "left",
			press: true,
			x: 0.5,
			y: 0.5,
		})
		expect(sync).toHaveBeenCalledTimes(2)
		expect(linux.absMouseDev.emit).not.toHaveBeenCalled()
		expect(calls).toEqual([])
		await move(0, -2)
		expect(emit.mock.calls.map((call) => call[2])).toEqual([3, -2])
		expect(sync).toHaveBeenCalledTimes(4)
		expect(sync.mock.invocationCallOrder[2]).toBeLessThan(
			emit.mock.invocationCallOrder[1],
		)
	})

	it.each(["uninitialized", "missing device", "write failure", "sync failure"])(
		"preserves carry and allows only releases after a Linux warp failure (%s)",
		async (failure) => {
			const { handler, injector, move, calls } = setup()
			const linux = await linuxMouse({
				initialized: failure !== "uninitialized",
				hasAbsoluteDevice: failure !== "missing device",
			})
			const fail = () => {
				throw new Error("warp failed")
			}
			if (failure === "write failure")
				linux.absMouseDev.emit.mockImplementation(fail)
			if (failure === "sync failure")
				linux.absMouseDev.sync.mockImplementation(fail)
			vi.spyOn(console, "error").mockImplementation(() => {})
			vi.spyOn(injector, "injectMouseAbsolute").mockImplementation(linux.warp)
			await move(1.25, -1.25)
			await handler.handleMessage({
				type: "click",
				button: "left",
				press: true,
			})
			const target = { type: "absoluteClick", x: 0.5, y: 0.5 } as const
			await handler.handleMessage({ ...target, button: "right", press: true })
			await handler.handleMessage({ ...target, button: "left", press: false })
			await move(0.25, -0.25)
			handler.destroy()
			expect(calls).toEqual([
				"move:1,-1",
				"mouse:left:true",
				"mouse:left:false",
				"move:1,-1",
				"destroy",
			])
		},
	)

	it("commits only X when Linux rejects Y and syncs X without replaying it", async () => {
		const { injector, move, moves } = setup({ throttleMs: 8 })
		vi.spyOn(console, "error").mockImplementation(() => {})
		const linux = await linuxMouse()
		const { emit, sync } = linux.mouseDev
		emit.mockReturnValueOnce(undefined).mockImplementationOnce(() => {
			throw new Error("REL_Y failed")
		})
		await move(0.25, 0.25)
		vi.spyOn(injector, "injectMouseMove").mockImplementationOnce(linux.move)
		await move(1, 1)
		vi.advanceTimersByTime(8)
		expect(emit).toHaveBeenCalledTimes(2)
		expect(emit.mock.calls[0][2]).toBe(1)
		expect(sync).toHaveBeenCalledOnce()
		// X is at 1.25, Y is still at 0.25. The next two ties round to 2 and 0.
		await move(0.25, 0.25)
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([[1, 0]])
	})

	it("starts a fresh relative origin after an indeterminate Linux sync", async () => {
		const { injector, move, moves } = setup()
		vi.spyOn(console, "error").mockImplementation(() => {})
		const linux = await linuxMouse()
		const { mouseDev, absMouseDev } = linux
		mouseDev.sync.mockImplementationOnce(() => {
			throw new Error("sync failed")
		})
		await move(0.25, -0.25)
		vi.spyOn(injector, "injectMouseMove").mockImplementationOnce(linux.move)
		await move(1, -1)
		await move(0.5, -0.5)
		expect(mouseDev.emit).toHaveBeenCalledTimes(2)
		expect(moves).toEqual([])
		await move(0.25, -0.25)
		expect(moves).toEqual([[1, -1]])
		// Only retry the report delimiter, before touching the absolute device.
		linux.warp(1, 1)
		expect(mouseDev.emit).toHaveBeenCalledTimes(2)
		expect(mouseDev.sync).toHaveBeenCalledTimes(2)
		expect(mouseDev.sync.mock.invocationCallOrder[1]).toBeLessThan(
			absMouseDev.emit.mock.invocationCallOrder[0],
		)
	})

	it("keeps the untouched Y carry and parity when only X fails to sync", async () => {
		const { injector, move, moves } = setup()
		const linux = await linuxMouse()
		vi.spyOn(console, "error").mockImplementation(() => {})
		linux.mouseDev.sync.mockImplementationOnce(() => {
			throw new Error("sync failed")
		})
		await move(0.25, 1.25)
		vi.spyOn(injector, "injectMouseMove").mockImplementationOnce(linux.move)
		await move(1, 0)
		await move(0.5, 0.25)
		expect(position(moves)).toEqual([0, 2])
	})

	it.each(["click", "absoluteClick"] as const)(
		"avoids a stale %s press but still releases on a positioning failure",
		async (type) => {
			const { handler, injector, move, calls } = setup({ throttleMs: 8 })
			vi.spyOn(console, "error").mockImplementation(() => {})
			const click = (press: boolean) =>
				handler.handleMessage({ type, button: "left", press, x: 0, y: 0 })
			await click(true)
			calls.length = 0
			const fail = () => {
				throw new Error("positioning failed")
			}
			vi.spyOn(injector, "injectMouseMove").mockImplementation(fail)
			vi.spyOn(injector, "injectMouseAbsolute").mockImplementation(fail)
			await move(0.25)
			for (const press of [false, true]) {
				await move(1)
				await click(press)
			}
			handler.destroy()
			expect(calls).toEqual(["mouse:left:false", "destroy"])
		},
	)

	it("flushes before both button transitions and preserves fractional drag motion", async () => {
		const { handler, move, calls } = setup({ throttleMs: 8 })
		await move(0.25)
		await move(1)
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await move(0.25)
		await handler.handleMessage({ type: "click", button: "left", press: false })
		expect(calls).toEqual([
			"move:1,0",
			"mouse:left:true",
			"move:1,0",
			"mouse:left:false",
		])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("flushes before an absolute click and leaves no stale motion after the warp", async () => {
		const { handler, move, calls } = setup({ throttleMs: 8 })
		await move(0.25, -0.25)
		await move(1, -1)
		await handler.handleMessage({
			type: "absoluteClick",
			x: 0.5,
			y: 0.5,
			button: "right",
			press: true,
		})
		expect(vi.getTimerCount()).toBe(0)
		await move(0.5, -0.5)
		vi.advanceTimersByTime(16)
		expect(calls).toEqual(["move:1,-1", "absolute", "mouse:right:true"])
	})

	it("preserves both scroll axes and keeps an overdue batch ahead of newer input", async () => {
		const { handler, wheelCalls } = setup({ throttleMs: 8 })
		const scroll = (dx: number, dy: number) =>
			handler.handleMessage({ type: "scroll", dx, dy })
		await scroll(0, 1)
		vi.advanceTimersByTime(7)
		await scroll(1, 2)
		await scroll(3, 4)
		vi.setSystemTime(1009)
		await scroll(-2, -3)
		vi.advanceTimersByTime(16)
		expect(wheelCalls).toEqual(["wheel:0,1", "wheel:4,6", "wheel:-2,-3"])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("splits large scroll batches without clipping either axis", async () => {
		const { handler, wheelCalls } = setup({ throttleMs: 8 })
		await handler.handleMessage({ type: "scroll", dy: 1 })
		await handler.handleMessage({ type: "scroll", dx: MAX_COORD, dy: -2 })
		await handler.handleMessage({ type: "scroll", dx: 1, dy: 3 })
		vi.advanceTimersByTime(8)
		expect(wheelCalls).toEqual([
			"wheel:0,1",
			`wheel:${MAX_COORD},-2`,
			"wheel:1,3",
		])
	})

	it("flushes scroll at the window boundary and cancels the next batch on destroy", async () => {
		const { handler, wheelCalls } = setup({ throttleMs: 8 })
		await handler.handleMessage({ type: "scroll", dy: 1 })
		vi.advanceTimersByTime(7)
		await handler.handleMessage({ type: "scroll", dy: 2 })
		vi.advanceTimersByTime(1)
		expect(wheelCalls).toEqual(["wheel:0,1", "wheel:0,2"])
		await handler.handleMessage({ type: "scroll", dy: 3 })
		handler.destroy()
		vi.advanceTimersByTime(16)
		expect(wheelCalls).toEqual(["wheel:0,1", "wheel:0,2"])
	})

	it("keeps scroll independent of pending cursor movement", async () => {
		const { handler, move, moves, wheelCalls } = setup({
			sensitivity: 0.5,
			throttleMs: 8,
		})
		await move(1)
		await handler.handleMessage({ type: "scroll", dy: 3 })
		await move(1)
		await handler.handleMessage({ type: "scroll", dy: -2 })
		vi.advanceTimersByTime(8)
		expect(moves).toEqual([[1, 0]])
		expect(wheelCalls).toEqual(["wheel:0,3", "wheel:0,-2"])
	})

	it("isolates session residuals and cancels only the destroyed handler's pending move", async () => {
		const a = setup({ sensitivity: 0.5, throttleMs: 8 })
		const b = setup({ sensitivity: 0.5, throttleMs: 8 })
		await a.move(1)
		await b.move(1)
		await a.move(3)
		await b.move(1)
		expect(vi.getTimerCount()).toBe(2)
		a.handler.destroy()
		expect(vi.getTimerCount()).toBe(1)
		vi.advanceTimersByTime(100)
		expect(a.moves).toEqual([])
		expect(b.moves).toEqual([[1, 0]])
		expect(vi.getTimerCount()).toBe(0)
	})

	it("ignores fresh messages and repeated teardown after destruction", async () => {
		const { handler, move, moves, calls } = setup({ throttleMs: 8 })
		await move(1)
		await move(2)
		expect(vi.getTimerCount()).toBe(1)
		handler.destroy()
		handler.destroy()
		await move(3)
		expect(vi.getTimerCount()).toBe(0)
		vi.advanceTimersByTime(20)
		await move(4)
		await handler.handleMessage({ type: "scroll", dy: 1 })
		await handler.handleMessage({ type: "key", key: "a", pos: "HOLD" })
		expect(calls).toEqual(["move:1,0", "destroy"])
		expect(moves).toEqual([[1, 0]])
		expect(vi.getTimerCount()).toBe(0)
	})
})

describe("InputHandler held input cleanup", () => {
	let errorSpy: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.spyOn(console, "log").mockImplementation(() => {})
		errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("releases held keys, mouse buttons, and gamepad buttons before destroying", async () => {
		const { handler, calls } = setup()

		await handler.handleMessage({ type: "key", key: " ", pos: "HOLD" })
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await handler.handleMessage({
			type: "absoluteClick",
			button: "right",
			press: true,
			x: 0.5,
			y: 0.5,
		})
		await handler.handleMessage({ type: "gamepad", button: "a", press: true })

		handler.destroy()

		expect(calls).toEqual([
			"key:space:HOLD",
			"mouse:left:true",
			"absolute",
			"mouse:right:true",
			"gamepad:a:true",
			"key:space:RELEASE",
			"mouse:left:false",
			"mouse:right:false",
			"gamepad:a:false",
			"destroy",
		])
	})

	it("does not release inputs again after their release messages", async () => {
		const { handler, calls } = setup()

		await handler.handleMessage({ type: "key", key: "space", pos: "HOLD" })
		await handler.handleMessage({ type: "key", key: "space", pos: "RELEASE" })
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await handler.handleMessage({ type: "click", button: "left", press: false })
		await handler.handleMessage({
			type: "absoluteClick",
			button: "right",
			press: true,
			x: 0.5,
			y: 0.5,
		})
		await handler.handleMessage({
			type: "absoluteClick",
			button: "right",
			press: false,
			x: 0.5,
			y: 0.5,
		})
		await handler.handleMessage({ type: "gamepad", button: "a", press: true })
		await handler.handleMessage({ type: "gamepad", button: "a", press: false })

		handler.destroy()

		expect(calls.filter((call) => call === "key:space:RELEASE")).toHaveLength(1)
		expect(calls.filter((call) => call === "mouse:left:false")).toHaveLength(1)
		expect(calls.filter((call) => call === "mouse:right:false")).toHaveLength(1)
		expect(calls.filter((call) => call === "gamepad:a:false")).toHaveLength(1)
		expect(calls.at(-1)).toBe("destroy")
	})

	it("continues releasing remaining inputs if a release throws", async () => {
		const { handler, calls } = setup({ failKeyRelease: "first" })

		await handler.handleMessage({ type: "key", key: "first", pos: "HOLD" })
		await handler.handleMessage({ type: "key", key: "second", pos: "HOLD" })
		await handler.handleMessage({ type: "click", button: "left", press: true })
		await handler.handleMessage({ type: "gamepad", button: "a", press: true })

		expect(() => handler.destroy()).not.toThrow()
		expect(calls.slice(-5)).toEqual([
			"key:first:RELEASE",
			"key:second:RELEASE",
			"mouse:left:false",
			"gamepad:a:false",
			"destroy",
		])
	})

	it("does not retry a click-down that was released during error recovery", async () => {
		const { handler, calls } = setup({ failClickDown: true })

		await handler.handleMessage({ type: "click", button: "left", press: true })
		handler.destroy()

		expect(calls).toEqual(["mouse:left:true", "mouse:left:false", "destroy"])
	})

	it("releases control key after zoom even if injectMouseWheel throws", async () => {
		const { handler, calls } = setup({ failWheel: true })

		await expect(
			handler.handleMessage({ type: "zoom", delta: 10 }),
		).resolves.toBeUndefined()

		expect(calls).toEqual(["key:control:HOLD", "wheel", "key:control:RELEASE"])
	})

	it("handles control release failure gracefully when zoom wheel throws", async () => {
		const { handler, calls } = setup({
			failWheel: true,
			failKeyRelease: "control",
		})

		await expect(
			handler.handleMessage({ type: "zoom", delta: 10 }),
		).resolves.toBeUndefined()

		expect(calls).toEqual(["key:control:HOLD", "wheel", "key:control:RELEASE"])
		expect(errorSpy).toHaveBeenCalledWith(
			"[InputHandler] Failed to release control key after zoom:",
			expect.objectContaining({ message: "key release failed" }),
		)
		expect(errorSpy).toHaveBeenCalledWith(
			"[InputHandler] Error handling zoom event:",
			"wheel failed",
		)
	})

	it("filters non-finite or invalid touch contacts and clamps finite coordinates", async () => {
		const { handler, touchPayloads } = setup()

		await handler.handleMessage({
			type: "touch",
			contacts: [
				{ id: 0, x: Number.NaN, y: 0.5, state: "down" },
				{ id: 1, x: 0.5, y: Number.POSITIVE_INFINITY, state: "move" },
				{ id: -1, x: 0.5, y: 0.5, state: "down" },
				{ id: 1.5, x: 0.5, y: 0.5, state: "down" },
				{ id: 2, x: -50, y: 999_999, state: "move" },
			],
		})

		expect(touchPayloads).toHaveLength(1)
		expect(touchPayloads[0]).toEqual([
			{ id: 2, x: 0, y: MAX_COORD, state: "move" },
		])
	})
})

describe("InputHandler pinch zoom", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("wraps each wheel step in a Ctrl hold and release", async () => {
		const { wheelCalls, zoom } = setup({ invertScroll: false })

		await zoom(8)

		expect(wheelCalls).toEqual([
			"control:HOLD",
			"wheel:0,-4",
			"control:RELEASE",
		])
	})

	it("zooms in the same direction whether or not scrolling is inverted", async () => {
		const normal = setup({ invertScroll: false })
		const inverted = setup({ invertScroll: true })

		await normal.zoom(8)
		await inverted.zoom(8)
		await normal.zoom(-8)
		await inverted.zoom(-8)

		expect(normal.osWheel).toEqual([-4, 4])
		expect(inverted.osWheel).toEqual(normal.osWheel)
	})

	it("follows invertScroll changes made at runtime", async () => {
		const { handler, osWheel, zoom } = setup({ invertScroll: false })

		handler.updateConfig({ invertScroll: true })
		await zoom(8)

		expect(osWheel).toEqual([-4])
	})

	it("accumulates small deltas so a slow pinch still zooms", async () => {
		const { osWheel, zoom, total } = setup({ invertScroll: false })

		// 30 touchmove events of 0.8 px each, 16 ms apart: 30 * 0.8 * 0.5 = 12 steps.
		for (let i = 0; i < 30; i++) {
			vi.advanceTimersByTime(16)
			await zoom(0.8)
		}

		expect(total()).toBe(-12)
		expect(osWheel.every((step) => step === -1)).toBe(true)
	})

	it("caps a single event at the maximum zoom step", async () => {
		const { osWheel, zoom } = setup({ invertScroll: false })

		await zoom(1000)

		expect(osWheel).toEqual([-5])
	})

	it("drops the leftover fraction when the pinch changes direction", async () => {
		const { total, zoom } = setup({ invertScroll: false })

		await zoom(1.6) // 0.8 step, below one wheel tick
		await zoom(-1.6) // reverses: must not cancel out against the old remainder

		expect(total()).toBe(0)
		await zoom(-0.8) // -0.8 - 0.4 = -1.2 in the new direction
		expect(total()).toBe(1)
	})

	it("drops the leftover fraction after a pause", async () => {
		const { total, zoom } = setup({ invertScroll: false })

		await zoom(1.6) // 0.8 step pending
		vi.advanceTimersByTime(1000)
		await zoom(0.8) // a new pinch: 0.4, not 1.2

		expect(total()).toBe(0)
	})

	it("ignores zero and non-finite deltas", async () => {
		const { wheelCalls, zoom } = setup({ invertScroll: false })

		await zoom(0)
		await zoom(Number.NaN)
		await zoom(Number.POSITIVE_INFINITY)

		expect(wheelCalls).toEqual([])
	})
})
