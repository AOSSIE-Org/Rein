import { IncomingMessage, ServerResponse } from "node:http"
import { Socket } from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	closeDebugSseClients,
	handleLogs,
	handleSessions,
	type DebugHandlerDeps,
} from "@/server/signalling/handlers/debug.ts"
import { setActiveDisplayState } from "@/utils/configHelper.ts"

function createDeps(): DebugHandlerDeps {
	return {
		webrtcManager: null,
		getEffectiveHostStatus: () => "stopped",
		lastReportedLatencyMs: { current: null },
		sseClients: new Set<ServerResponse>(),
		logBuffer: [],
	}
}

describe("handleLogs", () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it("keeps the SSE subscriber until the response closes", () => {
		vi.useFakeTimers()
		const socket = new Socket()
		Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" })
		const req = new IncomingMessage(socket)
		req.url = "/api/debug/logs"
		const res = new ServerResponse(req)
		vi.spyOn(res, "writeHead")
		vi.spyOn(res, "write")
		const deps = createDeps()

		handleLogs(req, res, deps)

		expect(deps.sseClients.has(res)).toBe(true)
		req.emit("close")
		expect(deps.sseClients.has(res)).toBe(true)

		res.emit("close")
		expect(deps.sseClients.has(res)).toBe(false)
		expect(vi.getTimerCount()).toBe(0)
		socket.destroy()
	})

	it("closes active SSE streams and clears keep-alive timers via closeDebugSseClients", () => {
		vi.useFakeTimers()
		const socket = new Socket()
		Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" })
		const req = new IncomingMessage(socket)
		req.url = "/api/debug/logs"
		const res = new ServerResponse(req)
		const endSpy = vi.spyOn(res, "end")
		const deps = createDeps()

		handleLogs(req, res, deps)
		expect(deps.sseClients.size).toBe(1)
		expect(vi.getTimerCount()).toBe(1)

		closeDebugSseClients(deps.sseClients)
		expect(deps.sseClients.size).toBe(0)
		expect(vi.getTimerCount()).toBe(0)
		expect(endSpy).toHaveBeenCalledTimes(1)

		// Idempotent when called again
		closeDebugSseClients(deps.sseClients)
		expect(endSpy).toHaveBeenCalledTimes(1)
		socket.destroy()
	})
})

describe("handleSessions", () => {
	afterEach(() => {
		setActiveDisplayState(null)
	})

	it("includes activeDisplay in the sessions response", () => {
		const socket = new Socket()
		Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" })
		const req = new IncomingMessage(socket)
		req.url = "/api/debug/sessions"
		const res = new ServerResponse(req)
		let body = ""
		res.writeHead = vi.fn(() => res)
		res.end = vi.fn((chunk?: unknown) => {
			if (typeof chunk === "string") body += chunk
			return res
		})

		setActiveDisplayState({ displayMode: "extended", monitorIndex: 1 })
		handleSessions(req, res, createDeps())

		const parsed = JSON.parse(body) as {
			activeDisplay: { displayMode: string; monitorIndex: number } | null
		}
		expect(parsed.activeDisplay).toEqual({
			displayMode: "extended",
			monitorIndex: 1,
		})
		socket.destroy()
	})
})
