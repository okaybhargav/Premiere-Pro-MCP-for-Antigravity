"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Adobe Premiere Pro internal ticks per second (exact constant used by Premiere Time objects).
 */
const TICKS_PER_SECOND = 254016000000;

/**
 * Default installation paths for Adobe Premiere Pro CC 2019 (v13.x) on Windows.
 */
const PREMIERE_2019_ROOT = "C:\\Program Files\\Adobe\\Adobe Premiere Pro CC 2019";
const PREMIERE_2019_EXE = path.join(PREMIERE_2019_ROOT, "Adobe Premiere Pro.exe");
const PREMIERE_2019_SEQ_PRESETS_DIR = path.join(PREMIERE_2019_ROOT, "Settings", "SequencePresets");
const PREMIERE_2019_EXPORT_PRESETS_DIR = path.join(PREMIERE_2019_ROOT, "MediaIO", "systempresets");

const AME_2019_ROOT = "C:\\Program Files\\Adobe\\Adobe Media Encoder CC 2019";
const AME_2019_EXE = path.join(AME_2019_ROOT, "Adobe Media Encoder.exe");

/**
 * Strictly whitelisted ExtendScript host actions.
 * Arbitrary code execution or evalScript pass-through is forbidden.
 */
const ALLOWED_HOST_ACTIONS = new Set([
  "ping",
  "get_project_info",
  "get_active_sequence",
  "get_sequence_settings",
  "list_sequences",
  "list_project_items",
  "save_project",
  "create_sequence_from_preset",
  "import_media",
  "search_project_media",
  "get_selected_project_items",
  "get_selected_timeline_clips",
  "get_track_information",
  "get_clip_information",
  "place_media_on_timeline",
  "move_clip",
  "trim_clip",
  "split_clip_at_time",
  "remove_clip",
  "set_clip_enabled",
  "list_clip_components",
  "list_component_properties",
  "read_clip_properties",
  "set_supported_clip_property",
  "set_motion_position",
  "set_motion_scale",
  "set_motion_rotation",
  "set_opacity",
  "set_supported_blend_mode",
  "list_supported_keyframe_properties",
  "get_property_keyframes",
  "add_property_keyframe",
  "update_property_keyframe",
  "remove_property_keyframe",
  "set_keyframe_interpolation",
  "get_export_capabilities",
  "validate_export_in_host",
  "export_active_sequence",
  "get_export_status",
  "cancel_export"
]);

/**
 * Supported media file extensions for import into Premiere Pro 2019.
 */
const SUPPORTED_MEDIA_EXTENSIONS = new Set([
  // Video
  ".mp4", ".mov", ".mxf", ".avi", ".mkv", ".wmv", ".m4v", ".mpg", ".mpeg",
  ".mts", ".m2ts", ".ts", ".flv", ".f4v", ".3gp", ".r3d", ".braw", ".cine", ".dv",
  // Audio
  ".wav", ".mp3", ".aac", ".m4a", ".aif", ".aiff", ".flac", ".ogg", ".wma", ".bwf",
  // Image / Graphics
  ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".gif", ".psd", ".ai", ".eps",
  ".tga", ".dpx", ".exr", ".jp2",
  // Captions / Interchange / Templates
  ".srt", ".xml", ".aaf", ".edl", ".mogrt", ".prproj"
]);

/**
 * Supported Sequence Preset aliases mapped to verified Premiere Pro CC 2019 .sqpreset files.
 */
