import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { getSystemClipboard, setSystemClipboard } from "./clipboard.ts"

// These run the real PowerShell clipboard commands, so they only apply on a
// Windows host. The user's clipboard text is restored after each test.
describe.runIf(process.platform === "win32")(
	"Windows clipboard",
	() => {
		let saved = ""

		beforeEach(async () => {
			saved = await getSystemClipboard()
		})

		afterEach(async () => {
			await setSystemClipboard(saved)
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
