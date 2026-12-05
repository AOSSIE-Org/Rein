import { describe, expect, it } from "vitest"
import { inputDiagnosticEvent } from "@/server/signalling/handlers/sessionStore.ts"

describe("inputDiagnosticEvent", () => {
	it("sends nothing when input is healthy", () => {
		expect(
			inputDiagnosticEvent({ inputError: null, inputWarnings: [] }),
		).toBeNull()
	})

	it("sends permission problems as a non-fatal warning", () => {
		const warnings = [{ capability: "input" as const, message: "denied" }]

		expect(
			inputDiagnosticEvent({ inputError: "denied", inputWarnings: warnings }),
		).toEqual({ type: "warning", warnings })
	})

	it("keeps driver failures without warnings as errors", () => {
		expect(inputDiagnosticEvent({ inputError: "no uinput" })).toEqual({
			type: "error",
			errorType: "Input Driver Error",
			message: "no uinput",
		})
	})
})