const SEQUENCE_PRESET_ALIASES = {
  "1080p23.976": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p24.sqpreset"),
  "1080p24": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p24.sqpreset"),
  "1080p25": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p25.sqpreset"),
  "1080p29.97": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p30.sqpreset"),
  "1080p30": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p30.sqpreset"),
  "1080p50": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p50.sqpreset"),
  "1080p60": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "1080p", "AVCHD 1080p60.sqpreset"),
  "720p24": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "720p", "AVCHD 720p24.sqpreset"),
  "720p25": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "720p", "AVCHD 720p25.sqpreset"),
  "720p30": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "720p", "AVCHD 720p30.sqpreset"),
  "720p60": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "AVCHD", "720p", "AVCHD 720p60.sqpreset"),
  "dslr_1080p24": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "Digital SLR", "1080p", "DSLR 1080p24.sqpreset"),
  "dslr_1080p25": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "Digital SLR", "1080p", "DSLR 1080p25.sqpreset"),
  "dslr_1080p30": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "Digital SLR", "1080p", "DSLR 1080p30.sqpreset"),
  "4k_uhd_23.976": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "DNxHR", "UHD 23.976", "DNxHR HQ UHD 23.976.sqpreset"),
  "4k_uhd_24": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "DNxHR", "UHD 24", "DNxHR HQ UHD 24.sqpreset"),
  "4k_uhd_25": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "DNxHR", "UHD 25", "DNxHR HQ UHD 25.sqpreset"),
  "4k_uhd_29.97": path.join(PREMIERE_2019_SEQ_PRESETS_DIR, "DNxHR", "UHD 29.97", "DNxHR HQ UHD 29.97.sqpreset")
};

/**
 * Supported Export Preset aliases mapped to verified Premiere Pro CC 2019 .epr files.
 */
const EXPORT_PRESET_ALIASES = {
  "h264_match_high": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "00 - Match Source - High bitrate.epr"),
  "h264_match_medium": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "00 - Match Source - Medium bitrate.epr"),
  "h264_1080p": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "High Quality 1080 HD.epr"),
  "h264_720p": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "High Quality 720 HD.epr"),
  "h264_4k": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "High Quality 2160 4K.epr"),
  "youtube_1080p": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "YouTube 1080p HD.epr"),
  "youtube_720p": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "YouTube 720p HD.epr"),
  "youtube_4k": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "4E49434B_48323634", "YouTube 2160p 4K.epr"),
  "prores_422_hq": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "3F3F3F3F_4D6F6F56", "Apple ProRes 422 HQ.epr"),
  "prores_422": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "3F3F3F3F_4D6F6F56", "Apple ProRes 422.epr"),
  "wav_48khz": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "3F3F3F3F_57415645", "Waveform Audio 48kHz 16-bit.epr"),
  "mp3_192": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "3F3F3F3F_4D503320", "MP3 192kbps High Quality.epr"),
  "png_sequence": path.join(PREMIERE_2019_EXPORT_PRESETS_DIR, "3F3F3F3F_504E4720", "PNG Sequence (Match Source).epr")
};

/**
 * Premiere Pro 2019 Opacity component Blend Mode mapping.
 * Values correspond to the 0-based menu indices of the "Blend Mode" property on AE.ADBE Opacity.
 */
