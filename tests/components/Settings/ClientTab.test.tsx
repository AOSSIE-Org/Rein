// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const sendClientInputConfigMock = vi.fn().mockResolvedValue(undefined)

vi.mock("@/utils/clientConfig", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/utils/clientConfig")>()
	return {
		...actual,
		sendClientInputConfig: sendClientInputConfigMock,
	}
})

vi.mock("@/components/Gamepad/GamepadLayoutSettings", () => ({
	GamepadLayoutSettings: () => <div data-testid="gamepad-layout-settings" />,
}))

vi.mock("@/components/ThemePicker/ThemePicker", () => ({
	default: () => <div data-testid="theme-picker" />,
	THEME_LIST: [{ value: "dracula", label: "Dracula" }],
}))

const { ClientTab } = await import("@/components/Settings/ClientTab")
const { readClientInputConfig } = await import("@/utils/clientConfig")

describe("ClientTab mouse acceleration settings", () => {
	const store = new Map<string, string>()
	let rejectStorageWrites = false

	beforeEach(() => {
		vi.useFakeTimers()
		store.clear()
		rejectStorageWrites = false
		sendClientInputConfigMock.mockClear()
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => {
					if (rejectStorageWrites) throw new Error("Storage write rejected")
					store.set(k, v)
				},
			},
		})
	})

	afterEach(() => {
		cleanup()
		vi.useRealTimers()
	})

	it("defaults acceleration toggle to checked and strength slider to 50% enabled", () => {
		render(<ClientTab authToken="tok" />)

		const toggle = screen.getByLabelText(/Mouse Acceleration/i)
		const slider = screen.getByLabelText(/Acceleration Strength/i)

		expect((toggle as HTMLInputElement).checked).toBe(true)
		expect((slider as HTMLInputElement).disabled).toBe(false)
		expect((slider as HTMLInputElement).value).toBe("0.5")
		expect(screen.getByText("50%")).toBeTruthy()
	})

	it("initializes unchecked and disables slider while keeping saved strength when disabled", () => {
		store.set("rein_acceleration", "false")
		store.set("rein_acceleration_strength", "0.8")

		render(<ClientTab authToken="tok" />)

		const toggle = screen.getByLabelText(/Mouse Acceleration/i)
		const slider = screen.getByLabelText(/Acceleration Strength/i)

		expect((toggle as HTMLInputElement).checked).toBe(false)
		expect((slider as HTMLInputElement).disabled).toBe(true)
		expect((slider as HTMLInputElement).value).toBe("0.8")
		expect(screen.getByText("80%")).toBeTruthy()
		expect(screen.getByText("Linear 1:1 cursor movement")).toBeTruthy()
	})

	it("persists slider changes locally without broadcasting to other sessions", () => {
		render(<ClientTab authToken="tok" />)

		const slider = screen.getByLabelText(/Acceleration Strength/i)
		fireEvent.change(slider, { target: { value: "0.9" } })

		expect(store.get("rein_acceleration_strength")).toBe("0.9")
		expect(screen.getByText("90%")).toBeTruthy()

		vi.advanceTimersByTime(300)

		expect(sendClientInputConfigMock).not.toHaveBeenCalled()
	})

	it("keeps the displayed acceleration settings unchanged when storage writes fail", () => {
		render(<ClientTab authToken="tok" />)

		rejectStorageWrites = true
		const toggle = screen.getByLabelText(/Mouse Acceleration/i)
		const slider = screen.getByLabelText(/Acceleration Strength/i)

		fireEvent.click(toggle)
		fireEvent.change(slider, { target: { value: "0.9" } })

		expect((toggle as HTMLInputElement).checked).toBe(true)
		expect((slider as HTMLInputElement).value).toBe("0.5")
		expect(screen.getByText("50%")).toBeTruthy()
		expect(readClientInputConfig()).toMatchObject({
			acceleration: true,
			accelerationStrength: 0.5,
		})
	})

	it("preserves customized strength when toggling acceleration off and back on without broadcasting", () => {
		render(<ClientTab authToken="tok" />)

		const toggle = screen.getByLabelText(/Mouse Acceleration/i)
		const slider = screen.getByLabelText(/Acceleration Strength/i)

		fireEvent.change(slider, { target: { value: "0.8" } })
		fireEvent.click(toggle)

		expect((slider as HTMLInputElement).disabled).toBe(true)
		expect(store.get("rein_acceleration")).toBe("false")
		expect(store.get("rein_acceleration_strength")).toBe("0.8")

		fireEvent.click(toggle)

		expect((slider as HTMLInputElement).disabled).toBe(false)
		expect((slider as HTMLInputElement).value).toBe("0.8")
		expect(screen.getByText("80%")).toBeTruthy()

		vi.advanceTimersByTime(300)

		expect(sendClientInputConfigMock).not.toHaveBeenCalled()
	})

	it("omits device-local acceleration settings when sending sensitivity or invert scroll", () => {
		store.set("rein_acceleration", "false")
		store.set("rein_acceleration_strength", "0.9")

		render(<ClientTab authToken="tok" />)

		const sensitivitySlider = screen.getByLabelText(/Mouse Sensitivity/i)
		fireEvent.change(sensitivitySlider, { target: { value: "2.5" } })

		vi.advanceTimersByTime(300)

		expect(sendClientInputConfigMock).toHaveBeenCalledTimes(1)
		expect(sendClientInputConfigMock).toHaveBeenCalledWith("tok", {
			sensitivity: 2.5,
			invertScroll: false,
		})
	})
})
