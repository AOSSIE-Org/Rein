import { getLocalStorageItem } from "./safeLocalStorage"

/** Token this client was paired with: `?token=` in the URL, else the saved one. */
export function getClientAuthToken(): string | null {
	if (typeof window === "undefined") return null
	return (
		new URLSearchParams(window.location.search).get("token") ||
		getLocalStorageItem("rein_auth_token")
	)
}

/** Adds `token` to the query string, for requests that cannot send headers. */
export function withAuthToken(url: string, authToken?: string | null): string {
	if (!authToken) return url
	const sep = url.includes("?") ? "&" : "?"
	return `${url}${sep}token=${encodeURIComponent(authToken)}`
}