const BLEND_MODE_MAP = {
  "normal": { index: 0, label: "Normal" },
  "dissolve": { index: 1, label: "Dissolve" },
  "darken": { index: 2, label: "Darken" },
  "multiply": { index: 3, label: "Multiply" },
  "color burn": { index: 4, label: "Color Burn" },
  "color_burn": { index: 4, label: "Color Burn" },
  "linear burn": { index: 5, label: "Linear Burn" },
  "linear_burn": { index: 5, label: "Linear Burn" },
  "darker color": { index: 6, label: "Darker Color" },
  "darker_color": { index: 6, label: "Darker Color" },
  "lighten": { index: 7, label: "Lighten" },
  "screen": { index: 8, label: "Screen" },
  "color dodge": { index: 9, label: "Color Dodge" },
  "color_dodge": { index: 9, label: "Color Dodge" },
  "linear dodge": { index: 10, label: "Linear Dodge (Add)" },
  "linear_dodge": { index: 10, label: "Linear Dodge (Add)" },
  "add": { index: 10, label: "Linear Dodge (Add)" },
  "lighter color": { index: 11, label: "Lighter Color" },
  "lighter_color": { index: 11, label: "Lighter Color" },
  "overlay": { index: 12, label: "Overlay" },
  "soft light": { index: 13, label: "Soft Light" },
  "soft_light": { index: 13, label: "Soft Light" },
  "hard light": { index: 14, label: "Hard Light" },
  "hard_light": { index: 14, label: "Hard Light" },
  "vivid light": { index: 15, label: "Vivid Light" },
  "vivid_light": { index: 15, label: "Vivid Light" },
  "linear light": { index: 16, label: "Linear Light" },
  "linear_light": { index: 16, label: "Linear Light" },
  "pin light": { index: 17, label: "Pin Light" },
  "pin_light": { index: 17, label: "Pin Light" },
  "hard mix": { index: 18, label: "Hard Mix" },
  "hard_mix": { index: 18, label: "Hard Mix" },
  "difference": { index: 19, label: "Difference" },
  "exclusion": { index: 20, label: "Exclusion" },
  "subtract": { index: 21, label: "Subtract" },
  "divide": { index: 22, label: "Divide" },
  "hue": { index: 23, label: "Hue" },
  "saturation": { index: 24, label: "Saturation" },
  "color": { index: 25, label: "Color" },
  "luminosity": { index: 26, label: "Luminosity" }
};

/**
 * Premiere Pro 2019 Keyframe Interpolation mode constants (from PProPanel Premiere.jsx).
 */
const KEYFRAME_INTERPOLATION_MODES = {
  "linear": { code: 0, constantName: "KF_Interp_Mode_Linear" },
  "hold": { code: 4, constantName: "KF_Interp_Mode_Hold" },
  "bezier": { code: 5, constantName: "KF_Interp_Mode_Bezier" },
  "time": { code: 6, constantName: "KF_Interp_Mode_Time" },
  "auto_bezier": { code: 6, constantName: "KF_Interp_Mode_Time" },
  "continuous_bezier": { code: 6, constantName: "KF_Interp_Mode_Time" }
};

class ValidationError extends Error {
  constructor(message, code = "VALIDATION_ERROR", details = null) {
    super(message);
    this.name = "ValidationError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Checks recursively that an object contains no forbidden prototype pollution keys.
 */
function assertNoDangerousKeys(value, pathPrefix = "params", depth = 0) {
  if (depth > 12) {
    throw new ValidationError(`Parameter nesting exceeds maximum depth at ${pathPrefix}`, "MAX_DEPTH_EXCEEDED");
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoDangerousKeys(value[i], `${pathPrefix}[${i}]`, depth + 1);
    }
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new ValidationError(`Non-plain object found at ${pathPrefix}`, "INVALID_OBJECT_TYPE");
  }
  const ownNames = Object.getOwnPropertyNames(value);
  for (const key of ownNames) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new ValidationError(`Forbidden key '${key}' in ${pathPrefix}`, "FORBIDDEN_KEY");
    }
    assertNoDangerousKeys(value[key], `${pathPrefix}.${key}`, depth + 1);
  }
}

/**
 * Validates a bridge command action and parameters before queuing.
 */
function validateBridgeCommand(action, params = {}) {
  if (typeof action !== "string" || action.trim().length === 0) {
    throw new ValidationError("Command action must be a non-empty string.", "INVALID_ACTION");
  }
  const trimmedAction = action.trim();
  if (!ALLOWED_HOST_ACTIONS.has(trimmedAction)) {
    throw new ValidationError(
      `Unsupported or forbidden host action '${trimmedAction}'. Arbitrary script execution is prohibited.`,
      "UNSUPPORTED_ACTION",
      { allowedActions: Array.from(ALLOWED_HOST_ACTIONS) }
    );
  }
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw new ValidationError("Command params must be a plain JSON object.", "INVALID_PARAMS");
  }
  assertNoDangerousKeys(params);

  const serialized = JSON.stringify(params);
  if (serialized.length > 262144) {
    throw new ValidationError("Command payload exceeds maximum allowed size (256 KB).", "PAYLOAD_TOO_LARGE");
  }
  return {
    action: trimmedAction,
    params: JSON.parse(serialized)
  };
}

