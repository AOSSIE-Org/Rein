// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockSend = vi.fn()
const mockUseWebRtcStream = vi.fn()
let mockMediaPauseSupported: boolean | null = true

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (opts: { component: unknown }) => opts,
}))

vi.mock("@/hooks/useRemoteConnection", () => ({
	useRemoteConnection: () => ({ status: "connected", send: mockSend }),
}))

vi.mock("@/hooks/useWebRtcStream", () => ({
	useWebRtcStream: (options: unknown) => {
		mockUseWebRtcStream(options)
		return {
			trackActive: false,
			videoStream: null,
			error: null,
			errorHandle: null,
			connecting: false,
			reconnect: vi.fn(),
			mediaPauseSupported: mockMediaPauseSupported,
		}
	},
}))

vi.mock("@/components/Trackpad/ScreenMirror", () => ({
	ScreenMirror: () => <div />,
}))

const { Route } = await import("@/routes/gamepad")
const GamepadPage = (Route as unknown as { component: ComponentType }).component

const mediaMessages = () =>
	mockSend.mock.calls
		.map(([message]) => message)
		.filter((message) => message.type === "media")

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	)
	mockMediaPauseSupported = true
	vi.clearAllMocks()
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

describe("GamepadPage media pause", () => {
	it("pauses media from the first offer when the mirror is hidden", () => {
		localStorage.setItem("rein_mirror_paused", "true")
		render(<GamepadPage />)

		expect(mockUseWebRtcStream).toHaveBeenCalledWith(
			expect.objectContaining({ mediaPaused: true }),
		)
		expect(mediaMessages()).toEqual([{ type: "media", paused: true }])
	})

	it("tells the host when the setting changes in another tab", () => {
		render(<GamepadPage />)

		act(() => {
			window.dispatchEvent(
				new StorageEvent("storage", {
					key: "rein_mirror_paused",
					newValue: "true",
				}),
			)
		})

		expect(mediaMessages()).toEqual([
			{ type: "media", paused: false },
			{ type: "media", paused: true },
		])
	})

	it("stays quiet for a host without media pause support", () => {
		mockMediaPauseSupported = false
		render(<GamepadPage />)

		expect(mediaMessages()).toEqual([])
	})
})
