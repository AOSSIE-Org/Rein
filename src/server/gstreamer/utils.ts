/**
 * Wayland D-Bus and PipeWire screen cast portal utilities.
 *
 * Implements the Desktop Portal ScreenCast specification via D-Bus
 * to request a PipeWire video stream node from the Wayland compositor.
 */

import logger from "../../utils/logger.ts"
import {
	PORTAL_REPLY_TIMEOUT_MS,
	PORTAL_REQUEST_TIMEOUT_MS,
} from "../constants.ts"
import { generateToken } from "../tokenStore.ts"
import type * as DBus from "dbus-next"
import type { Message } from "dbus-next"

declare module "dbus-next" {
	interface MessageBus {
		name: string | null
		on(event: "close", listener: () => void): this
	}
}

type SessionBus = ReturnType<typeof DBus.sessionBus>

const PORTAL_DEST = "org.freedesktop.portal.Desktop"
const PORTAL_PATH = "/org/freedesktop/portal/desktop"

/** dbus-next calls never settle once the connection is lost, so limit the wait. */
async function withReplyTimeout<T>(
	reply: Promise<T>,
	timeoutMs = PORTAL_REPLY_TIMEOUT_MS,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error("Wayland portal did not reply")),
			timeoutMs,
		)
	})
	try {
		return await Promise.race([reply, timeout])
	} finally {
		clearTimeout(timer)
	}
}

export class ImplementDbus {
	private sessionPath: string | null = null
	private restoreToken: string | null = null
	public dbusConnection: SessionBus | null = null
	private dbusModule: typeof import("dbus-next") | null = null
	public pipewireNodeId: number | null = null
	public onFailure?: (err: Error) => void
	private unwatchSession: (() => void) | null = null
	private closing: Promise<void> = Promise.resolve()

	public hasRestoreToken(): boolean {
		return this.restoreToken !== null
	}

	public dispose(): Promise<void> {
		this.onFailure = undefined
		this.closing = this.closing.then(() => this.closeSession())
		return this.closing
	}

	private async closeSession(): Promise<void> {
		this.unwatchSession?.()
		this.unwatchSession = null
		if (this.sessionPath && this.dbusConnection) {
			try {
				await withReplyTimeout(
					this.closePortalSession(this.dbusConnection, this.sessionPath),
				)
			} catch (err) {
				logger.warn(`Failed to close Wayland session: ${String(err)}`)
				// Without a token the connection closes too, which ends the session
				this.restoreToken = null
			}
		}
		this.sessionPath = null
		this.pipewireNodeId = null
		// The portal forgets the token when its connection closes
		if (!this.restoreToken) this.disconnect()
	}

	private async closePortalSession(
		connection: SessionBus,
		sessionPath: string,
	): Promise<void> {
		const sessionObj = await connection.getProxyObject(PORTAL_DEST, sessionPath)
		await sessionObj.getInterface("org.freedesktop.portal.Session").Close()
	}

	/** dbus-next does not report a clean disconnect, so ask before reusing one. */
	private async canReuseConnection(): Promise<boolean> {
		if (!this.restoreToken || !this.dbusConnection) return false
		try {
			await withReplyTimeout(
				this.dbusConnection.getProxyObject(PORTAL_DEST, PORTAL_PATH),
			)
			return true
		} catch (err) {
			logger.warn(`Reconnecting to the Wayland portal: ${String(err)}`)
			return false
		}
	}

	private disconnect(): void {
		if (!this.dbusConnection) return
		try {
			this.dbusConnection.disconnect()
		} catch {}
		this.dbusConnection = null
	}

	public async initializeDbus() {
		// The old session shares this state, so let it finish closing first
		await this.closing
		if (!(await this.canReuseConnection())) {
			this.restoreToken = null
			this.disconnect()
			await this.connect()
		}
		await this.negotiateScreenCastPortal()
	}

	private async connect(): Promise<void> {
		this.dbusModule = await import("dbus-next")
		const connection = this.dbusModule.sessionBus()
		this.dbusConnection = connection
		logger.info("D-Bus session bus initialized")

		const handleLoss = (err: Error) => {
			if (this.dbusConnection !== connection) return
			this.restoreToken = null
			this.onFailure?.(err)
		}

		connection.on("error", (err: Error) => {
			logger.error(`DBus error: ${err.stack}`)
			handleLoss(err)
		})

		connection.on("close", () => {
			logger.error("DBus connection closed")
			handleLoss(new Error("Wayland D-Bus connection closed"))
		})
	}

	private async requestPortal(
		requestPath: string,
		invoke: () => Promise<unknown>,
	): Promise<Record<string, DBus.Variant>> {
		const connection = this.dbusConnection
		if (!connection)
			throw new Error("Wayland D-Bus connection is not available")
		let handler: ((msg: Message) => void) | undefined
		let timeout: ReturnType<typeof setTimeout> | undefined
		try {
			const response = new Promise<Record<string, DBus.Variant>>(
				(resolve, reject) => {
					handler = (msg: Message) => {
						if (msg.path !== requestPath) return
						if (msg.interface !== "org.freedesktop.portal.Request") return
						if (msg.member !== "Response") return
						const [responseCode, results] = msg.body
						if (responseCode === 0) resolve(results)
						else if (responseCode === 1)
							reject(new Error("User cancelled the Wayland screen cast prompt"))
						else
							reject(
								new Error(
									`Portal request failed with response code: ${responseCode}`,
								),
							)
					}
					connection.on("message", handler)
					timeout = setTimeout(
						() => reject(new Error("Portal request timeout")),
						PORTAL_REQUEST_TIMEOUT_MS,
					)
				},
			)
			// Attach both rejection handlers before invoking a method that may respond immediately.
			const [results] = await Promise.all([
				response,
				Promise.resolve().then(invoke),
			])
			return results
		} finally {
			if (handler) connection.removeListener("message", handler)
			clearTimeout(timeout)
		}
	}
	private getDbusId(): string | null {
		if (!this.dbusConnection) return null
		const uniqueName: string = this.dbusConnection.name ?? ""
		// ":1.88" -> "1_88"
		return uniqueName.replace(":", "").replace(/\./g, "_")
	}

