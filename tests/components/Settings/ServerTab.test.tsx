// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ServerTab } from "@/components/Settings/ServerTab"

describe("ServerTab shared directory", () => {
	const fetchMock = vi.fn()

	beforeEach(() => {
		fetchMock.mockReset()
		fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
			Promise.resolve({
				json: () =>
					Promise.resolve(
						init?.method === "POST"
							? { ok: true }
							: { ok: true, config: { uploadDir: "/srv/shared" } },
					),
			}),
		)
		vi.stubGlobal("fetch", fetchMock)
	})

	afterEach(() => {
		cleanup()
		vi.unstubAllGlobals()
	})

	async function renderLoaded(): Promise<HTMLInputElement> {
		render(<ServerTab ip="127.0.0.1" setIp={vi.fn()} authToken="token" />)
		const input = screen.getByLabelText<HTMLInputElement>(
			"Shared Download & Upload Directory",
		)
		await waitFor(() => expect(input.value).toBe("/srv/shared"))
		return input
	}

	async function saveAndGetBody(): Promise<Record<string, unknown>> {
		fireEvent.click(screen.getByRole("button"))
		const findPost = () =>
			fetchMock.mock.calls.find(([, init]) => init?.method === "POST")
		await waitFor(() => expect(findPost()).toBeDefined())
		return JSON.parse(String(findPost()?.[1]?.body)) as Record<string, unknown>
	}

	it("sends an empty uploadDir when the field is cleared", async () => {
		const input = await renderLoaded()
		fireEvent.change(input, { target: { value: "" } })
		expect(await saveAndGetBody()).toMatchObject({ uploadDir: "" })
	})

	it("leaves uploadDir out when only another setting changed", async () => {
		await renderLoaded()
		fireEvent.click(screen.getByDisplayValue("intermediate"))
		const body = await saveAndGetBody()
		expect(body.streamQuality).toBe("intermediate")
		expect(body).not.toHaveProperty("uploadDir")
	})
})
