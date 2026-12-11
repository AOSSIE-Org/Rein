import { beforeEach, describe, expect, it } from "vitest"
import { getSystemClipboard, setSystemClipboard } from "@/server/clipboard.ts"

// These run the real PowerShell clipboard commands and only restore plain
// text, so they would wipe an image on the developer's clipboard. They run
// only on Windows and only when opted in with REIN_CLIPBOARD_TESTS=1.
describe.runIf(
	process.platform === "win32" && process.env.REIN_CLIPBOARD_TESTS === "1",
)(
	"Windows clipboard",
	() => {
		// The restore is registered only after the read succeeds, and each
		// test restores its own value, never a previous test's.
		beforeEach(async () => {
			const saved = await getSystemClipboard()
			return () => setSystemClipboard(saved)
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
