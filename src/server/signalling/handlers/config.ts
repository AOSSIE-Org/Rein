import type { IncomingMessage, ServerResponse } from "node:http"
import fs from "node:fs"
import path from "node:path"
import type { InputConfig } from "../../types.ts"
import logger from "../../../utils/logger.ts"
import {
	loadServerConfig,
	saveServerConfig,
	type ServerConfig,
	withServerConfigLock,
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

	const {
		framerate,
		streamQuality,
		frontendPort,
		uploadDir,
		sensitivity,
		invertScroll,
		acceleration,
		screenWidth,
		screenHeight,
	} = config
	const inputConfig: Partial<InputConfig> = {}
	if ("sensitivity" in config) {
		if (
			typeof sensitivity !== "number" ||
			!Number.isFinite(sensitivity) ||
			sensitivity < 0.1 ||
			sensitivity > 6
		) {
			json(res, 400, { ok: false, error: "Invalid sensitivity" })
			return
		}
		inputConfig.sensitivity = sensitivity
	}
	if ("invertScroll" in config) {
		if (typeof invertScroll !== "boolean") {
			json(res, 400, { ok: false, error: "Invalid scroll setting" })
			return
		}
		inputConfig.invertScroll = invertScroll
	}
	if ("acceleration" in config) {
		if (typeof acceleration !== "boolean") {
			json(res, 400, { ok: false, error: "Invalid acceleration setting" })
			return
		}
		inputConfig.acceleration = acceleration
	}
	for (const [key, value] of [
		["screenWidth", screenWidth],
		["screenHeight", screenHeight],
	] as const) {
		if (key in config) {
			if (
				typeof value !== "number" ||
				!Number.isInteger(value) ||
				value < 1 ||
				value > 32768
			) {
				json(res, 400, { ok: false, error: `Invalid ${key}` })
				return
			}
			inputConfig[key] = value
		}
	}
	const currentConfig = loadServerConfig()
	const isLocalRequest = isDirectLoopbackRequest(req)
	const trimmedUploadDir = typeof uploadDir === "string" ? uploadDir.trim() : ""
	const emptyUnconfiguredUploadDir =
		uploadDir === "" && !currentConfig.uploadDir?.trim()
	if (
		"uploadDir" in config &&
		!emptyUnconfiguredUploadDir &&
		(typeof uploadDir !== "string" ||
			trimmedUploadDir.length === 0 ||
			trimmedUploadDir.includes("\0"))
	) {
		json(res, 400, { ok: false, error: "Invalid shared directory" })
		return
	}
	if (
		"framerate" in config &&
		framerate !== undefined &&
		framerate !== null &&
		![24, 30, 60, 120].includes(framerate) &&
		framerate !== currentConfig.framerate
	) {
		json(res, 400, { ok: false, error: "Invalid framerate" })
		return
	}
	const resolvedUploadDir =
		trimmedUploadDir && !emptyUnconfiguredUploadDir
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
	if (uploadDirChanged && resolvedUploadDir) {
		try {
			await fs.promises.mkdir(resolvedUploadDir, { recursive: true })
			const directoryStat = await fs.promises.stat(resolvedUploadDir)
			if (!directoryStat.isDirectory()) throw new Error("Not a directory")
			await fs.promises.access(
				resolvedUploadDir,
				fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
			)
		} catch {
			json(res, 400, { ok: false, error: "Shared directory is unavailable" })
			return
		}
	}

	const persistedFields: Partial<ServerConfig> = {}
	if ("framerate" in config) persistedFields.framerate = framerate ?? null
	if (resolvedUploadDir && isLocalRequest && uploadDirChanged) {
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

	let hasRestartRequiredChange = false
	try {
		await withServerConfigLock(() => {
			const refreshedConfig = loadServerConfig()
			hasRestartRequiredChange =
				("framerate" in config &&
					(framerate ?? null) !== (refreshedConfig.framerate ?? null)) ||
				("streamQuality" in persistedFields &&
					persistedFields.streamQuality !==
						(refreshedConfig.streamQuality ?? "performance"))
			if (Object.keys(persistedFields).length > 0) {
				saveServerConfig(persistedFields)
			}
		})
	} catch (err) {
		logger.error(`Failed to persist server configuration: ${String(err)}`)
		json(res, 400, { ok: false, error: "Failed to save configuration" })
		return
	}

	dependencies.updateRuntimeConfig(inputConfig)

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
