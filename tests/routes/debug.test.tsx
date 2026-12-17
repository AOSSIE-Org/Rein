// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react"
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
