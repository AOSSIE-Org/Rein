// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import type React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DebugProvider } from "@/contexts/DebugContext"
import { Route } from "@/routes/debug"

// Return the route options so the page component can be rendered directly.
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: unknown) => ({ options }),
}))

// Charts are not under test, and ResponsiveContainer needs ResizeObserver.
vi.mock("recharts", () => {
	const Stub = () => null
	return {
		ComposedChart: Stub,
		Area: Stub,
		Line: Stub,
		XAxis: Stub,
		YAxis: Stub,
		CartesianGrid: Stub,
		Tooltip: Stub,
		ResponsiveContainer: Stub,
	}
})

class FakeEventSource {
	static instances: FakeEventSource[] = []
	url: string
	onopen: (() => void) | null = null
	onmessage: ((event: MessageEvent) => void) | null = null
	onerror: (() => void) | null = null
	close = vi.fn()

	constructor(url: string) {
		this.url = url
		FakeEventSource.instances.push(this)
	}
}

const fetchMock = vi.fn()
vi.stubGlobal("fetch", fetchMock)
vi.stubGlobal("EventSource", FakeEventSource)

const DebugScreen = Route.options.component as unknown as React.ComponentType

function renderPage() {
	return render(
		<DebugProvider>
			<DebugScreen />
		</DebugProvider>,
	)
}

beforeEach(() => {
	fetchMock.mockResolvedValue({ ok: false } as Response)
	FakeEventSource.instances = []
})

afterEach(() => {
	cleanup()
	fetchMock.mockReset()
	localStorage.clear()
})

describe("DebugScreen auth", () => {
	it("sends the saved token with both debug requests", () => {
		localStorage.setItem("rein_auth_token", "secret")
		renderPage()

		expect(fetchMock).toHaveBeenCalledWith("/api/debug/sessions", {
			headers: { Authorization: "Bearer secret" },
		})
		expect(FakeEventSource.instances[0]?.url).toBe(
			"/api/debug/logs?token=secret",
		)
	})

	it("sends no token when the client is not paired", () => {
		renderPage()

		expect(fetchMock).toHaveBeenCalledWith("/api/debug/sessions", {
			headers: {},
		})
		expect(FakeEventSource.instances[0]?.url).toBe("/api/debug/logs")
	})

	it("closes the log stream on unmount", () => {
		const { unmount } = renderPage()
		const sse = FakeEventSource.instances[0]
		unmount()

		expect(sse?.close).toHaveBeenCalledTimes(1)
	})
})

describe("DebugScreen throughput", () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	async function advance(ms: number) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms)
		})
	}

	async function setupSessions() {
		const sessions = ["device-A", "device-B"].map((id, i) => ({
			id,
			createdAt: Date.now(),
			state: "connected",
			hasSseConnection: true,
			hasInputConnection: true,
			bytesRecv: (i + 1) * 1024,
			bytesSent: (i + 1) * 10 * 1024 * 1024,
		}))
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => ({
				hostStatus: "running",
				sessionCount: sessions.length,
				inputConnectionCount: sessions.length,
				sessions: sessions.map((session) => ({ ...session })),
				latencyMs: 10,
			}),
		})
		const page = renderPage()
		await advance(0)
		// Switch halfway between polls so the next response precedes the chart tick.
		await advance(500)
		return { page, sessions }
	}

	it("keeps idle rates and peaks at zero across session changes and deselection", async () => {
		const { page } = await setupSessions()
		for (const id of ["device-A", "device-B", "device-B"]) {
			fireEvent.click(page.getByTitle(id))
			await advance(1000)
			expect(page.getAllByText("0 KB/s")).toHaveLength(2)
			expect(page.getAllByText("peak 0.0 KB/s")).toHaveLength(2)
		}
	})

	it("counts new traffic during the first interval after selection", async () => {
		const { page, sessions } = await setupSessions()
		fireEvent.click(page.getByTitle("device-A"))
		sessions[0].bytesRecv += 2048
		sessions[0].bytesSent += 4096
		sessions[1].bytesSent += 8192
		await advance(500)
		await advance(500)
		expect(page.getByText("2 KB/s")).toBeTruthy()
		expect(page.getByText("4 KB/s")).toBeTruthy()
		await advance(1000)
		expect(page.getAllByText("0 KB/s")).toHaveLength(2)
		expect(page.getByText("peak 4.0 KB/s")).toBeTruthy()
	})
})
