// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Route } from "../../src/routes/trackpad"

const mocks = vi.hoisted(() => ({
	send: vi.fn(),
	sendCombo: vi.fn(),
	toggleModifier: () => {},
}))

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => options,
}))
vi.mock("@/hooks/useRemoteConnection", () => ({
	useRemoteConnection: () => ({
		status: "connected",
		send: mocks.send,
		sendCombo: mocks.sendCombo,
	}),
}))
vi.mock("@/hooks/useWebRtcStream", () => ({ useWebRtcStream: () => ({}) }))
vi.mock("@/hooks/useKeepAwake", () => ({ useKeepAwake: () => {} }))
vi.mock("@/components/Trackpad/ScreenMirror", () => ({
	ScreenMirror: () => null,
}))
vi.mock("@/components/Trackpad/TouchArea", () => ({ TouchArea: () => null }))
vi.mock("@/components/Trackpad/ExtraKeys", () => ({ ExtraKeys: () => null }))
vi.mock("@/components/Trackpad/ControlBar", () => ({
	ControlBar: (props: { onModifierToggle: () => void }) => {
		mocks.toggleModifier = props.onModifierToggle
		return null
	},
}))

const TrackpadPage = (Route as unknown as { component: ComponentType })
	.component

function renderInput() {
	const { container } = render(<TrackpadPage />)
	const input = container.querySelector("input")
	if (!input) throw new Error("hidden input not found")
	return input
}

const toggleModifier = () => act(() => mocks.toggleModifier())

const pressEnter = (input: HTMLInputElement) =>
	fireEvent.keyDown(input, { key: "Enter" })

// Clearing the space sentinel is how a mobile Backspace shows up
const pressBackspace = (input: HTMLInputElement) =>
	fireEvent.change(input, { target: { value: "" } })

describe("on-screen keyboard Enter and Backspace", () => {
	beforeEach(() => vi.clearAllMocks())
	afterEach(cleanup)

	it.each([
		["enter", pressEnter],
		["backspace", pressBackspace],
	])("sends a plain %s without a modifier", (key, press) => {
		press(renderInput())

		expect(mocks.send).toHaveBeenCalledExactlyOnceWith({ type: "key", key })
		expect(mocks.sendCombo).not.toHaveBeenCalled()
	})

	it.each([
		["enter", pressEnter],
		["backspace", pressBackspace],
	])("adds %s to the buffer while the modifier is active", (key, press) => {
		const input = renderInput()
		toggleModifier() // Active

		press(input)

		expect(mocks.send).not.toHaveBeenCalled()
		expect(mocks.sendCombo).not.toHaveBeenCalled()

		toggleModifier() // Hold
		fireEvent.change(input, { target: { value: " a" } })

		expect(mocks.sendCombo).toHaveBeenCalledExactlyOnceWith([key, "a"])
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

		expect(mocks.sendCombo).toHaveBeenCalledExactlyOnceWith(["a", key])
		expect(mocks.send).not.toHaveBeenCalled()
	})
})
