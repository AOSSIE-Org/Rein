import { EventEmitter } from "node:events"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ImplementDbus } from "@/server/gstreamer/utils.ts"

const { sessionBus } = vi.hoisted(() => ({ sessionBus: vi.fn() }))

vi.mock("dbus-next", () => ({
	sessionBus,
	Variant: class {
		constructor(
			public signature: string,
			public value: unknown,
		) {}
	},
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/server/tokenStore.ts", () => ({
	generateToken: () => "fixed-token",
}))

const sessionPath = "/org/freedesktop/portal/desktop/session/1_88/rein_session"

function mockBus() {
	const bus = new EventEmitter()
	const respond = (
		token: string,
		results: Record<string, { value: unknown }>,
		code = 0,
	) =>
		bus.emit("message", {
			path: `/org/freedesktop/portal/desktop/request/1_88/${token}`,
			interface: "org.freedesktop.portal.Request",
			member: "Response",
			body: [code, results],
		})
	const screenCast = {
		CreateSession: vi.fn(async () => {
			respond("rein_create_req_fixed_token", {
				session_handle: { value: sessionPath },
			})
		}),
		SelectSources: vi.fn(async () => {
			respond("rein_select_req", {})
		}),
		Start: vi.fn(async () => {
			respond("rein_start_req", { streams: { value: [[42, {}]] } })
		}),
	}
	sessionBus.mockReturnValue(
		Object.assign(bus, {
			name: ":1.88",
			disconnect: vi.fn(),
			getProxyObject: async () => ({
				getInterface: (name: string) =>
					name === "org.freedesktop.portal.ScreenCast"
						? screenCast
						: { on: vi.fn(), Close: vi.fn() },
			}),
		}),
	)
	return { bus, respond, screenCast }
}

afterEach(() => {
	vi.useRealTimers()
})

describe("Wayland ScreenCast portal", () => {
	it.each(["CreateSession", "SelectSources", "Start"] as const)(
		"cleans up the response listener and timer when %s rejects",
		async (method) => {
			vi.useFakeTimers()
			const { bus, screenCast } = mockBus()
			const failure = new Error(`${method} failed`)
			screenCast[method].mockRejectedValueOnce(failure)

			await expect(new ImplementDbus().initializeDbus()).rejects.toBe(failure)
			expect(bus.listenerCount("message")).toBe(0)
			expect(vi.getTimerCount()).toBe(0)
		},
	)

	it.each([
		{ code: 1, message: "User cancelled the Wayland screen cast prompt" },
		{ code: 2, message: "Portal request failed with response code: 2" },
	])(
		"cleans up after portal response code $code",
		async ({ code, message }) => {
			vi.useFakeTimers()
			const { bus, respond, screenCast } = mockBus()
			screenCast.SelectSources.mockImplementationOnce(async () => {
				respond("rein_select_req", {}, code)
			})

			await expect(new ImplementDbus().initializeDbus()).rejects.toThrow(
				message,
			)
			expect(bus.listenerCount("message")).toBe(0)
			expect(vi.getTimerCount()).toBe(0)
		},
	)

	it("handles immediate responses and clears timers for successful requests", async () => {
		vi.useFakeTimers()
		const { bus } = mockBus()
		const dbus = new ImplementDbus()

		await dbus.initializeDbus()

		expect(dbus.pipewireNodeId).toBe(42)
		expect(bus.listenerCount("message")).toBe(0)
		expect(vi.getTimerCount()).toBe(0)
	})

	it("removes the listener if no response arrives before the timeout", async () => {
		vi.useFakeTimers()
		const { bus, screenCast } = mockBus()
		screenCast.CreateSession.mockResolvedValueOnce(undefined)
		const result = expect(new ImplementDbus().initializeDbus()).rejects.toThrow(
			"Portal request timeout",
		)

		await vi.advanceTimersByTimeAsync(30000)
		await result
		expect(bus.listenerCount("message")).toBe(0)
		expect(vi.getTimerCount()).toBe(0)
	})
})
