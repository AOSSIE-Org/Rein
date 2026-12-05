import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import type { InputConfig } from "../../types.ts"
import logger from "../../../utils/logger.ts"
import {
	loadServerConfig,
	saveServerConfig,
	type ServerConfig,
} from "../../../utils/configHelper.ts"
import {
	isDirectLoopbackRequest,
	isSameOriginLoopbackRequest,
	json,
	parseJsonBody,
	respondIfPayloadTooLarge,
	requireAuth,
	requireTokenAuth,
} from "../utils.ts"

interface ConfigUpdatePayload extends Partial<InputConfig> {
	framerate?: number | null
	streamQuality?: string
	frontendPort?: number
	uploadDir?: string
}

export interface ConfigHandlerDependencies {
	updateRuntimeConfig: (config: Partial<InputConfig>) => void
	restartServer: () => Promise<void>
}

export async function handleConfigUpdate(
	req: IncomingMessage,
	res: ServerResponse,
	dependencies: ConfigHandlerDependencies,
): Promise<void> {
	if (!requireAuth(req, res)) return

	let config: ConfigUpdatePayload
	try {
		config = await parseJsonBody<ConfigUpdatePayload>(req)
	} catch (err) {
		if (respondIfPayloadTooLarge(res, err)) return
		json(res, 400, { ok: false, error: "Invalid configuration request" })
		return
	}

	const { framerate, streamQuality, frontendPort, uploadDir, ...inputConfig } =
		config
	const currentConfig = loadServerConfig()
	const isLocalRequest = isDirectLoopbackRequest(req)
	const trimmedUploadDir = typeof uploadDir === "string" ? uploadDir.trim() : ""
	if (
		"uploadDir" in config &&
		(typeof uploadDir !== "string" ||
			trimmedUploadDir.length === 0 ||
			trimmedUploadDir.includes("\0"))
	) {
		json(res, 400, { ok: false, error: "Invalid shared directory" })
		return
	}
	const resolvedUploadDir =
		trimmedUploadDir && !trimmedUploadDir.includes("\0")
			? path.resolve(trimmedUploadDir)
			: null
	const currentUploadDir = currentConfig.uploadDir?.trim()
	const uploadDirChanged =
		resolvedUploadDir !== null &&
		(!currentUploadDir || path.resolve(currentUploadDir) !== resolvedUploadDir)

	if (uploadDirChanged) {
		if (!isLocalRequest) {
			json(res, 403, {
				ok: false,
				error: "Only a direct local request can change the shared directory",
			})
			return
		}
		if (!requireTokenAuth(req, res)) return
		if (!isSameOriginLoopbackRequest(req)) {
			json(res, 403, {
				ok: false,
				error:
					"A same-origin local request is required to change the shared directory",
			})
			return
		}
	}

	dependencies.updateRuntimeConfig(inputConfig)

	const persistedFields: Partial<ServerConfig> = {}
	if ("framerate" in config) persistedFields.framerate = framerate ?? null
	if (resolvedUploadDir && isLocalRequest) {
		persistedFields.uploadDir = resolvedUploadDir
	}
	if ("streamQuality" in config) {
		if (
			streamQuality === "performance" ||
			streamQuality === "intermediate" ||
			streamQuality === "quality"
		) {
			persistedFields.streamQuality = streamQuality
		}
	}

	const hasRestartRequiredChange =
		("framerate" in config &&
			(framerate ?? null) !== (currentConfig.framerate ?? null)) ||
		("streamQuality" in config &&
			streamQuality !== undefined &&
			streamQuality !== (currentConfig.streamQuality ?? "performance"))

	try {
		if (Object.keys(persistedFields).length > 0) {
			saveServerConfig(persistedFields)
		}
	} catch (err) {
		logger.error(`Failed to persist server configuration: ${String(err)}`)
		json(res, 400, { ok: false, error: "Failed to save configuration" })
		return
	}

	if (hasRestartRequiredChange) {
		try {
			await dependencies.restartServer()
		} catch (err) {
			logger.error(
				`Failed to restart server after config update: ${String(err)}`,
			)
			json(res, 500, { ok: false, error: "Failed to restart server" })
			return
		}
	}

	json(res, 200, { ok: true })
	void frontendPort
}
