// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import React from "react"
import { render, fireEvent, cleanup } from "@testing-library/react"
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

	it("keeps paused overlay pointer-events-none so gesture overlay receives touch and mouse events", () => {
		const stream = createMockStream(1)
		const onTouchStart = vi.fn()
		const onTouchMove = vi.fn()
		const onTouchEnd = vi.fn()
		const onMouseClick = vi.fn()

		const { container, getByText } = render(
			React.createElement(ScreenMirror, {
				scrollMode: false,
				isTracking: false,
				handlers: {
					onTouchStart,
					onTouchMove,
					onTouchEnd,
				},
				videoStream: stream,
				trackActive: true,
				connecting: false,
				status: "connected",
				paused: true,
				onMouseClick,
			}),
		)

		const pausedOverlay = getByText("Screen mirror is disabled").parentElement
		expect(pausedOverlay).not.toBeNull()
		expect(pausedOverlay?.className).toContain("pointer-events-none")

		const gestureOverlay = container.querySelector("div.z-10")
		expect(gestureOverlay).not.toBeNull()
		if (!gestureOverlay) return

		fireEvent.touchStart(gestureOverlay)
		fireEvent.touchMove(gestureOverlay)
		fireEvent.touchEnd(gestureOverlay)
		expect(onTouchStart).toHaveBeenCalledTimes(1)
		expect(onTouchMove).toHaveBeenCalledTimes(1)
		expect(onTouchEnd).toHaveBeenCalledTimes(1)

		fireEvent.pointerDown(gestureOverlay, { pointerType: "touch" })
		fireEvent.click(gestureOverlay)
		expect(onMouseClick).not.toHaveBeenCalled()

		fireEvent.pointerDown(gestureOverlay, { pointerType: "mouse" })
		fireEvent.click(gestureOverlay)
		expect(onMouseClick).toHaveBeenCalledTimes(1)
	})
})