/**
 * Validates a local Windows file path without allowing null bytes, shell metacharacters, or UNC shares.
 */
function validateWindowsFilePath(inputPath, options = {}) {
  const {
    fieldName = "file_path",
    mustExist = false,
    allowDirectory = false,
    allowedExtensions = null
  } = options;

  if (typeof inputPath !== "string" || inputPath.trim().length === 0) {
    throw new ValidationError(`${fieldName} must be a non-empty string.`, "INVALID_PATH");
  }
  if (inputPath.includes("\0")) {
    throw new ValidationError(`${fieldName} contains a null byte.`, "INVALID_PATH");
  }
  const trimmed = inputPath.trim().replace(/^\\\\\?\\(?=[a-zA-Z]:[\\/])/, "");

  // Reject UNC paths (\\server\share) to prevent SMB hash leak or network access
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    throw new ValidationError(`${fieldName} must be a local path, not a network UNC path.`, "UNC_PATH_FORBIDDEN");
  }

  // Must be an absolute Windows drive path (e.g. C:\... or C:/...)
  if (!/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    throw new ValidationError(
      `${fieldName} must be an absolute Windows path starting with a drive letter (e.g., C:\\path\\to\\file). Received: ${trimmed}`,
      "RELATIVE_PATH_FORBIDDEN"
    );
  }

  const normalized = path.win32.normalize(trimmed);

  // Ensure normalization stays on a local drive path
  if (!/^[a-zA-Z]:\\/.test(normalized)) {
    throw new ValidationError(`${fieldName} failed Windows path normalization.`, "INVALID_PATH");
  }

  if (allowedExtensions) {
    const ext = path.extname(normalized).toLowerCase();
    const extSet = allowedExtensions instanceof Set
      ? allowedExtensions
      : new Set(allowedExtensions.map((e) => e.toLowerCase()));
    if (!extSet.has(ext)) {
      throw new ValidationError(
        `${fieldName} has unsupported extension '${ext || "(none)"}'. Allowed: ${Array.from(extSet).join(", ")}`,
        "UNSUPPORTED_EXTENSION"
      );
    }
  }

  if (mustExist) {
    if (!fs.existsSync(normalized)) {
      throw new ValidationError(`${fieldName} does not exist on disk: ${normalized}`, "FILE_NOT_FOUND");
    }
    const stat = fs.statSync(normalized);
    if (!allowDirectory && stat.isDirectory()) {
      throw new ValidationError(`${fieldName} points to a directory, expected a file: ${normalized}`, "IS_DIRECTORY");
    }
  }

  return normalized;
}

/**
 * Validates an array of media file paths for import_media.
 */
function validateMediaPaths(filePaths, options = { mustExist: true }) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new ValidationError("file_paths must be a non-empty array of file paths.", "INVALID_MEDIA_PATHS");
  }
  if (filePaths.length > 100) {
    throw new ValidationError("Cannot import more than 100 files in a single call.", "TOO_MANY_FILES");
  }
  return filePaths.map((fp, idx) =>
    validateWindowsFilePath(fp, {
      fieldName: `file_paths[${idx}]`,
      mustExist: options.mustExist !== false,
      allowDirectory: false,
      allowedExtensions: SUPPORTED_MEDIA_EXTENSIONS
    })
  );
}

/**
 * Validates track_type ("video" or "audio").
 */
function validateTrackType(trackType) {
  if (typeof trackType !== "string") {
    throw new ValidationError("track_type must be 'video' or 'audio'.", "INVALID_TRACK_TYPE");
  }
  const normalized = trackType.trim().toLowerCase();
  if (normalized !== "video" && normalized !== "audio") {
    throw new ValidationError(
      `Invalid track_type '${trackType}'. Expected 'video' or 'audio'.`,
      "INVALID_TRACK_TYPE"
    );
  }
  return normalized;
}

