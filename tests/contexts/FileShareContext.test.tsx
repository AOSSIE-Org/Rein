// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import type React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	type DirectoryItem,
	FileShareProvider,
	useFileShare,
} from "@/contexts/FileShareContext"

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
	status = 200,
): Response {
	return Response.json(
		{
			currentPath,
			parentPath: currentPath === "/A" ? "/" : "/A",
			items,
		},
		{ status },
	)
}

class MockEventSource {
	static instances: MockEventSource[] = []
	static readonly CONNECTING = 0
	static readonly OPEN = 1
	static readonly CLOSED = 2

	readyState = MockEventSource.OPEN
	onmessage: ((ev: MessageEvent) => void) | null = null
	onerror: ((ev: Event) => void) | null = null
	close = vi.fn(() => {
		this.readyState = MockEventSource.CLOSED
	})

	constructor(public url: string) {
		MockEventSource.instances.push(this)
	}
}

class MockXMLHttpRequest {
	static instances: MockXMLHttpRequest[] = []

	status = 200
	responseText = ""
	method = ""
	url = ""
	headers: Record<string, string> = {}
	upload = {
		onprogress: null as
			| ((ev: {
					lengthComputable: boolean
					loaded: number
					total: number
			  }) => void)
			| null,
	}
	onload: (() => void) | null = null
	onerror: (() => void) | null = null
	onabort: (() => void) | null = null
	aborted = false

	constructor() {
		MockXMLHttpRequest.instances.push(this)
	}

	open(method: string, url: string) {
		this.method = method
		this.url = url
	}

	setRequestHeader(name: string, value: string) {
		this.headers[name] = value
	}

	send(_body: unknown) {}

	abort() {
		this.aborted = true
		this.onabort?.()
	}
}

function createWrapper() {
	return ({ children }: { children: React.ReactNode }) => (
		<FileShareProvider>{children}</FileShareProvider>
	)
}

function mockBrowseResponse(path = "/shared") {
	return {
		ok: true,
		status: 200,
		json: async () => ({
			currentPath: path,
			parentPath: null,
			items: [],
		}),
	} as Response
}

