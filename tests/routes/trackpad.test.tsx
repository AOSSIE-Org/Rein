// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { t } from "@/utils/i18n"

const mockSend = vi.fn()
const mockSendCombo = vi.fn()
const mockCancelGesture = vi.fn()

let mockStatus: "connecting" | "connected" | "disconnected" = "connected"
let mockMediaPauseSupported: boolean | null = true
let mockError: string | null = null
let mockErrorHandle: string | null = null

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (opts: { component: unknown }) => opts,
}))

vi.mock("@/hooks/useRemoteConnection", () => ({
	useRemoteConnection: () => ({
		status: mockStatus,
		send: mockSend,
		sendCombo: mockSendCombo,
	}),
}))

vi.mock("@/hooks/useWebRtcStream", () => ({
	useWebRtcStream: () => ({
		trackActive: false,
		videoStream: null,
		error: mockError,
		errorHandle: mockErrorHandle,
		connecting: false,
		reconnect: vi.fn(),
		activeSessionId: "session-1",
		mediaPauseSupported: mockMediaPauseSupported,
	}),
}))

vi.mock("@/hooks/useTrackpadGesture", () => ({
	useTrackpadGesture: () => ({
		isTracking: false,
		cancelGesture: mockCancelGesture,
		handlers: {},
	}),
}))

vi.mock("@/hooks/useMouseInput", () => ({
	useMouseInput: () => ({
		isLocked: false,
		showLockHint: false,
		containerRef: { current: null },
		handlers: { onClick: vi.fn() },
	}),
}))

vi.mock("@/hooks/useKeepAwake", () => ({
	useKeepAwake: vi.fn(),
}))

vi.mock("@/utils/clientConfig", () => ({
	readClientInputConfig: () => ({}),
	sendClientInputConfig: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/components/Trackpad/ScreenMirror", () => ({
	ScreenMirror: () => <div data-testid="screen-mirror" />,
}))

vi.mock("@/components/Trackpad/TouchArea", () => ({
	TouchArea: () => <div data-testid="touch-area" />,
}))

vi.mock("@/components/Trackpad/ErrorComponent", () => ({
	ErrorComponent: () => <div data-testid="error-component" />,
}))

const { Route } = await import("@/routes/trackpad")
const TrackpadPage = (Route as unknown as { component: ComponentType })
	.component

beforeEach(() => {
	mockStatus = "connected"
	mockMediaPauseSupported = true
	mockError = null
	mockErrorHandle = null
	vi.clearAllMocks()
})

afterEach(() => {
	cleanup()
})

describe("TrackpadPage presentation mode guards", () => {
	it("cancels active gestures when switching between trackpad and presentation mode", () => {
		render(<TrackpadPage />)
		mockCancelGesture.mockClear()

		const [toggleBtn] = screen.getAllByRole("button", { name: "Presentation" })
		fireEvent.click(toggleBtn)

		expect(mockCancelGesture).toHaveBeenCalled()
		expect(screen.getByTestId("presentation-radial-controller")).toBeTruthy()

		mockCancelGesture.mockClear()
		fireEvent.click(toggleBtn)

		expect(mockCancelGesture).toHaveBeenCalled()
		expect(screen.getByTestId("screen-mirror")).toBeTruthy()
	})

	it("exits Presentation Mode and shows a notice when a reconnect hits a server without media-pause support", () => {
		const { rerender } = render(<TrackpadPage />)

		const [toggleBtn] = screen.getAllByRole("button", { name: "Presentation" })
		fireEvent.click(toggleBtn)
		expect(screen.getByTestId("presentation-radial-controller")).toBeTruthy()
		expect(mockSend).toHaveBeenCalledWith({ type: "media", paused: true })

		// Simulate reconnect against a rolled-back server that omits supportsMediaPause
		mockSend.mockClear()
		mockCancelGesture.mockClear()
		mockMediaPauseSupported = false
		act(() => {
			rerender(<TrackpadPage />)
		})

		expect(screen.getByTestId("screen-mirror")).toBeTruthy()
		expect(screen.queryByTestId("presentation-radial-controller")).toBeNull()
		expect(mockCancelGesture).toHaveBeenCalled()
		expect(mockSend).not.toHaveBeenCalledWith({ type: "media", paused: true })
		expect(screen.getByRole("status").textContent).toContain(
			t("presentation", "mediaPauseUnsupported"),
		)
	})

	it("blocks entering Presentation Mode when the host does not support media pause", () => {
		mockMediaPauseSupported = false
		render(<TrackpadPage />)

		const [toggleBtn] = screen.getAllByRole("button", { name: "Presentation" })
		fireEvent.click(toggleBtn)

		expect(screen.queryByTestId("presentation-radial-controller")).toBeNull()
		expect(mockSend).not.toHaveBeenCalledWith({ type: "media", paused: true })
		expect(screen.getByRole("status").textContent).toContain(
			t("presentation", "mediaPauseUnsupported"),
		)
	})

	it("sends paused: false when a supported session connects outside Presentation Mode", () => {
		mockStatus = "connecting"
		const { rerender } = render(<TrackpadPage />)
		expect(mockSend).not.toHaveBeenCalled()

		mockStatus = "connected"
		act(() => {
			rerender(<TrackpadPage />)
		})

		expect(mockSend).toHaveBeenCalledWith({ type: "media", paused: false })
	})
})

