import { describe, expect, it } from "vitest"
import { domEventToKey } from "@/hooks/useMouseInput"

const keyEvent = (code: string, key: string) => ({ code, key }) as KeyboardEvent

describe("domEventToKey", () => {
	// German layout: the ISO key types "<" (">" with Shift). It must be sent as
	// its own key, not as the "<" / ">" that the host maps to the comma and
	// period keys.
	it("sends the ISO 102nd key by its physical code", () => {
		expect(domEventToKey(keyEvent("IntlBackslash", "<"))).toBe("intlbackslash")
		expect(domEventToKey(keyEvent("IntlBackslash", ">"))).toBe("intlbackslash")
		// UK layout types "\" on this key; the host must not get the Backslash key.
		expect(domEventToKey(keyEvent("IntlBackslash", "\\"))).toBe("intlbackslash")
	})

	it("still maps the comma and backslash keys", () => {
		expect(domEventToKey(keyEvent("Comma", ","))).toBe(",")
		expect(domEventToKey(keyEvent("Backslash", "\\"))).toBe("\\")
	})
})
