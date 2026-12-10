import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { getSystemClipboard, setSystemClipboard } from "./clipboard.ts"

// These run the real PowerShell clipboard commands and only restore plain
// text, so they would wipe an image on the developer's clipboard. They run
// only on Windows and only when opted in with REIN_CLIPBOARD_TESTS=1.
describe.runIf(
	process.platform === "win32" && process.env.REIN_CLIPBOARD_TESTS === "1",
)(
	"Windows clipboard",
	() => {
		// Reset per test: if the read fails, there is nothing to restore, and
		// a previous test's value must not be written back.
		let saved: string | null = null

		beforeEach(async () => {
			saved = null
			saved = await getSystemClipboard()
		})

		afterEach(async () => {
			if (saved !== null) await setSystemClipboard(saved)
		})

		it("round-trips non-ASCII text", async () => {
			await setSystemClipboard("héllo ✓ 日本")
			expect(await getSystemClipboard()).toBe("héllo ✓ 日本")
		})

		it("clears the clipboard for empty text instead of failing", async () => {
			await setSystemClipboard("stale host text")
			// A phone with an empty or image-only clipboard sends text: "".
			await setSystemClipboard("")
			expect(await getSystemClipboard()).toBe("")
		})
	},
	30_000,
)