/**
 * Validates a 0-based track or clip index.
 */
function validateIndex(index, fieldName = "track_index", maxIndex = 99) {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > maxIndex) {
    throw new ValidationError(
      `${fieldName} must be an integer between 0 and ${maxIndex}. Received: ${index}`,
      "INVALID_INDEX"
    );
  }
  return index;
}

/**
 * Validates clip identification parameters.
 * Requires either:
 * - clip_node_id (string)
 * - OR track_type + track_index + clip_index
 * - OR clip_name (string)
 */
function validateClipTarget(input = {}) {
  if (!input || typeof input !== "object") {
    throw new ValidationError("Clip target parameters must be an object.", "INVALID_CLIP_TARGET");
  }

  const result = {};

  if (input.clip_node_id !== undefined && input.clip_node_id !== null && String(input.clip_node_id).trim() !== "") {
    result.clip_node_id = String(input.clip_node_id).trim();
  }

  if (input.track_type !== undefined) {
    result.track_type = validateTrackType(input.track_type);
  }
  if (input.track_index !== undefined) {
    result.track_index = validateIndex(input.track_index, "track_index", 99);
  }
  if (input.clip_index !== undefined) {
    result.clip_index = validateIndex(input.clip_index, "clip_index", 9999);
  }
  if (input.clip_name !== undefined && input.clip_name !== null && String(input.clip_name).trim() !== "") {
    result.clip_name = String(input.clip_name).trim();
  }

  const hasTrackAndClipIndex =
    result.track_type !== undefined &&
    result.track_index !== undefined &&
    result.clip_index !== undefined;

  if (!result.clip_node_id && !hasTrackAndClipIndex && !result.clip_name) {
    throw new ValidationError(
      "Must specify either clip_node_id, (track_type, track_index, clip_index), or clip_name to identify a clip.",
      "MISSING_CLIP_IDENTIFIER"
    );
  }

  return result;
}

/**
 * Validates a time in seconds.
 */
function validateTimeSeconds(seconds, fieldName = "time_seconds", options = {}) {
  const { allowNegative = false, maxSeconds = 86400 } = options;
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) {
    throw new ValidationError(`${fieldName} must be a finite number in seconds.`, "INVALID_TIME");
  }
  if (!allowNegative && seconds < 0) {
    throw new ValidationError(`${fieldName} must be >= 0 seconds. Received: ${seconds}`, "NEGATIVE_TIME");
  }
  if (Math.abs(seconds) > maxSeconds) {
    throw new ValidationError(`${fieldName} exceeds maximum allowed duration (${maxSeconds}s).`, "TIME_OUT_OF_RANGE");
  }
  return seconds;
}

/**
 * Converts seconds to Premiere Pro ticks (string representation of integer ticks).
 */
function secondsToTicks(seconds) {
  validateTimeSeconds(seconds, "seconds", { allowNegative: true });
  const ticks = Math.round(seconds * TICKS_PER_SECOND);
  return String(ticks);
}

/**
 * Converts Premiere Pro ticks to seconds.
 */
function ticksToSeconds(ticks) {
  const numericTicks = typeof ticks === "string" ? Number(ticks) : ticks;
  if (!Number.isFinite(numericTicks)) {
    throw new ValidationError(`Invalid ticks value: ${ticks}`, "INVALID_TICKS");
  }
  return numericTicks / TICKS_PER_SECOND;
}

/**
 * Snaps a time in seconds to the nearest frame boundary for a given frame rate.
 */
