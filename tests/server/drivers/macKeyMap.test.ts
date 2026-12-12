import { describe, expect, it } from "vitest"
import { MAC_KEY_MAP } from "@/server/drivers/keyMap"

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]
const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("")

describe("macOS key mapping", () => {
	// Combos (e.g. Cmd+0) only use MAC_KEY_MAP; an unmapped key is dropped.
	it.each([...DIGITS, ...LETTERS])("maps %s", (key) => {
		expect(MAC_KEY_MAP[key]).toBeDefined()
	})

	it("uses kVK_ANSI_0 for 0", () => {
		expect(MAC_KEY_MAP["0"]).toBe(0x1d)
	})
})
