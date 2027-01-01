import { EventEmitter } from "node:events"
import type * as DBus from "dbus-next"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PORTAL_REPLY_TIMEOUT_MS } from "@/server/constants.ts"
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

function mockBus({
	version = 0,
	restoreTokens = [],
}: {
	version?: number
	restoreTokens?: string[]
} = {}) {
	const bus = new EventEmitter()
	const session = Object.assign(new EventEmitter(), { Close: vi.fn() })
	const properties = {
		Get: vi.fn(async (_interface: string, name: string) => ({
			value: name === "version" ? version : 0,
		})),
	}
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
		SelectSources: vi.fn(
			async (_path: string, _options: Record<string, { value: unknown }>) => {
				respond("rein_select_req", {})
			},
		),
		Start: vi.fn(async () => {
			const restoreToken = restoreTokens.shift()
			respond("rein_start_req", {
				streams: { value: [[42, {}]] },
				...(restoreToken ? { restore_token: { value: restoreToken } } : {}),
			})
		}),
	}
	const disconnect = vi.fn()
	const interfaces: Record<string, unknown> = {
		"org.freedesktop.portal.ScreenCast": screenCast,
		"org.freedesktop.portal.Session": session,
		"org.freedesktop.DBus.Properties": properties,
	}
	sessionBus.mockReset().mockReturnValue(
		Object.assign(bus, {
			name: ":1.88",
			disconnect,
			getProxyObject: async () => ({
				getInterface: (name: string) => interfaces[name],
			}),
		}),
	)
	return { bus, respond, screenCast, session, disconnect }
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

