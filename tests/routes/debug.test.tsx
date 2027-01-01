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

interface CapturedComposedChartProps {
	margin?: { top?: number; right?: number; bottom?: number; left?: number }
	children?: React.ReactNode
}

interface CapturedYAxisProps {
	domain?: [number, number]
	tickCount?: number
	width?: number
	tickFormatter?: (value: number) => string
}

const capturedChartProps: {
	composedChart: CapturedComposedChartProps | null
	yAxis: CapturedYAxisProps | null
} = {
	composedChart: null,
	yAxis: null,
}

// ResponsiveContainer needs ResizeObserver in jsdom; capture chart/axis props for assertions.
vi.mock("recharts", () => {
	const Stub = () => null
	return {
		ComposedChart: (props: CapturedComposedChartProps) => {
			capturedChartProps.composedChart = props
			return <svg aria-hidden="true">{props.children}</svg>
		},
		Area: Stub,
		Line: Stub,
		XAxis: Stub,
		YAxis: (props: CapturedYAxisProps) => {
			capturedChartProps.yAxis = props
			return null
		},
		CartesianGrid: Stub,
		Tooltip: Stub,
		ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => (
			<>{children}</>
		),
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
	capturedChartProps.composedChart = null
	capturedChartProps.yAxis = null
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

describe("DebugScreen network chart Y-axis", () => {
	it("uses a non-negative left margin so Y-axis tick labels are not clipped", () => {
		renderPage()

		expect(
			capturedChartProps.composedChart?.margin?.left,
		).toBeGreaterThanOrEqual(0)
	})

	it("formats normalised 0-100 Y-axis ticks with percentage signs", () => {
		renderPage()

		const yAxis = capturedChartProps.yAxis
		expect(yAxis?.domain).toEqual([0, 100])
		expect(yAxis?.width).toBeGreaterThanOrEqual(40)
		expect(yAxis?.tickFormatter?.(0)).toBe("0%")
		expect(yAxis?.tickFormatter?.(50)).toBe("50%")
		expect(yAxis?.tickFormatter?.(100)).toBe("100%")
	})
})
