// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import type React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	FileShareProvider,
	useFileShare,
	type DirectoryItem,
} from "@/contexts/FileShareContext"

class MockEventSource {
	onmessage: ((ev: MessageEvent) => void) | null = null
	onerror: (() => void) | null = null
	close = vi.fn()
}

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

function makeResponse(
	currentPath: string,
	items: DirectoryItem[] = [],
	ok = true,
	status = 200,
): Response {
	return {
		ok,
		status,
		json: async () => ({
			currentPath,
			parentPath: currentPath === "/A" ? "/" : "/A",
			items,
		}),
	} as Response
}

const wrapper = ({ children }: { children: React.ReactNode }) => (
	<FileShareProvider>{children}</FileShareProvider>
)

describe("FileShareContext", () => {
	beforeEach(() => {
		vi.stubGlobal("EventSource", MockEventSource)
	})

	afterEach(() => {
		cleanup()
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	it("preserves pending navigation when changing sortBy or sortOrder", async () => {
		const fetchMock = vi.fn<typeof fetch>()
		vi.stubGlobal("fetch", fetchMock)

		fetchMock.mockResolvedValueOnce(makeResponse("/A"))
		const { result } = renderHook(() => useFileShare(), { wrapper })

		await act(async () => {
			await result.current.fetchDirectory("/A")
		})
		expect(result.current.currentPath).toBe("/A")

		const navDeferred = deferred<Response>()
		const sortByDeferred = deferred<Response>()
		const sortOrderDeferred = deferred<Response>()
		fetchMock
			.mockReturnValueOnce(navDeferred.promise)
			.mockReturnValueOnce(sortByDeferred.promise)
			.mockReturnValueOnce(sortOrderDeferred.promise)

		act(() => {
			void result.current.fetchDirectory("/A/B")
		})

		act(() => {
			result.current.setSortBy("name")
		})
		act(() => {
			result.current.setSortOrder("asc")
		})

		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			expect.stringContaining("path=%2FA%2FB"),
			expect.any(Object),
		)
		expect(fetchMock).toHaveBeenNthCalledWith(
			3,
			expect.stringMatching(/path=%2FA%2FB.*sortBy=name.*sortOrder=desc/),
			expect.any(Object),
		)
		expect(fetchMock).toHaveBeenNthCalledWith(
			4,
			expect.stringMatching(/path=%2FA%2FB.*sortBy=name.*sortOrder=asc/),
			expect.any(Object),
		)

		// Older navigation response resolves after sort requests; must be ignored
		await act(async () => {
			navDeferred.resolve(makeResponse("/A/B-stale"))
			await Promise.resolve()
		})
		expect(result.current.currentPath).toBe("/A")

		await act(async () => {
			sortOrderDeferred.resolve(makeResponse("/A/B"))
			await Promise.resolve()
		})
		expect(result.current.currentPath).toBe("/A/B")
		expect(result.current.sortBy).toBe("name")
		expect(result.current.sortOrder).toBe("asc")
	})

	it("preserves pending navigation to Shared Root when changing sort", async () => {
		const fetchMock = vi.fn<typeof fetch>()
		vi.stubGlobal("fetch", fetchMock)

		fetchMock.mockResolvedValueOnce(makeResponse("/A/B"))
		const { result } = renderHook(() => useFileShare(), { wrapper })

		await act(async () => {
			await result.current.fetchDirectory("/A/B")
		})
		expect(result.current.currentPath).toBe("/A/B")

		const rootDeferred = deferred<Response>()
		const sortDeferred = deferred<Response>()
		fetchMock
			.mockReturnValueOnce(rootDeferred.promise)
			.mockReturnValueOnce(sortDeferred.promise)

		act(() => {
			void result.current.fetchDirectory("")
		})
		act(() => {
			result.current.setSortBy("size")
		})

		const thirdUrl = String(fetchMock.mock.calls[2]?.[0])
		expect(thirdUrl).not.toContain("path=")
		expect(thirdUrl).toContain("sortBy=size")

		await act(async () => {
			sortDeferred.resolve(makeResponse("/"))
			await Promise.resolve()
		})
		expect(result.current.currentPath).toBe("/")
	})

	it("restores last successfully applied sort when latest sort request fails", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {})
		const fetchMock = vi.fn<typeof fetch>()
		vi.stubGlobal("fetch", fetchMock)

		fetchMock.mockResolvedValueOnce(makeResponse("/A"))
		const { result } = renderHook(() => useFileShare(), { wrapper })

		await act(async () => {
			await result.current.fetchDirectory("/A")
		})
		expect(result.current.sortBy).toBe("modifiedAt")
		expect(result.current.sortOrder).toBe("desc")

		fetchMock.mockResolvedValueOnce(makeResponse("/A", [], false, 500))
		await act(async () => {
			result.current.setSortBy("name")
			await Promise.resolve()
		})

		expect(result.current.sortBy).toBe("modifiedAt")
		expect(result.current.sortOrder).toBe("desc")

		fetchMock.mockRejectedValueOnce(new Error("network down"))
		await act(async () => {
			result.current.setSortOrder("asc")
			await Promise.resolve()
		})

		expect(result.current.sortBy).toBe("modifiedAt")
		expect(result.current.sortOrder).toBe("desc")
		expect(consoleSpy).toHaveBeenCalled()
	})

	it("does not allow an older failed sort request to undo a newer successful sort", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {})
		const fetchMock = vi.fn<typeof fetch>()
		vi.stubGlobal("fetch", fetchMock)

		fetchMock.mockResolvedValueOnce(makeResponse("/A"))
		const { result } = renderHook(() => useFileShare(), { wrapper })

		await act(async () => {
			await result.current.fetchDirectory("/A")
		})

		const slowFailDeferred = deferred<Response>()
		const fastSuccessDeferred = deferred<Response>()
		fetchMock
			.mockReturnValueOnce(slowFailDeferred.promise)
			.mockReturnValueOnce(fastSuccessDeferred.promise)

		act(() => {
			result.current.setSortBy("name")
		})
		act(() => {
			result.current.setSortOrder("asc")
		})

		await act(async () => {
			fastSuccessDeferred.resolve(makeResponse("/A"))
			await Promise.resolve()
		})
		expect(result.current.sortBy).toBe("name")
		expect(result.current.sortOrder).toBe("asc")

		await act(async () => {
			slowFailDeferred.reject(new Error("stale failure"))
			await Promise.resolve()
		})
		expect(result.current.sortBy).toBe("name")
		expect(result.current.sortOrder).toBe("asc")
		expect(consoleSpy).toHaveBeenCalled()
	})
})
