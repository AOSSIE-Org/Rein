import os from "node:os"
import { loadServerConfig } from "./configHelper.ts"

const VIRTUAL_NAME_RE =
	/virtualbox|vmware|vmnet|vboxnet|veth|hyper-v|docker|virbr|tap|tun|wsl|loopback adapter/i
const PHYSICAL_NAME_RE = /wi-fi|wifi|wlan|ethernet|en\d|eth\d/i
const VIRTUAL_SUBNET_PREFIXES = ["192.168.56.", "192.168.99.", "10.0.2."]

export function getLanIp(): string {
	const ifaces = os.networkInterfaces()
	let bestAddress: string | null = null
	let bestScore = -Infinity

	for (const [name, list] of Object.entries(ifaces)) {
		if (!list) continue
		for (const iface of list) {
			if (iface.family !== "IPv4" || iface.internal) continue

			let score = 0
			if (VIRTUAL_NAME_RE.test(name)) score -= 100
			if (PHYSICAL_NAME_RE.test(name)) score += 20
			if (VIRTUAL_SUBNET_PREFIXES.some((p) => iface.address.startsWith(p)))
				score -= 50
			const [a, b] = iface.address.split(".").map(Number)
			if (a === 10) score += 10
			if (a === 172 && b >= 16 && b <= 31) score += 10
			if (a === 192 && b === 168) score += 10

			if (bestAddress === null || score > bestScore) {
				bestAddress = iface.address
				bestScore = score
			}
		}
	}

	return bestAddress ?? "127.0.0.1"
}

export function isLoopbackAddress(addr?: string | null): boolean {
	if (!addr) return false
	return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"
}

export function getAuthHeaders(authToken?: string): Record<string, string> {
	if (!authToken) return {}
	return { Authorization: `Bearer ${authToken}` }
}

/**
 * Hostnames (no port) that legitimately identify this host: loopback, every
 * local network-interface address, and any configured address/host. Used to
 * reject a spoofed/rebound `Host` header before it reaches a route handler.
 */
function getAllowedHostnames(): Set<string> {
	const names = new Set<string>(["localhost", "127.0.0.1", "::1", "[::1]"])

	// The machine's own hostname, so opening Rein by machine name (not just
	// localhost/IP) still passes the Host check.
	try {
		names.add(os.hostname().toLowerCase())
	} catch {}

	const ifaces = os.networkInterfaces()
	for (const list of Object.values(ifaces)) {
		if (!list) continue
		for (const iface of list) {
			names.add(iface.address.toLowerCase())
			// IPv6 appears bracketed in a Host/Origin header, e.g. [fe80::1]:3000
			if (iface.family === "IPv6") names.add(`[${iface.address.toLowerCase()}]`)
		}
	}

	try {
		const cfg = loadServerConfig()
		if (cfg.address) names.add(cfg.address.toLowerCase())
		if (cfg.host && cfg.host !== "0.0.0.0") names.add(cfg.host.toLowerCase())
	} catch {}

	return names
}

/** Strips the `:port` (handles bracketed IPv6) from a Host/Origin host and lowercases it. */
function hostnameOf(hostOrAuthority: string): string {
	const h = hostOrAuthority.trim().toLowerCase()
	if (h.startsWith("[")) {
		const end = h.indexOf("]")
		return end === -1 ? h : h.slice(0, end + 1)
	}
	const colon = h.indexOf(":")
	return colon === -1 ? h : h.slice(0, colon)
}

/**
 * True when the request's `Host` header names this machine. Blocks DNS-rebinding:
 * an attacker domain pointed at 127.0.0.1 still arrives with its own Host, which
 * is not in the allowlist.
 */
export function isAllowedHost(hostHeader?: string | null): boolean {
	if (!hostHeader) return false
	return getAllowedHostnames().has(hostnameOf(hostHeader))
}

/**
 * True when the browser `Origin` matches the request's own `Host` (same-origin),
 * and that Host is one of ours. Blocks CSRF: a cross-site page's Origin never
 * matches, so its blind no-cors POSTs are rejected. A request with no Origin
 * (non-browser client) is allowed here — those still require a valid token.
 */
export function isSameOrigin(
	originHeader: string | null | undefined,
	hostHeader?: string | null,
): boolean {
	if (!originHeader) return true
	if (originHeader === "null") return false // opaque origin (file://, sandboxed iframe)
	let originUrl: URL
	try {
		originUrl = new URL(originHeader)
	} catch {
		return false
	}
	// URL parsing drops the scheme's default port from the Origin (http://localhost
	// has no :80), while a Host header keeps it. Strip the matching default port
	// from Host so equivalent authorities compare equal; a differing port still fails.
	const originAuthority = originUrl.host.toLowerCase()
	const defaultPort = originUrl.protocol === "https:" ? ":443" : ":80"
	let host = (hostHeader ?? "").trim().toLowerCase()
	if (host.endsWith(defaultPort)) host = host.slice(0, -defaultPort.length)
	return originAuthority === host && isAllowedHost(hostHeader)
}