describe("Wayland ScreenCast permission reuse", () => {
	const sentTokens = (screenCast: ReturnType<typeof mockBus>["screenCast"]) =>
		screenCast.SelectSources.mock.calls.map(
			([, options]) => options.restore_token?.value,
		)

	it("replaces the token on every start and never sends one twice", async () => {
		const { screenCast, disconnect } = mockBus({
			version: 4,
			restoreTokens: ["first", "second"],
		})
		const dbus = new ImplementDbus()

		await dbus.initializeDbus()
		expect(dbus.hasRestoreToken()).toBe(true)
		await dbus.dispose()
		await dbus.initializeDbus()
		await dbus.dispose()

		// The portal forgets the token if the connection that got it closes.
		expect(disconnect).not.toHaveBeenCalled()
		expect(sessionBus).toHaveBeenCalledTimes(1)

		await dbus.initializeDbus()
		expect(sentTokens(screenCast)).toEqual([undefined, "first", "second"])
		expect(dbus.hasRestoreToken()).toBe(false)
		await dbus.dispose()
		expect(disconnect).toHaveBeenCalledTimes(1)
	})

	it("stops listening to a session once it is disposed", async () => {
		const { session } = mockBus({
			version: 4,
			restoreTokens: ["first", "second"],
		})
		const dbus = new ImplementDbus()

		for (let i = 0; i < 2; i++) {
			await dbus.initializeDbus()
			expect(session.listenerCount("Closed")).toBe(1)
			await dbus.dispose()
			expect(session.listenerCount("Closed")).toBe(0)
		}
	})

	it("lets the old session finish closing before a new one starts", async () => {
		const { session, disconnect } = mockBus({
			version: 4,
			restoreTokens: ["first"],
		})
		const dbus = new ImplementDbus()
		await dbus.initializeDbus()
		let finishClose = () => {}
		session.Close.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishClose = resolve
				}),
		)

		const closing = dbus.dispose()
		const starting = dbus.initializeDbus()
		await vi.waitFor(() => expect(session.Close).toHaveBeenCalledTimes(1))
		finishClose()
		await Promise.all([closing, starting])

		expect(dbus.pipewireNodeId).toBe(42)
		expect(disconnect).not.toHaveBeenCalled()
	})

	it("asks again on a new connection when the old one no longer answers", async () => {
		const { bus, screenCast, disconnect } = mockBus({
			version: 4,
			restoreTokens: ["first"],
		})
		const dbus = new ImplementDbus()
		await dbus.initializeDbus()
		await dbus.dispose()

		vi.useFakeTimers()
		vi.spyOn(
			bus as unknown as ReturnType<typeof DBus.sessionBus>,
			"getProxyObject",
		).mockReturnValueOnce(new Promise(() => {}))
		const resuming = dbus.initializeDbus()
		await vi.advanceTimersByTimeAsync(PORTAL_REPLY_TIMEOUT_MS)
		await resuming

		expect(disconnect).toHaveBeenCalledTimes(1)
		expect(sessionBus).toHaveBeenCalledTimes(2)
		expect(sentTokens(screenCast)).toEqual([undefined, undefined])
	})

	it("drops the old connection when the portal never confirms the session closed", async () => {
		const { session, screenCast, disconnect } = mockBus({
			version: 4,
			restoreTokens: ["first"],
		})
		const dbus = new ImplementDbus()
		await dbus.initializeDbus()

		vi.useFakeTimers()
		session.Close.mockReturnValueOnce(new Promise(() => {}))
		const closing = dbus.dispose()
		const starting = dbus.initializeDbus()
		await vi.advanceTimersByTimeAsync(PORTAL_REPLY_TIMEOUT_MS)
		await Promise.all([closing, starting])

		expect(disconnect).toHaveBeenCalledTimes(1)
		expect(sentTokens(screenCast)).toEqual([undefined, undefined])
		expect(dbus.pipewireNodeId).toBe(42)
	})

	it("waits for a portal that is slow to start", async () => {
		const { bus } = mockBus({ version: 4, restoreTokens: ["first"] })
		const typedBus = bus as unknown as ReturnType<typeof DBus.sessionBus>
		const portalObject = await typedBus.getProxyObject("", "")
		vi.useFakeTimers()
		vi.spyOn(typedBus, "getProxyObject").mockReturnValueOnce(
			new Promise((resolve) => {
				setTimeout(() => resolve(portalObject), PORTAL_REPLY_TIMEOUT_MS * 2)
			}),
		)
		const dbus = new ImplementDbus()

		const starting = dbus.initializeDbus()
		await vi.advanceTimersByTimeAsync(PORTAL_REPLY_TIMEOUT_MS * 2)

		await expect(starting).resolves.toBeUndefined()
		expect(dbus.pipewireNodeId).toBe(42)
	})

	it("does not ask an older portal to remember the choice", async () => {
		const { screenCast, disconnect } = mockBus({ version: 3 })
		const dbus = new ImplementDbus()

		await dbus.initializeDbus()

		expect(screenCast.SelectSources.mock.calls[0][1]).not.toHaveProperty(
			"persist_mode",
		)
		expect(dbus.hasRestoreToken()).toBe(false)
		await dbus.dispose()
		expect(disconnect).toHaveBeenCalledTimes(1)
	})

	it("opens a new connection after a failed resume", async () => {
		const { screenCast, disconnect } = mockBus({
			version: 4,
			restoreTokens: ["first"],
		})
		const dbus = new ImplementDbus()
		await dbus.initializeDbus()
		await dbus.dispose()

		screenCast.CreateSession.mockRejectedValueOnce(new Error("portal gone"))
		await expect(dbus.initializeDbus()).rejects.toThrow("portal gone")
		await dbus.dispose()
		expect(disconnect).toHaveBeenCalledTimes(1)

		await dbus.initializeDbus()
		expect(sessionBus).toHaveBeenCalledTimes(2)
		expect(sentTokens(screenCast)).toEqual([undefined, undefined])
	})

	it.each([
		["the user ends sharing", "session"],
		["the connection is lost", "bus"],
	] as const)("forgets the token when %s", async (_name, source) => {
		const mocks = mockBus({ version: 4, restoreTokens: ["first"] })
		const dbus = new ImplementDbus()
		dbus.onFailure = vi.fn()
		await dbus.initializeDbus()

		if (source === "session") mocks.session.emit("Closed", {})
		else mocks.bus.emit("error", new Error("stream closed"))

		expect(dbus.hasRestoreToken()).toBe(false)
		expect(dbus.onFailure).toHaveBeenCalledTimes(1)
	})
})
