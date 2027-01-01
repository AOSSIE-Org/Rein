import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest"
import { LinuxInputInjector } from "@/server/drivers/linux/index.ts"
import {
	EV_REL,
	REL_HWHEEL,
	REL_WHEEL,
} from "@/server/drivers/linux/constants.ts"
import { WHEEL_SCALE } from "@/server/constants.ts"

const emit = vi.hoisted(() => vi.fn())

vi.mock("@imxade/inject/linux", async (importOriginal) => ({
	...(await importOriginal<typeof import("@imxade/inject/linux")>()),
	UinputDevice: class {
		emit = emit
		sync = vi.fn()
		create = vi.fn()
		destroy = vi.fn()
		setEventBit = vi.fn()
		setKeyBit = vi.fn()
		setRelativeBit = vi.fn()
		setAbsoluteBit = vi.fn()
		configureAbsoluteAxis = vi.fn()
	},
}))

describe("LinuxInputInjector wheel direction", () => {
	const platform = process.platform

	beforeAll(() => {
		Object.defineProperty(process, "platform", { value: "linux" })
		vi.spyOn(console, "log").mockImplementation(() => {})
	})

	afterAll(() => {
		Object.defineProperty(process, "platform", { value: platform })
		vi.restoreAllMocks()
	})

	beforeEach(() => emit.mockClear())

	// Clients send a negative dx to scroll right, and REL_HWHEEL is positive to the right.
	it.each([
		{ invertScroll: false, dx: -2, expected: 2 },
		{ invertScroll: false, dx: 2, expected: -2 },
		{ invertScroll: true, dx: -2, expected: -2 },
	])(
		"maps dx $dx to horizontal wheel $expected (invertScroll: $invertScroll)",
		({ invertScroll, dx, expected }) => {
			const injector = new LinuxInputInjector({ invertScroll })
			injector.injectMouseWheel(dx, 0)
			expect(emit).toHaveBeenCalledWith(
				EV_REL,
				REL_HWHEEL,
				expected * WHEEL_SCALE,
			)
			injector.destroy()
		},
	)

	it("keeps the vertical wheel direction", () => {
		const injector = new LinuxInputInjector()
		injector.injectMouseWheel(0, -2)
		expect(emit).toHaveBeenCalledWith(EV_REL, REL_WHEEL, -2 * WHEEL_SCALE)
		injector.destroy()
	})
})