	private async negotiateScreenCastPortal(): Promise<void> {
		// Each token works only once
		const restoreToken = this.restoreToken
		this.restoreToken = null
		if (!this.dbusConnection || !this.dbusModule) return
		const { Variant } = this.dbusModule
		const obj = await withReplyTimeout(
			this.dbusConnection.getProxyObject(PORTAL_DEST, PORTAL_PATH),
			PORTAL_REQUEST_TIMEOUT_MS,
		)
		const screenCast = obj.getInterface("org.freedesktop.portal.ScreenCast")
		// 1. Create Session
		const token = generateToken().replaceAll("-", "_")
		const sessionResults = await this.requestPortal(
			`/org/freedesktop/portal/desktop/request/${this.getDbusId()}/rein_create_req_${token}`,
			() =>
				screenCast.CreateSession({
					session_handle_token: new Variant("s", `rein_session_${token}`),
					handle_token: new Variant("s", `rein_create_req_${token}`),
				}),
		)
		const sessionPath: string = sessionResults.session_handle.value
		this.sessionPath = sessionPath

		if (!this.sessionPath) {
			throw new Error(
				"Failed to obtain a valid Wayland ScreenCast session path",
			)
		}

		try {
			const sessionObj = await withReplyTimeout(
				this.dbusConnection.getProxyObject(PORTAL_DEST, this.sessionPath),
			)
			const sessionInterface = sessionObj.getInterface(
				"org.freedesktop.portal.Session",
			)
			const handleClosed = (results: unknown) => {
				if (this.sessionPath !== sessionPath) return
				// The user ended sharing, so the next start has to ask again
				this.restoreToken = null
				logger.warn(
					`Wayland session closed via portal: ${JSON.stringify(results)}`,
				)
				if (this.onFailure) {
					this.onFailure(
						new Error("Wayland screen cast session closed by portal"),
					)
				}
			}
			sessionInterface.on("Closed", handleClosed)
			this.unwatchSession = () =>
				sessionInterface.removeListener("Closed", handleClosed)
		} catch (err) {
			logger.error(
				`Failed to listen to Wayland session Closed signal: ${err instanceof Error ? err.message : String(err)}`,
			)
		}

		// 2. Select Sources
		let supportsEmbeddedCursor = false
		let supportsRestore = false
		try {
			const propInterface = obj.getInterface("org.freedesktop.DBus.Properties")
			if (propInterface && typeof propInterface.Get === "function") {
				const modesVariant = await withReplyTimeout<DBus.Variant>(
					propInterface.Get(
						"org.freedesktop.portal.ScreenCast",
						"AvailableCursorModes",
					),
				)
				const modes = Number(modesVariant?.value ?? 0)
				// Bit 2 indicates embedded cursor mode (1: hidden, 2: embedded, 4: metadata)
				supportsEmbeddedCursor = (modes & 2) !== 0
				const versionVariant = await withReplyTimeout<DBus.Variant>(
					propInterface.Get("org.freedesktop.portal.ScreenCast", "version"),
				)
				// persist_mode and restore_token were added in version 4
				supportsRestore = Number(versionVariant?.value ?? 0) >= 4
			}
		} catch (err) {
			logger.warn(
				`Failed to query Wayland ScreenCast properties: ${err instanceof Error ? err.message : String(err)}`,
			)
		}

		const selectToken = "rein_select_req"
		const requestSelectSources = this.requestPortal.bind(
			this,
			`/org/freedesktop/portal/desktop/request/${this.getDbusId()}/${selectToken}`,
		)
		const selectOptions: Record<string, unknown> = {
			multiple: new this.dbusModule.Variant("b", false),
			types: new this.dbusModule.Variant("u", 1),
			handle_token: new this.dbusModule.Variant("s", selectToken),
		}
		if (supportsEmbeddedCursor) {
			selectOptions.cursor_mode = new this.dbusModule.Variant("u", 2)
		}
		if (supportsRestore) {
			selectOptions.persist_mode = new this.dbusModule.Variant("u", 1)
			if (restoreToken) {
				selectOptions.restore_token = new this.dbusModule.Variant(
					"s",
					restoreToken,
				)
			}
		}
		await requestSelectSources(() =>
			screenCast.SelectSources(this.sessionPath, selectOptions),
		)

		// 3. Start Session
		const startToken = "rein_start_req"
		const startResults = await this.requestPortal(
			`/org/freedesktop/portal/desktop/request/${this.getDbusId()}/${startToken}`,
			() =>
				screenCast.Start(this.sessionPath, "", {
					handle_token: new Variant("s", startToken),
				}),
		)

		const streamsVariant = startResults.streams
		if (streamsVariant?.value && streamsVariant?.value.length > 0) {
			this.pipewireNodeId = streamsVariant.value[0][0]
			this.restoreToken = startResults.restore_token?.value ?? null
			logger.info(
				`Wayland Portal negotiated. PipeWire Node: ${this.pipewireNodeId}`,
			)
		} else {
			throw new Error("No screen cast streams returned by the Wayland portal.")
		}
	}
}
