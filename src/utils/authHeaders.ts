export function getAuthHeaders(authToken?: string): Record<string, string> {
	if (!authToken) return {}
	return { Authorization: `Bearer ${authToken}` }
}