describe("FileShareContext", () => {
	beforeEach(() => {
		MockEventSource.instances = []
		MockXMLHttpRequest.instances = []
		vi.stubGlobal("EventSource", MockEventSource)
		vi.stubGlobal("XMLHttpRequest", MockXMLHttpRequest)
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(() => Promise.resolve(mockBrowseResponse())),
		)
	})

	afterEach(() => {
		cleanup()
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	it("preserves pending navigation when changing sortBy or sortOrder", async () => {
		const fetchMock = vi.fn<typeof fetch>()
		vi.stubGlobal("fetch", fetchMock)

		fetchMock.mockResolvedValueOnce(makeResponse("/A"))
		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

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
		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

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
		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		await act(async () => {
			await result.current.fetchDirectory("/A")
		})
		expect(result.current.sortBy).toBe("modifiedAt")
		expect(result.current.sortOrder).toBe("desc")

		fetchMock.mockResolvedValueOnce(makeResponse("/A", [], 500))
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
		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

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
		expect(consoleSpy).not.toHaveBeenCalled()
	})

	it("avoids duplicate browse fetches on upload when SSE is open", async () => {
		const fetchMock = vi.mocked(globalThis.fetch)
		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		await act(async () => {
			result.current.setOverlayOpen(true)
		})
		expect(fetchMock).toHaveBeenCalledTimes(1)
		fetchMock.mockClear()

		let uploadPromise!: Promise<string>
		await act(async () => {
			uploadPromise = result.current.uploadFile(
				new File(["hello"], "hello.txt", { type: "text/plain" }),
			)
		})

		const es = MockEventSource.instances[0]
		const xhr = MockXMLHttpRequest.instances[0]

		await act(async () => {
			es.onmessage?.(
				new MessageEvent("message", {
					data: JSON.stringify({
						type: "incoming-file",
						fileId: "f1",
						name: "hello.txt",
					}),
				}),
			)
		})
		expect(fetchMock).toHaveBeenCalledTimes(1)

		await act(async () => {
			xhr.status = 200
			xhr.responseText = JSON.stringify({ ok: true, fileId: "f1" })
			xhr.onload?.()
			await uploadPromise
		})

		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("falls back to fetching the directory on upload when SSE is not open", async () => {
		const fetchMock = vi.mocked(globalThis.fetch)
		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		await act(async () => {
			result.current.setOverlayOpen(true)
		})
		fetchMock.mockClear()

		MockEventSource.instances[0].readyState = MockEventSource.CLOSED

		let uploadPromise!: Promise<string>
		await act(async () => {
			uploadPromise = result.current.uploadFile(
				new File(["hello"], "fallback.txt", { type: "text/plain" }),
			)
		})

		const xhr = MockXMLHttpRequest.instances[0]
		await act(async () => {
			xhr.status = 200
			xhr.responseText = JSON.stringify({ ok: true, fileId: "f2" })
			xhr.onload?.()
			await uploadPromise
		})

		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("skips uploadProgress updates when the rounded percentage has not changed", async () => {
		const progressRefs: Array<Record<string, number>> = []
		const { result } = renderHook(
			() => {
				const ctx = useFileShare()
				progressRefs.push(ctx.uploadProgress)
				return ctx
			},
			{ wrapper: createWrapper() },
		)

		let uploadPromise!: Promise<string>
		await act(async () => {
			uploadPromise = result.current.uploadFile(
				new File(["data"], "big.bin", { type: "application/octet-stream" }),
			)
		})

		const xhr = MockXMLHttpRequest.instances[0]

		await act(async () => {
			xhr.upload.onprogress?.({
				lengthComputable: true,
				loaded: 100,
				total: 1000,
			})
		})
		const afterTenPct = result.current.uploadProgress
		const ctxAtTenPct = result.current
		const rendersAtTenPct = progressRefs.length

		await act(async () => {
			xhr.upload.onprogress?.({
				lengthComputable: true,
				loaded: 103,
				total: 1000,
			})
		})

		expect(result.current.uploadProgress).toBe(afterTenPct)
		expect(result.current).toBe(ctxAtTenPct)
		expect(progressRefs.length).toBe(rendersAtTenPct)

		await act(async () => {
			xhr.upload.onprogress?.({
				lengthComputable: true,
				loaded: 200,
				total: 1000,
			})
		})

		expect(Object.values(result.current.uploadProgress)).toEqual([20])

		await act(async () => {
			xhr.status = 200
			xhr.responseText = JSON.stringify({ ok: true, fileId: "f3" })
			xhr.onload?.()
			await uploadPromise
		})
	})

	it("assigns distinct tempIds to concurrent uploads started within the same millisecond", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000)

		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		let p1!: Promise<string>
		let p2!: Promise<string>
		await act(async () => {
			p1 = result.current.uploadFile(new File(["a"], "a.txt"))
			p2 = result.current.uploadFile(new File(["b"], "b.txt"))
		})

		const keys = Object.keys(result.current.uploadProgress)
		expect(keys).toHaveLength(2)
		expect(new Set(keys).size).toBe(2)

		await act(async () => {
			MockXMLHttpRequest.instances[0].status = 200
			MockXMLHttpRequest.instances[0].responseText = JSON.stringify({
				fileId: "id-1",
			})
			MockXMLHttpRequest.instances[0].onload?.()
			await p1
		})

		expect(Object.keys(result.current.uploadProgress)).toHaveLength(1)

		await act(async () => {
			MockXMLHttpRequest.instances[1].status = 200
			MockXMLHttpRequest.instances[1].responseText = JSON.stringify({
				fileId: "id-2",
			})
			MockXMLHttpRequest.instances[1].onload?.()
			await p2
		})

		expect(result.current.uploadProgress).toEqual({})
	})

	it("aborts in-flight XHR uploads on unmount and handles xhr.onabort cleanly", async () => {
		const { result, unmount } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		let uploadPromise!: Promise<string>
		await act(async () => {
			uploadPromise = result.current.uploadFile(new File(["x"], "x.txt"))
		})

		const xhr = MockXMLHttpRequest.instances[0]
		const rejection = expect(uploadPromise).rejects.toThrow("Upload aborted")

		unmount()

		expect(xhr.aborted).toBe(true)
		await rejection
	})

	it("aborts superseded fetchDirectory requests without logging AbortError", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
		const signals: AbortSignal[] = []
		let resolveSecond!: (res: Response) => void

		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
				if (init?.signal) signals.push(init.signal)
				if (signals.length === 1) {
					return new Promise<Response>((_resolve, reject) => {
						init?.signal?.addEventListener("abort", () => {
							reject(new DOMException("Aborted", "AbortError"))
						})
					})
				}
				return new Promise<Response>((resolve) => {
					resolveSecond = resolve
				})
			}),
		)

		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		let firstFetch!: Promise<void>
		let secondFetch!: Promise<void>
		await act(async () => {
			firstFetch = result.current.fetchDirectory("/folder-a")
			secondFetch = result.current.fetchDirectory("/folder-b")
		})

		expect(signals[0].aborted).toBe(true)
		expect(signals[1].aborted).toBe(false)

		await act(async () => {
			await firstFetch
			resolveSecond(mockBrowseResponse("/folder-b"))
			await secondFetch
		})

		expect(result.current.currentPath).toBe("/folder-b")
		expect(result.current.isLoadingDir).toBe(false)
		expect(errorSpy).not.toHaveBeenCalled()
	})

	it("throws an error from deleteFile when the server responds with an error status", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 404,
				json: async () => ({ error: "File not found" }),
			} as Response),
		)

		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		await expect(result.current.deleteFile("missing-id")).rejects.toThrow(
			"Delete failed: File not found",
		)
	})

	it("refreshes directoryItems and clears selectedItem on file-deleted SSE when overlay is open", async () => {
		const fetchMock = vi.fn<typeof fetch>()
		vi.stubGlobal("fetch", fetchMock)

		const item: DirectoryItem = {
			name: "gone.txt",
			path: "/uploads/uuid-1/gone.txt",
			isDir: false,
			size: 5,
			mimeType: "text/plain",
			modifiedAt: 1000,
		}
		fetchMock
			.mockResolvedValueOnce(makeResponse("/uploads", [item]))
			.mockResolvedValueOnce(makeResponse("/uploads", []))

		const { result } = renderHook(() => useFileShare(), {
			wrapper: createWrapper(),
		})

		await act(async () => {
			result.current.setOverlayOpen(true)
			await Promise.resolve()
		})
		expect(result.current.directoryItems).toEqual([item])

		act(() => {
			result.current.setSelectedItem(item)
		})
		expect(result.current.selectedItem).toEqual(item)

		const es = MockEventSource.instances.at(-1)
		expect(es).toBeDefined()
		await act(async () => {
			es?.onmessage?.(
				new MessageEvent("message", {
					data: JSON.stringify({ type: "file-deleted", fileId: "uuid-1" }),
				}),
			)
			await Promise.resolve()
		})

		expect(result.current.directoryItems).toEqual([])
		expect(result.current.selectedItem).toBeNull()
	})
})
