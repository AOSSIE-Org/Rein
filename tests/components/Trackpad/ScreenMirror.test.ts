// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import React from "react"
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { ScreenMirror } from "../../../src/components/Trackpad/ScreenMirror.tsx"

function createMockTrack(index: number): MediaStreamTrack {
	const target = new EventTarget()
	const noop = () => {}
	return {
		contentHint: "",
		enabled: true,
		id: `mock-video-track-${index}`,
		kind: "video",
		label: `Mock Video Track ${index}`,
		muted: false,
		onended: null,
		onmute: null,
		onunmute: null,
		readyState: "live",
		applyConstraints: () => Promise.resolve(),
		clone: () => createMockTrack(index),
		getCapabilities: () => ({}),
		getConstraints: () => ({}),
		getSettings: () => ({}),
		stop: noop,
		addEventListener: target.addEventListener.bind(target),
		removeEventListener: target.removeEventListener.bind(target),
		dispatchEvent: target.dispatchEvent.bind(target),
	}
}

function createMockStream(trackCount = 1): MediaStream {
	const target = new EventTarget()
	const tracks: MediaStreamTrack[] = Array.from(
		{ length: trackCount },
		(_item, index) => createMockTrack(index),
	)
	return {
		active: trackCount > 0,
		id: "mock-media-stream",
		onaddtrack: null,
		onremovetrack: null,
		addTrack: (track: MediaStreamTrack) => {
			tracks.push(track)
		},
		clone: () => createMockStream(tracks.length),
		getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
		getTrackById: (id: string) => tracks.find((t) => t.id === id) ?? null,
		getTracks: () => tracks,
		getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
		removeTrack: (track: MediaStreamTrack) => {
			const idx = tracks.indexOf(track)
			if (idx >= 0) tracks.splice(idx, 1)
		},
		addEventListener: target.addEventListener.bind(target),
		removeEventListener: target.removeEventListener.bind(target),
		dispatchEvent: target.dispatchEvent.bind(target),
	}
}

describe("ScreenMirror pause behavior", () => {
	let playSpy: ReturnType<typeof vi.spyOn>
	let pauseSpy: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		playSpy = vi
			.spyOn(HTMLMediaElement.prototype, "play")
			.mockResolvedValue(undefined)
		pauseSpy = vi
			.spyOn(HTMLMediaElement.prototype, "pause")
			.mockImplementation(() => {})
	})

	afterEach(() => {
		cleanup()
		vi.restoreAllMocks()
	})

	it("pauses video and does not call play when mounted with paused=true", () => {
		const stream = createMockStream(1)
		render(
			React.createElement(ScreenMirror, {
				scrollMode: false,
				isTracking: false,
				handlers: {},
				videoStream: stream,
				trackActive: true,
				connecting: false,
				status: "connected",
				paused: true,
			}),
		)

		expect(pauseSpy).toHaveBeenCalled()
		expect(playSpy).not.toHaveBeenCalled()
	})

	it("suppresses forcePlay on pause and stalled events while paused=true", () => {
		const stream = createMockStream(1)
		const { container } = render(
			React.createElement(ScreenMirror, {
				scrollMode: false,
				isTracking: false,
				handlers: {},
				videoStream: stream,
				trackActive: true,
				connecting: false,
				status: "connected",
				paused: true,
			}),
		)

		const video = container.querySelector("video")
		expect(video).not.toBeNull()
		if (!video) return

		Object.defineProperty(video, "paused", { value: true, configurable: true })
		playSpy.mockClear()

		fireEvent(video, new Event("pause"))
		fireEvent(video, new Event("stalled"))

		expect(playSpy).not.toHaveBeenCalled()
	})

	it("does not unmute or resume playback on interaction while paused=true", () => {
		const stream = createMockStream(1)
		const { container } = render(
			React.createElement(ScreenMirror, {
				scrollMode: false,
				isTracking: false,
				handlers: {},
				videoStream: stream,
				trackActive: true,
				connecting: false,
				status: "connected",
				paused: true,
				muted: false,
			}),
		)

		const section = container.querySelector("section")
		const video = container.querySelector("video")
		expect(section).not.toBeNull()
		expect(video).not.toBeNull()
		if (!section || !video) return

		playSpy.mockClear()
		fireEvent.pointerDown(section)
		fireEvent.touchStart(section)

		expect(video.muted).toBe(true)
		expect(playSpy).not.toHaveBeenCalled()
	})

	it.each([false, true])(
		"pauses when toggled to paused=true and resumes when toggled back to paused=false (muted=%s)",
		(audioMuted) => {
			const stream = createMockStream(1)
			const baseProps = {
				scrollMode: false,
				isTracking: false,
				handlers: {},
				videoStream: stream,
				trackActive: true,
				connecting: false,
				status: "connected" as const,
				muted: audioMuted,
			}

			const { container, rerender } = render(
				React.createElement(ScreenMirror, { ...baseProps, paused: false }),
			)
			const video = container.querySelector("video")
			expect(video).not.toBeNull()
			if (!video) return

			expect(playSpy).toHaveBeenCalled()
			expect(video.muted).toBe(audioMuted)

			pauseSpy.mockClear()
			playSpy.mockClear()

			rerender(
				React.createElement(ScreenMirror, { ...baseProps, paused: true }),
			)
			expect(pauseSpy).toHaveBeenCalledTimes(1)
			expect(playSpy).not.toHaveBeenCalled()
			expect(video.muted).toBe(true)

			pauseSpy.mockClear()
			playSpy.mockClear()

			rerender(
				React.createElement(ScreenMirror, { ...baseProps, paused: false }),
			)
			expect(playSpy).toHaveBeenCalledTimes(1)
			expect(video.muted).toBe(audioMuted)
		},
	)

	it("restarts playback via forcePlay on pause event when paused=false", () => {
		const stream = createMockStream(1)
		const { container } = render(
			React.createElement(ScreenMirror, {
				scrollMode: false,
				isTracking: false,
				handlers: {},
				videoStream: stream,
				trackActive: true,
				connecting: false,
				status: "connected",
				paused: false,
			}),
		)

		const video = container.querySelector("video")
		expect(video).not.toBeNull()
		if (!video) return

		Object.defineProperty(video, "paused", { value: true, configurable: true })
		playSpy.mockClear()

		fireEvent(video, new Event("pause"))
		expect(playSpy).toHaveBeenCalledTimes(1)
	})
})