function snapSecondsToFrameGrid(seconds, fps = 30) {
  validateTimeSeconds(seconds, "seconds", { allowNegative: false });
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0 || fps > 240) {
    throw new ValidationError(`Invalid frame rate: ${fps}`, "INVALID_FPS");
  }
  const frameIndex = Math.round(seconds * fps);
  const snappedSeconds = frameIndex / fps;
  const ticksPerFrame = Math.round(TICKS_PER_SECOND / fps);
  const snappedTicks = String(frameIndex * ticksPerFrame);
  return {
    frameIndex,
    snappedSeconds: Number(snappedSeconds.toFixed(6)),
    snappedTicks,
    ticksPerFrame
  };
}

/**
 * Formats seconds as SMPTE timecode (HH:MM:SS:FF or HH;MM;SS;FF) for QE DOM razor operations.
 */
function secondsToTimecode(seconds, fps = 30, dropFrame = false) {
  const { frameIndex } = snapSecondsToFrameGrid(seconds, fps);
  const nominalFps = Math.round(fps);
  const sep = dropFrame ? ";" : ":";

  const frames = frameIndex % nominalFps;
  const totalSeconds = Math.floor(frameIndex / nominalFps);
  const secs = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mins = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(hours)}${sep}${pad(mins)}${sep}${pad(secs)}${sep}${pad(frames)}`;
}

/**
 * Validates Motion Position parameters.
 */
function validateMotionPosition(x, y, mode = "pixels") {
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
    throw new ValidationError("Motion position x and y must be finite numbers.", "INVALID_MOTION_POSITION");
  }
  const normalizedMode = typeof mode === "string" ? mode.trim().toLowerCase() : "pixels";
  if (normalizedMode !== "pixels" && normalizedMode !== "normalized") {
    throw new ValidationError("coordinate_mode must be 'pixels' or 'normalized'.", "INVALID_COORDINATE_MODE");
  }
  if (normalizedMode === "normalized") {
    if (x < -10 || x > 10 || y < -10 || y > 10) {
      throw new ValidationError(
        "Normalized position coordinates must be between -10.0 and 10.0 (where 0.5, 0.5 is frame center).",
        "POSITION_OUT_OF_RANGE"
      );
    }
  } else {
    if (Math.abs(x) > 32768 || Math.abs(y) > 32768) {
      throw new ValidationError("Pixel position coordinates must be within [-32768, 32768].", "POSITION_OUT_OF_RANGE");
    }
  }
  return { x, y, coordinate_mode: normalizedMode };
}

/**
 * Validates Motion Scale parameters.
 */
function validateMotionScale(scale, scaleWidth = undefined, uniformScale = true) {
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale < 0 || scale > 10000) {
    throw new ValidationError("Motion scale must be a number between 0 and 10000 (100 = 100%).", "INVALID_MOTION_SCALE");
  }
  const result = {
    scale,
    uniform_scale: Boolean(uniformScale)
  };
  if (scaleWidth !== undefined && scaleWidth !== null) {
    if (typeof scaleWidth !== "number" || !Number.isFinite(scaleWidth) || scaleWidth < 0 || scaleWidth > 10000) {
      throw new ValidationError("scale_width must be a number between 0 and 10000.", "INVALID_MOTION_SCALE");
    }
    result.scale_width = scaleWidth;
  }
  return result;
}

/**
 * Validates Motion Rotation in degrees.
 */
function validateMotionRotation(rotationDegrees) {
  if (typeof rotationDegrees !== "number" || !Number.isFinite(rotationDegrees) || Math.abs(rotationDegrees) > 36000) {
    throw new ValidationError("rotation_degrees must be a finite number within [-36000, 36000].", "INVALID_ROTATION");
  }
  return rotationDegrees;
}

/**
 * Validates Opacity percentage (0 to 100).
 */
function validateOpacity(opacity) {
  if (typeof opacity !== "number" || !Number.isFinite(opacity) || opacity < 0 || opacity > 100) {
    throw new ValidationError("opacity must be a number between 0 and 100.", "INVALID_OPACITY");
  }
  return opacity;
}

/**
 * Validates and resolves a Blend Mode name or numeric index.
 */
function validateBlendMode(blendMode) {
  if (typeof blendMode === "number" && Number.isInteger(blendMode)) {
    const match = Object.values(BLEND_MODE_MAP).find((entry) => entry.index === blendMode);
    if (!match) {
      throw new ValidationError(`Unsupported blend mode index: ${blendMode}. Valid range: 0..26.`, "INVALID_BLEND_MODE");
    }
    return match;
  }
  if (typeof blendMode === "string" && blendMode.trim().length > 0) {
    const key = blendMode.trim().toLowerCase();
    if (BLEND_MODE_MAP[key]) {
      return BLEND_MODE_MAP[key];
    }
  }
  const supportedNames = Array.from(new Set(Object.values(BLEND_MODE_MAP).map((m) => m.label)));
  throw new ValidationError(
    `Unsupported blend_mode '${blendMode}'. Supported modes: ${supportedNames.join(", ")}`,
    "INVALID_BLEND_MODE",
    { supportedBlendModes: supportedNames }
  );
}

/**
 * Validates keyframe interpolation mode.
 */
function validateKeyframeInterpolation(mode) {
  if (typeof mode === "number" && [0, 4, 5, 6].includes(mode)) {
    const entry = Object.values(KEYFRAME_INTERPOLATION_MODES).find((m) => m.code === mode);
    return { mode: entry.constantName, code: mode };
  }
  if (typeof mode === "string" && mode.trim().length > 0) {
    const key = mode.trim().toLowerCase();
    if (KEYFRAME_INTERPOLATION_MODES[key]) {
      return {
        mode: key,
        code: KEYFRAME_INTERPOLATION_MODES[key].code,
        constantName: KEYFRAME_INTERPOLATION_MODES[key].constantName
      };
    }
  }
  throw new ValidationError(
    `Unsupported keyframe interpolation mode '${mode}'. Supported: linear, hold, bezier, time.`,
    "INVALID_INTERPOLATION_MODE"
  );
}

/**
 * Resolves a sequence preset alias or validates an explicit .sqpreset path.
 */
function resolveSequencePresetPath(presetOrPath, options = { mustExist: true }) {
  if (typeof presetOrPath !== "string" || presetOrPath.trim().length === 0) {
    throw new ValidationError("preset must be a non-empty preset alias (e.g. '1080p24', '1080p30') or full .sqpreset path.", "INVALID_SEQUENCE_PRESET");
  }
  const trimmed = presetOrPath.trim();
  const aliasKey = trimmed.toLowerCase();
  if (SEQUENCE_PRESET_ALIASES[aliasKey]) {
    const resolved = SEQUENCE_PRESET_ALIASES[aliasKey];
    if (options.mustExist !== false && !fs.existsSync(resolved)) {
      throw new ValidationError(`Resolved sequence preset file not found on disk: ${resolved}`, "PRESET_FILE_NOT_FOUND");
    }
    return { presetPath: resolved, alias: aliasKey };
  }
  const validatedPath = validateWindowsFilePath(trimmed, {
    fieldName: "preset_path",
    mustExist: options.mustExist !== false,
    allowDirectory: false,
    allowedExtensions: [".sqpreset"]
  });
  return { presetPath: validatedPath, alias: null };
}

/**
 * Resolves an export preset alias or validates an explicit .epr path.
 */
function resolveExportPresetPath(presetOrPath, options = { mustExist: true }) {
  if (typeof presetOrPath !== "string" || presetOrPath.trim().length === 0) {
    throw new ValidationError(
      "preset_path must be a non-empty preset alias (e.g. 'h264_match_high', 'youtube_1080p') or full .epr path.",
      "INVALID_EXPORT_PRESET"
    );
  }
  const trimmed = presetOrPath.trim();
  const aliasKey = trimmed.toLowerCase();
  if (EXPORT_PRESET_ALIASES[aliasKey]) {
    const resolved = EXPORT_PRESET_ALIASES[aliasKey];
    if (options.mustExist !== false && !fs.existsSync(resolved)) {
      throw new ValidationError(`Resolved export preset file not found on disk: ${resolved}`, "PRESET_FILE_NOT_FOUND");
    }
    return { presetPath: resolved, alias: aliasKey };
  }
  const validatedPath = validateWindowsFilePath(trimmed, {
    fieldName: "preset_path",
    mustExist: options.mustExist !== false,
    allowDirectory: false,
    allowedExtensions: [".epr"]
  });
  return { presetPath: validatedPath, alias: null };
}

/**
 * Validates export settings (output path, preset path, work area type, overwrite safety).
 */
function validateExportSettingsInput(input = {}, options = { mustExistPreset: true }) {
  if (!input || typeof input !== "object") {
    throw new ValidationError("Export settings must be an object.", "INVALID_EXPORT_SETTINGS");
  }
  const outputPath = validateWindowsFilePath(input.output_path, {
    fieldName: "output_path",
    mustExist: false,
    allowDirectory: false
  });
  const outputDir = path.dirname(outputPath);
  const outputDirExists = fs.existsSync(outputDir);
  const outputFileExists = fs.existsSync(outputPath);

  const exportMode = (input.export_mode || "direct").toLowerCase();
  if (!["direct", "ame_queue", "fcp_xml", "project"].includes(exportMode)) {
    throw new ValidationError(
      `Invalid export_mode '${input.export_mode}'. Supported: 'direct', 'ame_queue', 'fcp_xml', 'project'.`,
      "INVALID_EXPORT_MODE"
    );
  }

  let presetInfo = { presetPath: null, alias: null };
  if (exportMode === "direct" || exportMode === "ame_queue") {
    presetInfo = resolveExportPresetPath(input.preset_path || "h264_match_high", {
      mustExist: options.mustExistPreset !== false
    });
  }

  const workAreaMap = {
    "entire": 0,
    "in_to_out": 1,
    "work_area": 2
  };
  const workAreaKey = (input.work_area || "entire").toLowerCase();
  if (workAreaMap[workAreaKey] === undefined) {
    throw new ValidationError(
      `Invalid work_area '${input.work_area}'. Supported: 'entire', 'in_to_out', 'work_area'.`,
      "INVALID_WORK_AREA"
    );
  }

  return {
    outputPath,
    outputDir,
    outputDirExists,
    outputFileExists,
    exportMode,
    presetPath: presetInfo.presetPath,
    presetAlias: presetInfo.alias,
    workArea: workAreaKey,
    workAreaCode: workAreaMap[workAreaKey]
  };
}

module.exports = {
  TICKS_PER_SECOND,
  PREMIERE_2019_ROOT,
  PREMIERE_2019_EXE,
  PREMIERE_2019_SEQ_PRESETS_DIR,
  PREMIERE_2019_EXPORT_PRESETS_DIR,
  AME_2019_ROOT,
  AME_2019_EXE,
  ALLOWED_HOST_ACTIONS,
  SUPPORTED_MEDIA_EXTENSIONS,
  SEQUENCE_PRESET_ALIASES,
  EXPORT_PRESET_ALIASES,
  BLEND_MODE_MAP,
  KEYFRAME_INTERPOLATION_MODES,
  ValidationError,
  assertNoDangerousKeys,
  validateBridgeCommand,
  validateWindowsFilePath,
  validateMediaPaths,
  validateTrackType,
  validateIndex,
  validateClipTarget,
  validateTimeSeconds,
  secondsToTicks,
  ticksToSeconds,
  snapSecondsToFrameGrid,
  secondsToTimecode,
  validateMotionPosition,
  validateMotionScale,
  validateMotionRotation,
  validateOpacity,
  validateBlendMode,
  validateKeyframeInterpolation,
  resolveSequencePresetPath,
  resolveExportPresetPath,
  validateExportSettingsInput
};