function renderInput() {
	const { container } = render(<TrackpadPage />)
	const input = container.querySelector("input")
	if (!input) throw new Error("hidden input not found")
	return input
}

const toggleModifier = () => {
	const [modifierBtn] = screen.getAllByRole("button", {
		name: t("controlBar", "modifier"),
	})
	fireEvent.click(modifierBtn)
}

const pressEnter = (input: HTMLInputElement) =>
	fireEvent.keyDown(input, { key: "Enter" })

// Clearing the space sentinel is how a mobile Backspace shows up
const pressBackspace = (input: HTMLInputElement) =>
	fireEvent.change(input, { target: { value: "" } })

describe("on-screen keyboard Enter and Backspace", () => {
	beforeEach(() => {
		// Match an unnegotiated session so initial media-pause sync does not emit to mockSend.
		mockMediaPauseSupported = null
	})

	it.each([
		["enter", pressEnter],
		["backspace", pressBackspace],
	])("sends a plain %s without a modifier", (key, press) => {
		press(renderInput())

		expect(mockSend).toHaveBeenCalledExactlyOnceWith({ type: "key", key })
		expect(mockSendCombo).not.toHaveBeenCalled()
	})

	it.each([
		["enter", pressEnter],
		["backspace", pressBackspace],
	])("adds %s to the buffer while the modifier is active", (key, press) => {
		const input = renderInput()
		toggleModifier() // Active

		press(input)

		expect(mockSend).not.toHaveBeenCalled()
		expect(mockSendCombo).not.toHaveBeenCalled()

		toggleModifier() // Hold
		fireEvent.change(input, { target: { value: " a" } })

		expect(mockSendCombo).toHaveBeenCalledExactlyOnceWith([key, "a"])
	})

	it.each([
		["enter", pressEnter],
		["backspace", pressBackspace],
	])("sends %s as part of a held combo", (key, press) => {
		const input = renderInput()
		toggleModifier() // Active
		fireEvent.change(input, { target: { value: " a" } })
		toggleModifier() // Hold

		press(input)

		expect(mockSendCombo).toHaveBeenCalledExactlyOnceWith(["a", key])
		expect(mockSend).not.toHaveBeenCalled()
	})
})

describe("on-screen keyboard toggle", () => {
	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})

	it("does not refocus the input after the keyboard is toggled off", () => {
		vi.useFakeTimers()
		// Report a touch device so the toggle opens the keyboard
		vi.stubGlobal("ontouchstart", null)
		const input = renderInput()
		const [toggle] = screen.getAllByRole("button", {
			name: t("controlBar", "keyboard"),
		})

		fireEvent.click(toggle)
		act(() => {
			vi.advanceTimersByTime(50)
		})
		expect(document.activeElement).toBe(input)

		fireEvent.click(toggle)
		act(() => {
			vi.advanceTimersByTime(50)
		})
		expect(document.activeElement).not.toBe(input)
	})
})
