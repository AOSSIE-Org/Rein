import { describe, expect, it } from "vitest"
import {
	isAndroidChromium,
	snapshotPickedFile,
} from "@/utils/pickedFileSnapshot"

describe("isAndroidChromium", () => {
	it("matches Android Chrome, Edge, WebView, and Samsung Internet", () => {
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (Linux; Android 15; 23090RA98G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
			),
		).toBe(true)
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36 EdgA/159.0.0.0",
			),
		).toBe(true)
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.0.0 Mobile Safari/537.36; wv",
			),
		).toBe(true)
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
			),
		).toBe(true)
	})

	it("skips non-Android browsers and non-Chromium Android browsers", () => {
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
			),
		).toBe(false)
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (Android 15; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0",
			),
		).toBe(false)
		expect(
			isAndroidChromium(
				"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0.0.0 Mobile/15E148 Safari/604.1",
			),
		).toBe(false)
	})
})

describe("snapshotPickedFile", () => {
	it("copies bytes and preserves file metadata", async () => {
		const file = new File(["photo bytes"], "screenshot.jpg", {
			type: "image/jpeg",
			lastModified: 1_700_000_000_000,
		})

		const snapshot = await snapshotPickedFile(file)

		expect(snapshot).not.toBe(file)
		expect(snapshot.name).toBe(file.name)
		expect(snapshot.type).toBe(file.type)
		expect(snapshot.lastModified).toBe(file.lastModified)
		expect(await snapshot.text()).toBe("photo bytes")
	})

	it("falls back to arrayBuffer when streaming is unavailable", async () => {
		const file = new File(["fallback bytes"], "document.pdf", {
			type: "application/pdf",
			lastModified: 1_700_000_000_001,
		})
		Object.defineProperty(file, "stream", {
			value: undefined,
			configurable: true,
		})

		const snapshot = await snapshotPickedFile(file)

		expect(snapshot.name).toBe("document.pdf")
		expect(snapshot.type).toBe("application/pdf")
		expect(snapshot.lastModified).toBe(1_700_000_000_001)
		expect(await snapshot.text()).toBe("fallback bytes")
	})
})
