import type { IncomingMessage, ServerResponse } from "node:http"
import {
	loadServerConfig,
	saveServerConfig,
	type ServerConfig,
	validateUploadDir,
} from "../../../utils/configHelper.ts"
import logger from "../../../utils/logger.ts"
import type { InputConfig } from "../../types.ts"
import {
	json,
	parseJsonBody,
	requireAuth,
	respondIfPayloadTooLarge,
} from "../utils.ts"
import type { WebRTCManager } from "../webRTC.ts"

export interface ConfigHandlerDeps {
	getWebrtcManager: () => Pick<WebRTCManager, "updateConfig"> | null
	restartServer: () => Promise<void>
}

interface ConfigPostPayload extends Partial<InputConfig> {
	framerate?: number | null
	streamQuality?: string
	frontendPort?: number
	uploadDir?: unknown
}

export function handleGetConfig(
	req: IncomingMessage,
	res: ServerResponse,
): void {
	if (!requireAuth(req, res)) return
	const { framerate, streamQuality, frontendPort, uploadDir } =
		loadServerConfig()
	json(res, 200, {
		ok: true,
		config: {
			framerate: framerate ?? null,
			streamQuality: streamQuality ?? "performance",
			frontendPort: frontendPort ?? null,
			uploadDir: uploadDir ?? null,
		},
	})
}

export function handlePostConfig(
	req: IncomingMessage,
	res: ServerResponse,
	deps: ConfigHandlerDeps,
): void {
	if (!requireAuth(req, res)) return
	parseJsonBody<ConfigPostPayload>(req)
		.then(async (config) => {
			const {
				framerate,
				streamQuality,
				frontendPort: _frontendPort,
				uploadDir,
				...inputConfig
			} = config

			const currentCfg = loadServerConfig()
			const gstFields: Partial<ServerConfig> = {}

			// Validate uploadDir before mutating runtime or persisted config
			if ("uploadDir" in config && uploadDir !== undefined) {
				if (uploadDir === null) {
					if (currentCfg.uploadDir !== undefined) {
						gstFields.uploadDir = undefined
					}
				} else if (typeof uploadDir !== "string") {
					json(res, 400, {
						ok: false,
						error: "Upload directory must be a string or null",
					})
					return
				} else {
					const trimmedDir = uploadDir.trim()
					if (trimmedDir === "") {
						if (currentCfg.uploadDir !== undefined) {
							gstFields.uploadDir = undefined
						}
					} else {
						const validation = validateUploadDir(trimmedDir)
						if (!validation.ok) {
							json(res, 400, { ok: false, error: validation.error })
							return
						}
						gstFields.uploadDir = validation.resolved
					}
				}
			}

			deps.getWebrtcManager()?.updateConfig(inputConfig)

			if ("framerate" in config) gstFields.framerate = framerate ?? null
			if ("streamQuality" in config) {
				const q = streamQuality
				if (q === "performance" || q === "intermediate" || q === "quality") {
					gstFields.streamQuality = q
				}
			}

			const hasGstChange =
				("framerate" in config &&
					(framerate ?? null) !== (currentCfg.framerate ?? null)) ||
				("streamQuality" in config &&
					streamQuality !== undefined &&
					streamQuality !== (currentCfg.streamQuality ?? "performance"))

			if (Object.keys(gstFields).length > 0) {
				saveServerConfig(gstFields)
				if (hasGstChange) {
					try {
						await deps.restartServer()
						json(res, 200, { ok: true })
						return
					} catch (err) {
						logger.error(`Failed to restart server after config update: ${err}`)
						json(res, 500, {
							ok: false,
							error: `Failed to restart server: ${String(err)}`,
						})
						return
					}
				}
			}
			json(res, 200, { ok: true })
		})
		.catch((err) => {
			if (respondIfPayloadTooLarge(res, err)) return
			json(res, 400, { ok: false, error: String(err) })
		})
}