describe("ScreenMirror retry visibility", () => {
	const baseProps = {
		scrollMode: false,
		isTracking: false,
		handlers: {},
		videoStream: null,
		trackActive: false,
		connecting: false,
		status: "connected" as const,
	}

	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(() => {
		cleanup()
		vi.useRealTimers()
	})

	it("calls onRetryNow once and disables the button during the feedback window", () => {
		const onRetryNow = vi.fn()
		const { getByRole, queryByText } = render(
			React.createElement(ScreenMirror, {
				...baseProps,
				retryAttempt: 1,
				nextRetryAt: Date.now() + 2000,
				onRetryNow,
			}),
		)

		const button = getByRole("button", { name: "Retry now" })
		fireEvent.click(button)
		fireEvent.click(button)

		expect(onRetryNow).toHaveBeenCalledTimes(1)
		expect(button.hasAttribute("disabled")).toBe(true)
		expect(queryByText("Reconnecting…")).toBeNull()

		act(() => {
			vi.advanceTimersByTime(450)
		})
		expect(button.hasAttribute("disabled")).toBe(false)
	})

	it("disables the button instead of flashing 0s when the countdown expires", () => {
		const onRetryNow = vi.fn()
		const { getByRole, getByText, queryByText } = render(
			React.createElement(ScreenMirror, {
				...baseProps,
				retryAttempt: 1,
				nextRetryAt: Date.now() + 1000,
				onRetryNow,
			}),
		)

		expect(getByText("Retrying in 1s")).toBeTruthy()
		expect(
			getByRole("button", { name: "Retry now" }).hasAttribute("disabled"),
		).toBe(false)

		act(() => {
			vi.advanceTimersByTime(1000)
		})

		expect(queryByText("Retrying in 0s")).toBeNull()
		expect(queryByText("Reconnecting…")).toBeNull()
		expect(
			getByRole("button", { name: "Retry now" }).hasAttribute("disabled"),
		).toBe(true)
	})

	it("keeps the button disabled briefly when the next attempt fails immediately", () => {
		const onRetryNow = vi.fn()
		const { getByRole, getByText, rerender } = render(
			React.createElement(ScreenMirror, {
				...baseProps,
				retryAttempt: 1,
				nextRetryAt: Date.now() + 1000,
				onRetryNow,
			}),
		)

		rerender(
			React.createElement(ScreenMirror, {
				...baseProps,
				retryAttempt: 1,
				nextRetryAt: null,
				onRetryNow,
			}),
		)
		expect(
			getByRole("button", { name: "Retry now" }).hasAttribute("disabled"),
		).toBe(true)

		act(() => {
			vi.advanceTimersByTime(10)
		})
		rerender(
			React.createElement(ScreenMirror, {
				...baseProps,
				retryAttempt: 2,
				nextRetryAt: Date.now() + 4000,
				onRetryNow,
			}),
		)
		expect(
			getByRole("button", { name: "Retry now" }).hasAttribute("disabled"),
		).toBe(true)

		act(() => {
			vi.advanceTimersByTime(450)
		})
		expect(
			getByRole("button", { name: "Retry now" }).hasAttribute("disabled"),
		).toBe(false)
		expect(getByText("Retrying in 4s")).toBeTruthy()
	})

	it("keeps the retry button visible and disabled past 450ms after Retry now while connecting", () => {
		const onRetryNow = vi.fn()
		const { getByRole, queryByRole, rerender } = render(
			React.createElement(ScreenMirror, {
				...baseProps,
				connecting: true,
				retryAttempt: 1,
				nextRetryAt: Date.now() + 2000,
				onRetryNow,
			}),
		)

		fireEvent.click(getByRole("button", { name: "Retry now" }))

		rerender(
			React.createElement(ScreenMirror, {
				...baseProps,
				connecting: true,
				retryAttempt: 0,
				nextRetryAt: null,
				onRetryNow,
			}),
		)

		act(() => {
			vi.advanceTimersByTime(450)
		})

		expect(
			getByRole("button", { name: "Retry now" }).hasAttribute("disabled"),
		).toBe(true)

		rerender(
			React.createElement(ScreenMirror, {
				...baseProps,
				connecting: false,
				retryAttempt: 0,
				nextRetryAt: null,
				onRetryNow,
			}),
		)

		expect(queryByRole("button", { name: "Retry now" })).toBeNull()
	})

	it("allows keyboard Enter and Space presses on Retry now without section preventDefault", () => {
		const { getByRole } = render(
			React.createElement(ScreenMirror, {
				...baseProps,
				retryAttempt: 1,
				nextRetryAt: Date.now() + 2000,
				onRetryNow: vi.fn(),
			}),
		)

		const button = getByRole("button", { name: "Retry now" })
		for (const key of ["Enter", " "]) {
			const event = new KeyboardEvent("keydown", {
				key,
				bubbles: true,
				cancelable: true,
			})
			button.dispatchEvent(event)
			expect(event.defaultPrevented).toBe(false)
		}
	})
})
