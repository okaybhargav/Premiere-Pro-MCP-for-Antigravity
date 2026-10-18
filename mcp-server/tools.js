"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const {
  TICKS_PER_SECOND,
  SEQUENCE_PRESET_ALIASES,
  EXPORT_PRESET_ALIASES,
  BLEND_MODE_MAP,
  ValidationError,
  validateWindowsFilePath,
  validateMediaPaths,
  validateTrackType,
  validateIndex,
  validateClipTarget,
  validateTimeSeconds,
  secondsToTicks,
  validateMotionPosition,
  validateMotionScale,
  validateMotionRotation,
  validateOpacity,
  validateBlendMode,
  validateKeyframeInterpolation,
  resolveSequencePresetPath,
  validateExportSettingsInput
} = require("./validation");

/**
 * Safely checks whether Adobe Premiere Pro.exe is currently running on Windows
 * using tasklist.exe with fixed arguments (never shell execution).
 */
function checkPremiereProcessRunning() {
  try {
    const out = execFileSync(
      "tasklist.exe",
      ["/FI", "IMAGENAME eq Adobe Premiere Pro.exe", "/NH", "/FO", "CSV"],
      { encoding: "utf8", timeout: 3000, windowsHide: true }
    );
    return out.toLowerCase().includes("adobe premiere pro.exe");
  } catch (_) {
    return false;
  }
}

/**
 * Creates a timestamped backup copy of a saved .prproj file on disk before risky or destructive edits.
 */
function createProjectBackupFile(projectPath) {
  if (!projectPath || typeof projectPath !== "string") {
    return null;
  }
  const cleanPath = projectPath.trim().replace(/^\\\\\?\\(?=[a-zA-Z]:[\\/])/, "");
  if (!fs.existsSync(cleanPath)) {
    return null;
  }
  const parsed = path.parse(cleanPath);
  const backupDir = path.join(parsed.dir, ".premiere_mcp_backups");
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFilePath = path.join(backupDir, `${parsed.name}__backup_${stamp}${parsed.ext || ".prproj"}`);
  fs.copyFileSync(cleanPath, backupFilePath);
  return backupFilePath;
}

const TOOL_DEFINITIONS = [
  // =========================================================================
  // 1. Project & Sequence Tools
  // =========================================================================
  {
    name: "premiere_ping",
    description:
      "Send a live round-trip ping to Adobe Premiere Pro 2019 through the local CEP bridge and ExtendScript host. " +
      "Returns Premiere version, build number, open project state, and round-trip latency.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "premiere_health_check",
    description:
      "Run a comprehensive health check of the Premiere Pro 2019 MCP server, local HTTP bridge, " +
      "Premiere Pro 2019 installation, CEP extension installation, running process status, and live ExtendScript connectivity.",
    inputSchema: {
      type: "object",
      properties: {
        verify_live_ping: {
          type: "boolean",
          description: "If true (default) and the CEP panel is connected, also perform a live ExtendScript ping.",
          default: true
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "get_project_info",
    description:
      "Inspect the currently open Adobe Premiere Pro 2019 project: project name, file path, document ID, " +
      "proxy state, sequence count, active sequence summary, and root bin item counts.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "get_active_sequence",
    description:
      "Get detailed information about the currently active sequence in Premiere Pro 2019, including sequence ID, " +
      "name, duration, playhead (CTI) position, In/Out points, video/audio track counts, and clip counts per track.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "get_sequence_settings",
    description:
      "Retrieve the sequence settings of the active sequence (or a sequence specified by name/ID), including " +
      "frame width/height, frame rate (FPS and ticks), pixel aspect ratio, field type, audio sample rate, and display formats.",
    inputSchema: {
      type: "object",
      properties: {
        sequence_name: {
          type: "string",
          description: "Optional name of the sequence to inspect. Defaults to the active sequence."
        },
        sequence_id: {
          type: "string",
          description: "Optional sequenceID to inspect. Defaults to the active sequence."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "list_sequences",
    description:
      "List all sequences in the current Premiere Pro 2019 project with their names, sequence IDs, active status, " +
      "durations, track counts, and clip counts.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "list_project_items",
    description:
      "List media, bins, and sequences in the Premiere Pro Project panel. Supports recursive traversal and filtering by item type.",
    inputSchema: {
      type: "object",
      properties: {
        bin_path: {
          type: "string",
          description: "Optional bin name or slash-separated bin path (e.g., 'Footage/B-Roll'). Defaults to root bin."
        },
        recursive: {
          type: "boolean",
          description: "Whether to recursively list items inside sub-bins (default: true).",
          default: true
        },
        item_type: {
          type: "string",
          enum: ["all", "footage", "bin", "sequence"],
          description: "Filter items by type (default: 'all').",
          default: "all"
        },
        limit: {
          type: "integer",
          description: "Maximum number of items to return (default: 200).",
          default: 200
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "save_project",
    description:
      "Safely save the current Premiere Pro 2019 project. Supports saving a copy via save_as_path or creating " +
      "an automatic timestamped backup before saving in-place. Overwriting the original project in-place requires confirm_overwrite=true.",
    inputSchema: {
      type: "object",
      properties: {
        save_as_path: {
          type: "string",
          description: "Optional absolute Windows path (.prproj) to save the project as a new file."
        },
        create_backup: {
          type: "boolean",
          description: "If true (default), creates a timestamped backup copy of the existing .prproj file before saving.",
          default: true
        },
        confirm_overwrite: {
          type: "boolean",
          description: "Required (true) when saving over the existing project file in-place without save_as_path.",
          default: false
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "create_sequence_from_supported_preset",
    description:
      "Create a new sequence in the open Premiere Pro 2019 project using a verified Premiere Pro 2019 .sqpreset file " +
      "or preset alias (e.g., '1080p24', '1080p25', '1080p29.97', '1080p30', '1080p60', '720p30', 'dslr_1080p24', '4k_uhd_24').",
    inputSchema: {
      type: "object",
      properties: {
        sequence_name: {
          type: "string",
          description: "Name for the newly created sequence."
        },
        preset: {
          type: "string",
          description:
            "Sequence preset alias (e.g. '1080p24', '1080p25', '1080p30', '1080p60', '720p30', 'dslr_1080p24', '4k_uhd_24') " +
            "or full Windows path to a .sqpreset file.",
          default: "1080p30"
        }
      },
      required: ["sequence_name"],
      additionalProperties: false
    }
  },

  // =========================================================================
  // 2. Media & Timeline Tools
  // =========================================================================
  {
    name: "import_media",
    description:
      "Import one or more local video, audio, or image files into the Premiere Pro 2019 project and verify that the imported items appear in the project.",
    inputSchema: {
      type: "object",
      properties: {
        file_paths: {
          type: "array",
          items: { type: "string" },
          description: "Array of absolute Windows file paths to import (e.g. ['C:\\\\Media\\\\clip.mp4'])."
        },
        target_bin_name: {
          type: "string",
          description: "Optional target bin name in the root of the project. Will be created if create_bin_if_missing is true."
        },
        create_bin_if_missing: {
          type: "boolean",
          description: "Create target_bin_name if it does not already exist (default: true).",
          default: true
        },
        import_as_numbered_stills: {
          type: "boolean",
          description: "Import image files as a numbered image sequence (default: false).",
          default: false
        }
      },
      required: ["file_paths"],
      additionalProperties: false
    }
  },
  {
    name: "search_project_media",
    description:
      "Search for media items, bins, or sequences inside the open Premiere Pro 2019 project by name or file path.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Case-insensitive search substring to match against project item name or media file path."
        },
        item_type: {
          type: "string",
          enum: ["all", "footage", "bin", "sequence"],
          description: "Optional item type filter (default: 'all').",
          default: "all"
        }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "get_selected_project_items",
    description:
      "Get the project items currently selected by the user in the Premiere Pro 2019 Project panel.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "get_selected_timeline_clips",
    description:
      "Get all timeline clips (TrackItems) currently selected in the active sequence across video and audio tracks.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "get_track_information",
    description:
      "Inspect video and/or audio tracks in the active sequence, including track names, mute/lock/target states, and all clips on each track.",
    inputSchema: {
      type: "object",
      properties: {
        track_type: {
          type: "string",
          enum: ["all", "video", "audio"],
          description: "Track group to inspect: 'all', 'video', or 'audio' (default: 'all').",
          default: "all"
        },
        track_index: {
          type: "integer",
          description: "Optional 0-based track index to inspect a single track."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "get_clip_information",
    description:
      "Get detailed information about a specific timeline clip in the active sequence, including start/end times, " +
      "in/out points, duration, speed, linked items, source project item, and applied effect components.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: {
          type: "string",
          description: "Timeline clip nodeId (preferred unique identifier)."
        },
        track_type: {
          type: "string",
          enum: ["video", "audio"],
          description: "Track type ('video' or 'audio') if identifying by track_index and clip_index."
        },
        track_index: {
          type: "integer",
          description: "0-based track index."
        },
        clip_index: {
          type: "integer",
          description: "0-based clip index on the track."
        },
        clip_name: {
          type: "string",
          description: "Clip name to match if nodeId or indices are not provided."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "place_media_on_timeline",
    description:
      "Place an imported project media item onto the active sequence timeline at a specified start time (in seconds) and track index. " +
      "Supports 'insert' (ripples subsequent clips) or 'overwrite' mode, and verifies the resulting timeline clip.",
    inputSchema: {
      type: "object",
      properties: {
        project_item_node_id: {
          type: "string",
          description: "nodeId of the project item to place."
        },
        project_item_name: {
          type: "string",
          description: "Name of the project item in the Project panel (if project_item_node_id is not provided)."
        },
        media_path: {
          type: "string",
          description: "Media file path of the project item (if node_id or name is not provided)."
        },
        track_type: {
          type: "string",
          enum: ["video", "audio"],
          description: "Target track group ('video' or 'audio'). Default is 'video'.",
          default: "video"
        },
        track_index: {
          type: "integer",
          description: "0-based target track index (e.g. 0 for V1/A1). Default is 0.",
          default: 0
        },
        start_time_seconds: {
          type: "number",
          description: "Timeline placement time in seconds (default: 0.0).",
          default: 0
        },
        edit_mode: {
          type: "string",
          enum: ["insert", "overwrite"],
          description: "Placement mode: 'insert' or 'overwrite' (default: 'overwrite').",
          default: "overwrite"
        },
        confirm_overwrite: {
          type: "boolean",
          description: "If edit_mode='overwrite' and an existing clip overlaps the placement time on the target track, must be true.",
          default: false
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "move_clip",
    description:
      "Move a timeline clip to a new start time (in seconds) on its track and verify the updated clip boundaries.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index on the track." },
        clip_name: { type: "string", description: "Clip name." },
        new_start_time_seconds: {
          type: "number",
          description: "New timeline start time in seconds (>= 0)."
        },
        delta_seconds: {
          type: "number",
          description: "Alternative relative time shift in seconds (used if new_start_time_seconds is omitted)."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "trim_clip",
    description:
      "Trim a timeline clip's source inPoint/outPoint or timeline start/end boundaries with frame accuracy, and verify the resulting clip duration.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        in_point_seconds: {
          type: "number",
          description: "Optional new source In point in seconds."
        },
        out_point_seconds: {
          type: "number",
          description: "Optional new source Out point in seconds."
        },
        timeline_end_seconds: {
          type: "number",
          description: "Optional new timeline End point in seconds."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "split_clip_at_time",
    description:
      "Split (razor) a clip on a specified video or audio track at a given timeline time in seconds. " +
      "Uses an isolated QE DOM adapter (qeTrack.razor) because Premiere Pro 2019's standard ExtendScript DOM does not expose TrackItem.split(), and verifies that the clip count increased.",
    inputSchema: {
      type: "object",
      properties: {
        track_type: {
          type: "string",
          enum: ["video", "audio"],
          description: "Track type ('video' or 'audio')."
        },
        track_index: {
          type: "integer",
          description: "0-based track index."
        },
        split_time_seconds: {
          type: "number",
          description: "Timeline time in seconds where the clip should be split (must lie strictly inside a clip on the track)."
        }
      },
      required: ["track_type", "track_index", "split_time_seconds"],
      additionalProperties: false
    }
  },
  {
    name: "remove_clip",
    description:
      "Remove a clip from the active sequence timeline. Because this is a destructive edit, confirm_removal=true is required.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        ripple: {
          type: "boolean",
          description: "If true, ripple-delete and close the gap (default: false).",
          default: false
        },
        align_to_video: {
          type: "boolean",
          description: "Align ripple to video frame boundaries (default: true).",
          default: true
        },
        backup_project: {
          type: "boolean",
          description: "Create a backup of the saved .prproj file before removing the clip (default: true).",
          default: true
        },
        confirm_removal: {
          type: "boolean",
          description: "Must be set to true to confirm this destructive clip removal.",
          default: false
        }
      },
      required: ["confirm_removal"],
      additionalProperties: false
    }
  },
  {
    name: "set_clip_enabled",
    description:
      "Enable or disable a timeline clip in the active sequence and verify the updated state.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        enabled: {
          type: "boolean",
          description: "true to enable the clip, false to disable (mute) the clip."
        }
      },
      required: ["enabled"],
      additionalProperties: false
    }
  },

  // =========================================================================
  // 3. Effects & Properties Tools
  // =========================================================================
  {
    name: "list_clip_components",
    description:
      "List all components (intrinsic effects like Opacity, Motion, Volume, and any applied video/audio effects) on a timeline clip.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." }
      },
      additionalProperties: false
    }
  },
  {
    name: "list_component_properties",
    description:
      "List all parameters/properties of a specific component (effect) on a timeline clip, including current values and keyframe state.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: {
          type: "integer",
          description: "0-based component index on the clip."
        },
        component_name: {
          type: "string",
          description: "Component displayName or matchName (e.g., 'Motion', 'AE.ADBE Motion', 'Opacity', 'Volume')."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "read_clip_properties",
    description:
      "Read all components and their parameter values for a timeline clip, including Motion (Position, Scale, Rotation, Anchor Point), Opacity, Blend Mode, and applied effects.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." }
      },
      additionalProperties: false
    }
  },
  {
    name: "set_supported_clip_property",
    description:
      "Set a supported property value on any component/effect of a timeline clip, and verify the new value by reading it back from Premiere Pro.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: { type: "integer", description: "0-based component index." },
        component_name: { type: "string", description: "Component displayName or matchName (e.g. 'Motion', 'Opacity', 'Gaussian Blur')." },
        property_index: { type: "integer", description: "0-based property index within the component." },
        property_name: { type: "string", description: "Property displayName (e.g. 'Scale', 'Opacity', 'Blurriness', 'Level')." },
        value: {
          description: "New value to set (number, boolean, string, or [x, y] coordinate array)."
        }
      },
      required: ["value"],
      additionalProperties: false
    }
  },
  {
    name: "set_motion_position",
    description:
      "Set the Motion Position (X, Y) of a video clip on the timeline and verify the readback value. " +
      "Supports pixel coordinates (e.g. 960, 540 for a 1920x1080 sequence) or normalized coordinates (0.5, 0.5 for center).",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video"], default: "video" },
        track_index: { type: "integer", description: "0-based video track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        x: { type: "number", description: "Horizontal position (in pixels by default, or normalized 0..1 if coordinate_mode='normalized')." },
        y: { type: "number", description: "Vertical position (in pixels by default, or normalized 0..1 if coordinate_mode='normalized')." },
        coordinate_mode: {
          type: "string",
          enum: ["pixels", "normalized"],
          description: "Whether x and y are in 'pixels' (default, relative to sequence frame size) or 'normalized' (0.5, 0.5 = center).",
          default: "pixels"
        }
      },
      required: ["x", "y"],
      additionalProperties: false
    }
  },
  {
    name: "set_motion_scale",
    description:
      "Set the Motion Scale percentage (e.g. 100 for 100%) on a video clip and verify the readback value.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video"], default: "video" },
        track_index: { type: "integer", description: "0-based video track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        scale: { type: "number", description: "Scale percentage (e.g. 100 = 100%, 150 = 150%)." },
        scale_width: { type: "number", description: "Optional non-uniform width scale percentage (used when uniform_scale=false)." },
        uniform_scale: { type: "boolean", description: "Whether Uniform Scale is enabled (default: true).", default: true }
      },
      required: ["scale"],
      additionalProperties: false
    }
  },
  {
    name: "set_motion_rotation",
    description:
      "Set the Motion Rotation angle (in degrees) on a video clip and verify the readback value.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video"], default: "video" },
        track_index: { type: "integer", description: "0-based video track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        rotation_degrees: { type: "number", description: "Rotation angle in degrees (e.g., 0, 90, -45, 180)." }
      },
      required: ["rotation_degrees"],
      additionalProperties: false
    }
  },
  {
    name: "set_opacity",
    description:
      "Set the Opacity percentage (0 to 100) on a video clip and verify the readback value.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video"], default: "video" },
        track_index: { type: "integer", description: "0-based video track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        opacity: { type: "number", description: "Opacity value between 0 and 100." }
      },
      required: ["opacity"],
      additionalProperties: false
    }
  },
  {
    name: "set_supported_blend_mode",
    description:
      "Set a supported Blend Mode (e.g. 'Normal', 'Multiply', 'Screen', 'Overlay', 'Soft Light', 'Hard Light', 'Difference', 'Add') " +
      "on a video clip's Opacity component and verify the readback value.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video"], default: "video" },
        track_index: { type: "integer", description: "0-based video track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        blend_mode: {
          type: ["string", "integer"],
          description: "Blend mode name (e.g. 'Normal', 'Multiply', 'Screen', 'Overlay', 'Soft Light') or 0-based menu index."
        }
      },
      required: ["blend_mode"],
      additionalProperties: false
    }
  },

  // =========================================================================
  // 4. Keyframe Tools
  // =========================================================================
  {
    name: "list_supported_keyframe_properties",
    description:
      "List all component properties on a timeline clip that support time-varying keyframes in Premiere Pro 2019.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." }
      },
      additionalProperties: false
    }
  },
  {
    name: "get_property_keyframes",
    description:
      "Inspect all keyframes on a specified component property of a timeline clip, returning keyframe times (clip-relative, timeline, and source seconds/ticks) and values.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: { type: "integer", description: "0-based component index." },
        component_name: { type: "string", description: "Component displayName or matchName (e.g. 'Motion', 'Opacity', 'Volume')." },
        property_index: { type: "integer", description: "0-based property index." },
        property_name: { type: "string", description: "Property displayName (e.g. 'Scale', 'Position', 'Rotation', 'Opacity', 'Level')." }
      },
      additionalProperties: false
    }
  },
  {
    name: "add_property_keyframe",
    description:
      "Enable keyframing (time-varying) on a supported clip property, add a keyframe at the specified time with the given value, and verify the keyframe readback.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: { type: "integer", description: "0-based component index." },
        component_name: { type: "string", description: "Component displayName or matchName (e.g. 'Motion', 'Opacity')." },
        property_index: { type: "integer", description: "0-based property index." },
        property_name: { type: "string", description: "Property displayName (e.g. 'Scale', 'Position', 'Rotation', 'Opacity')." },
        time_seconds: {
          type: "number",
          description: "Time in seconds for the keyframe."
        },
        time_reference: {
          type: "string",
          enum: ["clip_relative", "timeline", "source"],
          description:
            "Time coordinate reference: 'clip_relative' (0 = start of clip on timeline, default), 'timeline' (sequence time), or 'source' (raw media time).",
          default: "clip_relative"
        },
        value: {
          description: "Value at the keyframe (number, boolean, or [x, y] array; for Motion Position, pixel coordinates are automatically normalized unless normalized_coordinates=true)."
        },
        normalized_coordinates: {
          type: "boolean",
          description: "If setting a 2D point like Motion Position, set true if value is already normalized [0..1, 0..1] (default: false = pixel coordinates).",
          default: false
        },
        interpolation_mode: {
          type: "string",
          enum: ["linear", "hold", "bezier", "time"],
          description: "Optional keyframe interpolation mode (default: 'linear')."
        }
      },
      required: ["time_seconds", "value"],
      additionalProperties: false
    }
  },
  {
    name: "update_property_keyframe",
    description:
      "Update the value (and optional interpolation mode) of an existing keyframe on a clip property and verify readback.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: { type: "integer", description: "0-based component index." },
        component_name: { type: "string", description: "Component displayName or matchName." },
        property_index: { type: "integer", description: "0-based property index." },
        property_name: { type: "string", description: "Property displayName." },
        time_seconds: { type: "number", description: "Time of the existing keyframe in seconds." },
        time_reference: {
          type: "string",
          enum: ["clip_relative", "timeline", "source"],
          default: "clip_relative"
        },
        tolerance_seconds: {
          type: "number",
          description: "Search tolerance in seconds to match nearest keyframe (default: 0.1).",
          default: 0.1
        },
        value: { description: "New value for the keyframe." },
        normalized_coordinates: { type: "boolean", default: false },
        interpolation_mode: {
          type: "string",
          enum: ["linear", "hold", "bezier", "time"]
        }
      },
      required: ["time_seconds", "value"],
      additionalProperties: false
    }
  },
  {
    name: "remove_property_keyframe",
    description:
      "Remove a keyframe at a specified time (or all keyframes in a time range) from a clip component property and verify that the keyframe count decreased.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: { type: "integer", description: "0-based component index." },
        component_name: { type: "string", description: "Component displayName or matchName." },
        property_index: { type: "integer", description: "0-based property index." },
        property_name: { type: "string", description: "Property displayName." },
        time_seconds: { type: "number", description: "Time of the keyframe to remove (or range start time)." },
        end_time_seconds: {
          type: "number",
          description: "Optional range end time in seconds to remove all keyframes in [time_seconds, end_time_seconds]."
        },
        time_reference: {
          type: "string",
          enum: ["clip_relative", "timeline", "source"],
          default: "clip_relative"
        },
        tolerance_seconds: {
          type: "number",
          default: 0.1
        }
      },
      required: ["time_seconds"],
      additionalProperties: false
    }
  },
  {
    name: "set_keyframe_interpolation_when_supported",
    description:
      "Set keyframe interpolation mode ('linear', 'hold', 'bezier', or 'time') at an existing keyframe on a clip property.",
    inputSchema: {
      type: "object",
      properties: {
        clip_node_id: { type: "string", description: "Timeline clip nodeId." },
        track_type: { type: "string", enum: ["video", "audio"], description: "Track type ('video' or 'audio')." },
        track_index: { type: "integer", description: "0-based track index." },
        clip_index: { type: "integer", description: "0-based clip index." },
        clip_name: { type: "string", description: "Clip name." },
        component_index: { type: "integer", description: "0-based component index." },
        component_name: { type: "string", description: "Component displayName or matchName." },
        property_index: { type: "integer", description: "0-based property index." },
        property_name: { type: "string", description: "Property displayName." },
        time_seconds: { type: "number", description: "Time of the existing keyframe in seconds." },
        time_reference: {
          type: "string",
          enum: ["clip_relative", "timeline", "source"],
          default: "clip_relative"
        },
        tolerance_seconds: {
          type: "number",
          default: 0.1
        },
        interpolation_mode: {
          type: "string",
          enum: ["linear", "hold", "bezier", "time"],
          description: "Target interpolation mode: 'linear' (0), 'hold' (4), 'bezier' (5), or 'time' (6)."
        }
      },
      required: ["time_seconds", "interpolation_mode"],
      additionalProperties: false
    }
  },

  // =========================================================================
  // 5. Export Tools
  // =========================================================================
  {
    name: "get_export_capabilities",
    description:
      "Inspect Premiere Pro 2019's available export methods (direct synchronous export via exportAsMediaDirect, " +
      "Adobe Media Encoder queue via app.encoder, Final Cut Pro XML, and project export) and list verified system .epr presets.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "validate_export_settings",
    description:
      "Validate export output path, preset (.epr) existence, overwrite hazards, and active sequence readiness before starting an export.",
    inputSchema: {
      type: "object",
      properties: {
        output_path: {
          type: "string",
          description: "Absolute Windows path for the exported file (e.g. 'C:\\\\Exports\\\\output.mp4')."
        },
        preset_path: {
          type: "string",
          description: "Export preset alias (e.g. 'h264_match_high', 'h264_1080p', 'youtube_1080p', 'prores_422', 'wav_48khz', 'mp3_192') or full .epr file path.",
          default: "h264_match_high"
        },
        export_mode: {
          type: "string",
          enum: ["direct", "ame_queue", "fcp_xml", "project"],
          description: "Export mechanism to validate (default: 'direct').",
          default: "direct"
        },
        work_area: {
          type: "string",
          enum: ["entire", "in_to_out", "work_area"],
          description: "Sequence range to export (default: 'entire').",
          default: "entire"
        }
      },
      required: ["output_path"],
      additionalProperties: false
    }
  },
  {
    name: "export_active_sequence",
    description:
      "Export the active sequence in Premiere Pro 2019 using a verified .epr preset or export format. " +
      "Requires explicit confirm_export=true, and confirm_overwrite=true if the output file already exists.",
    inputSchema: {
      type: "object",
      properties: {
        output_path: {
          type: "string",
          description: "Absolute Windows path for the exported media file."
        },
        preset_path: {
          type: "string",
          description: "Export preset alias (e.g. 'h264_match_high', 'h264_1080p', 'youtube_1080p', 'prores_422') or full .epr file path.",
          default: "h264_match_high"
        },
        export_mode: {
          type: "string",
          enum: ["direct", "ame_queue", "fcp_xml", "project"],
          description: "'direct' (synchronous export inside Premiere), 'ame_queue' (Adobe Media Encoder), 'fcp_xml', or 'project'.",
          default: "direct"
        },
        work_area: {
          type: "string",
          enum: ["entire", "in_to_out", "work_area"],
          description: "Sequence range to export (default: 'entire').",
          default: "entire"
        },
        start_ame_batch: {
          type: "boolean",
          description: "When export_mode='ame_queue', whether to call app.encoder.startBatch() immediately (default: false).",
          default: false
        },
        confirm_export: {
          type: "boolean",
          description: "Must be true to authorize starting the export.",
          default: false
        },
        confirm_overwrite: {
          type: "boolean",
          description: "Must be true if output_path already exists on disk.",
          default: false
        }
      },
      required: ["output_path", "confirm_export"],
      additionalProperties: false
    }
  },
  {
    name: "get_export_status",
    description:
      "Check the status of recent or active exports from Premiere Pro / Adobe Media Encoder and inspect the output file on disk.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Optional job ID returned by export_active_sequence."
        },
        output_path: {
          type: "string",
          description: "Optional output file path to verify on disk."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "cancel_export_when_supported",
    description:
      "Attempt to cancel a queued export job or report explicit Premiere Pro 2019 API limitations for in-progress renders.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Export job ID to cancel."
        }
      },
      required: ["job_id"],
      additionalProperties: false
    }
  }
];

/**
 * Executes a tool by name against the PremiereBridge.
 */
async function executeToolCall(bridge, toolName, args = {}) {
  switch (toolName) {
    // -----------------------------------------------------------------------
    // Project & Sequence Tools
    // -----------------------------------------------------------------------
    case "premiere_ping": {
      const started = Date.now();
      const res = await bridge.sendCommand("ping", {}, { timeoutMs: 8000 });
      return {
        ok: true,
        tool: "premiere_ping",
        roundTripMs: Date.now() - started,
        host: res.data
      };
    }

    case "premiere_health_check": {
      const bridgeHealth = await bridge.getHealth();
      const premiereProcessRunning = checkPremiereProcessRunning();
      let liveHostPing = null;
      let livePingError = null;

      if (args.verify_live_ping !== false && bridgeHealth.panelConnected) {
        try {
          const started = Date.now();
          const pingRes = await bridge.sendCommand("ping", {}, { timeoutMs: 5000, graceWaitMs: 0 });
          liveHostPing = {
            ok: true,
            roundTripMs: Date.now() - started,
            ...pingRes.data
          };
        } catch (err) {
          livePingError = err.message;
        }
      }

      const ready = Boolean(bridgeHealth.bridgeRunning && bridgeHealth.panelConnected && (!livePingError));
      return {
        ok: true,
        tool: "premiere_health_check",
        readyForCommands: ready,
        premiereProcessRunning,
        bridge: bridgeHealth,
        liveHostPing,
        livePingError,
        availablePresets: {
          sequencePresetAliases: Object.keys(SEQUENCE_PRESET_ALIASES),
          exportPresetAliases: Object.keys(EXPORT_PRESET_ALIASES)
        },
        nextSteps: ready
          ? "Premiere Pro 2019 CEP panel is connected and ready for commands."
          : !premiereProcessRunning
          ? "Adobe Premiere Pro 2019 is not currently running. Launch Premiere Pro 2019, open a project, and open Window > Extensions > Premiere MCP Bridge."
          : "Premiere Pro 2019 is running, but the CEP panel has not connected yet. In Premiere Pro, open Window > Extensions > Premiere MCP Bridge."
      };
    }

    case "get_project_info": {
      const res = await bridge.sendCommand("get_project_info", {});
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_active_sequence": {
      const res = await bridge.sendCommand("get_active_sequence", {});
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_sequence_settings": {
      const params = {};
      if (args.sequence_name) params.sequence_name = String(args.sequence_name).trim();
      if (args.sequence_id) params.sequence_id = String(args.sequence_id).trim();
      const res = await bridge.sendCommand("get_sequence_settings", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "list_sequences": {
      const res = await bridge.sendCommand("list_sequences", {});
      return { ok: true, tool: toolName, ...res.data };
    }

    case "list_project_items": {
      const itemType = args.item_type || "all";
      if (!["all", "footage", "bin", "sequence"].includes(itemType)) {
        throw new ValidationError(`Invalid item_type '${itemType}'.`, "INVALID_ITEM_TYPE");
      }
      const limit = args.limit !== undefined ? validateIndex(args.limit, "limit", 5000) : 200;
      const res = await bridge.sendCommand("list_project_items", {
        bin_path: args.bin_path ? String(args.bin_path).trim() : "",
        recursive: args.recursive !== false,
        item_type: itemType,
        limit
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "save_project": {
      let saveAsPath = null;
      if (args.save_as_path) {
        saveAsPath = validateWindowsFilePath(args.save_as_path, {
          fieldName: "save_as_path",
          mustExist: false,
          allowDirectory: false,
          allowedExtensions: [".prproj"]
        });
        const parentDir = path.dirname(saveAsPath);
        if (!fs.existsSync(parentDir)) {
          throw new ValidationError(`Directory for save_as_path does not exist: ${parentDir}`, "DIR_NOT_FOUND");
        }
      } else if (args.confirm_overwrite !== true) {
        throw new ValidationError(
          "Saving over the original project file in-place requires confirm_overwrite=true (or provide save_as_path to save a copy).",
          "CONFIRMATION_REQUIRED"
        );
      }

      // Inspect current project path first so we can create a backup if requested
      const projInfo = await bridge.sendCommand("get_project_info", {});
      let backupPath = null;
      if (args.create_backup !== false && projInfo.data && projInfo.data.path) {
        backupPath = createProjectBackupFile(projInfo.data.path);
      }

      const res = await bridge.sendCommand("save_project", {
        save_as_path: saveAsPath
      });

      return {
        ok: true,
        tool: toolName,
        backupCreated: backupPath,
        ...res.data
      };
    }

    case "create_sequence_from_supported_preset": {
      if (typeof args.sequence_name !== "string" || args.sequence_name.trim().length === 0) {
        throw new ValidationError("sequence_name must be a non-empty string.", "INVALID_SEQUENCE_NAME");
      }
      const presetInfo = resolveSequencePresetPath(args.preset || "1080p30", { mustExist: true });
      const res = await bridge.sendCommand("create_sequence_from_preset", {
        sequence_name: args.sequence_name.trim(),
        preset_path: presetInfo.presetPath,
        preset_alias: presetInfo.alias
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    // -----------------------------------------------------------------------
    // Media & Timeline Tools
    // -----------------------------------------------------------------------
    case "import_media": {
      const validatedPaths = validateMediaPaths(args.file_paths, { mustExist: true });
      const res = await bridge.sendCommand(
        "import_media",
        {
          file_paths: validatedPaths,
          target_bin_name: args.target_bin_name ? String(args.target_bin_name).trim() : "",
          create_bin_if_missing: args.create_bin_if_missing !== false,
          import_as_numbered_stills: Boolean(args.import_as_numbered_stills)
        },
        { timeoutMs: 30000 }
      );
      return { ok: true, tool: toolName, ...res.data };
    }

    case "search_project_media": {
      if (typeof args.query !== "string" || args.query.trim().length === 0) {
        throw new ValidationError("query must be a non-empty string.", "INVALID_QUERY");
      }
      const itemType = args.item_type || "all";
      if (!["all", "footage", "bin", "sequence"].includes(itemType)) {
        throw new ValidationError(`Invalid item_type '${itemType}'.`, "INVALID_ITEM_TYPE");
      }
      const res = await bridge.sendCommand("search_project_media", {
        query: args.query.trim(),
        item_type: itemType
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_selected_project_items": {
      const res = await bridge.sendCommand("get_selected_project_items", {});
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_selected_timeline_clips": {
      const res = await bridge.sendCommand("get_selected_timeline_clips", {});
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_track_information": {
      const trackType = args.track_type || "all";
      if (!["all", "video", "audio"].includes(trackType)) {
        throw new ValidationError("track_type must be 'all', 'video', or 'audio'.", "INVALID_TRACK_TYPE");
      }
      const params = { track_type: trackType };
      if (args.track_index !== undefined) {
        params.track_index = validateIndex(args.track_index, "track_index", 99);
      }
      const res = await bridge.sendCommand("get_track_information", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_clip_information": {
      const target = validateClipTarget(args);
      const res = await bridge.sendCommand("get_clip_information", target);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "place_media_on_timeline": {
      const hasItemIdentifier =
        (args.project_item_node_id && String(args.project_item_node_id).trim()) ||
        (args.project_item_name && String(args.project_item_name).trim()) ||
        (args.media_path && String(args.media_path).trim());
      if (!hasItemIdentifier) {
        throw new ValidationError(
          "Must provide project_item_node_id, project_item_name, or media_path to identify the project item to place.",
          "MISSING_PROJECT_ITEM_IDENTIFIER"
        );
      }
      const trackType = validateTrackType(args.track_type || "video");
      const trackIndex = validateIndex(args.track_index !== undefined ? args.track_index : 0, "track_index", 99);
      const startTimeSeconds = validateTimeSeconds(
        args.start_time_seconds !== undefined ? args.start_time_seconds : 0,
        "start_time_seconds"
      );
      const editMode = (args.edit_mode || "overwrite").toLowerCase();
      if (editMode !== "insert" && editMode !== "overwrite") {
        throw new ValidationError("edit_mode must be 'insert' or 'overwrite'.", "INVALID_EDIT_MODE");
      }

      const res = await bridge.sendCommand("place_media_on_timeline", {
        project_item_node_id: args.project_item_node_id ? String(args.project_item_node_id).trim() : "",
        project_item_name: args.project_item_name ? String(args.project_item_name).trim() : "",
        media_path: args.media_path ? path.win32.normalize(String(args.media_path).trim()) : "",
        track_type: trackType,
        track_index: trackIndex,
        start_time_seconds: startTimeSeconds,
        start_time_ticks: secondsToTicks(startTimeSeconds),
        edit_mode: editMode,
        confirm_overwrite: Boolean(args.confirm_overwrite)
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "move_clip": {
      const target = validateClipTarget(args);
      if (args.new_start_time_seconds === undefined && args.delta_seconds === undefined) {
        throw new ValidationError(
          "Must specify either new_start_time_seconds or delta_seconds to move a clip.",
          "MISSING_MOVE_TIME"
        );
      }
      const params = { ...target };
      if (args.new_start_time_seconds !== undefined) {
        params.new_start_time_seconds = validateTimeSeconds(args.new_start_time_seconds, "new_start_time_seconds");
      }
      if (args.delta_seconds !== undefined) {
        params.delta_seconds = validateTimeSeconds(args.delta_seconds, "delta_seconds", { allowNegative: true });
      }
      const res = await bridge.sendCommand("move_clip", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "trim_clip": {
      const target = validateClipTarget(args);
      if (
        args.in_point_seconds === undefined &&
        args.out_point_seconds === undefined &&
        args.timeline_end_seconds === undefined
      ) {
        throw new ValidationError(
          "Must specify at least one of in_point_seconds, out_point_seconds, or timeline_end_seconds.",
          "MISSING_TRIM_BOUNDARY"
        );
      }
      const params = { ...target };
      if (args.in_point_seconds !== undefined) {
        params.in_point_seconds = validateTimeSeconds(args.in_point_seconds, "in_point_seconds");
      }
      if (args.out_point_seconds !== undefined) {
        params.out_point_seconds = validateTimeSeconds(args.out_point_seconds, "out_point_seconds");
      }
      if (args.timeline_end_seconds !== undefined) {
        params.timeline_end_seconds = validateTimeSeconds(args.timeline_end_seconds, "timeline_end_seconds");
      }
      if (
        params.in_point_seconds !== undefined &&
        params.out_point_seconds !== undefined &&
        params.out_point_seconds <= params.in_point_seconds
      ) {
        throw new ValidationError("out_point_seconds must be strictly greater than in_point_seconds.", "INVALID_TRIM_RANGE");
      }
      const res = await bridge.sendCommand("trim_clip", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "split_clip_at_time": {
      const trackType = validateTrackType(args.track_type);
      const trackIndex = validateIndex(args.track_index, "track_index", 99);
      const splitTimeSeconds = validateTimeSeconds(args.split_time_seconds, "split_time_seconds");
      const res = await bridge.sendCommand("split_clip_at_time", {
        track_type: trackType,
        track_index: trackIndex,
        split_time_seconds: splitTimeSeconds
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "remove_clip": {
      if (args.confirm_removal !== true) {
        throw new ValidationError(
          "remove_clip is a destructive timeline operation. Set confirm_removal=true after confirming with the user.",
          "CONFIRMATION_REQUIRED"
        );
      }
      const target = validateClipTarget(args);
      let backupPath = null;
      if (args.backup_project !== false) {
        try {
          const projInfo = await bridge.sendCommand("get_project_info", {});
          if (projInfo.data && projInfo.data.path) {
            backupPath = createProjectBackupFile(projInfo.data.path);
          }
        } catch (_) {
          // Proceed if project is unsaved
        }
      }
      const res = await bridge.sendCommand("remove_clip", {
        ...target,
        ripple: Boolean(args.ripple),
        align_to_video: args.align_to_video !== false
      });
      return { ok: true, tool: toolName, backupCreated: backupPath, ...res.data };
    }

    case "set_clip_enabled": {
      if (typeof args.enabled !== "boolean") {
        throw new ValidationError("enabled must be a boolean (true or false).", "INVALID_ENABLED_FLAG");
      }
      const target = validateClipTarget(args);
      const res = await bridge.sendCommand("set_clip_enabled", {
        ...target,
        enabled: args.enabled
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    // -----------------------------------------------------------------------
    // Effects & Properties Tools
    // -----------------------------------------------------------------------
    case "list_clip_components": {
      const target = validateClipTarget(args);
      const res = await bridge.sendCommand("list_clip_components", target);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "list_component_properties": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError(
          "Must specify component_index or component_name (e.g., 'Motion', 'Opacity', 'Volume').",
          "MISSING_COMPONENT_IDENTIFIER"
        );
      }
      const params = { ...target };
      if (args.component_index !== undefined) {
        params.component_index = validateIndex(args.component_index, "component_index", 99);
      }
      if (args.component_name) {
        params.component_name = String(args.component_name).trim();
      }
      const res = await bridge.sendCommand("list_component_properties", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "read_clip_properties": {
      const target = validateClipTarget(args);
      const res = await bridge.sendCommand("read_clip_properties", target);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_supported_clip_property": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError("Must specify component_index or component_name.", "MISSING_COMPONENT_IDENTIFIER");
      }
      if (args.property_index === undefined && (!args.property_name || !String(args.property_name).trim())) {
        throw new ValidationError("Must specify property_index or property_name.", "MISSING_PROPERTY_IDENTIFIER");
      }
      if (args.value === undefined) {
        throw new ValidationError("Must provide a value to set.", "MISSING_PROPERTY_VALUE");
      }
      const params = {
        ...target,
        value: args.value
      };
      if (args.component_index !== undefined) {
        params.component_index = validateIndex(args.component_index, "component_index", 99);
      }
      if (args.component_name) {
        params.component_name = String(args.component_name).trim();
      }
      if (args.property_index !== undefined) {
        params.property_index = validateIndex(args.property_index, "property_index", 999);
      }
      if (args.property_name) {
        params.property_name = String(args.property_name).trim();
      }
      const res = await bridge.sendCommand("set_supported_clip_property", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_motion_position": {
      const target = validateClipTarget({ ...args, track_type: args.track_type || "video" });
      const pos = validateMotionPosition(args.x, args.y, args.coordinate_mode || "pixels");
      const res = await bridge.sendCommand("set_motion_position", {
        ...target,
        ...pos
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_motion_scale": {
      const target = validateClipTarget({ ...args, track_type: args.track_type || "video" });
      const scaleParams = validateMotionScale(args.scale, args.scale_width, args.uniform_scale !== false);
      const res = await bridge.sendCommand("set_motion_scale", {
        ...target,
        ...scaleParams
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_motion_rotation": {
      const target = validateClipTarget({ ...args, track_type: args.track_type || "video" });
      const rotationDegrees = validateMotionRotation(args.rotation_degrees);
      const res = await bridge.sendCommand("set_motion_rotation", {
        ...target,
        rotation_degrees: rotationDegrees
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_opacity": {
      const target = validateClipTarget({ ...args, track_type: args.track_type || "video" });
      const opacity = validateOpacity(args.opacity);
      const res = await bridge.sendCommand("set_opacity", {
        ...target,
        opacity
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_supported_blend_mode": {
      const target = validateClipTarget({ ...args, track_type: args.track_type || "video" });
      const blendInfo = validateBlendMode(args.blend_mode);
      const res = await bridge.sendCommand("set_supported_blend_mode", {
        ...target,
        blend_mode_index: blendInfo.index,
        blend_mode_label: blendInfo.label
      });
      return { ok: true, tool: toolName, ...res.data };
    }

    // -----------------------------------------------------------------------
    // Keyframes Tools
    // -----------------------------------------------------------------------
    case "list_supported_keyframe_properties": {
      const target = validateClipTarget(args);
      const res = await bridge.sendCommand("list_supported_keyframe_properties", target);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "get_property_keyframes": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError("Must specify component_index or component_name.", "MISSING_COMPONENT_IDENTIFIER");
      }
      if (args.property_index === undefined && (!args.property_name || !String(args.property_name).trim())) {
        throw new ValidationError("Must specify property_index or property_name.", "MISSING_PROPERTY_IDENTIFIER");
      }
      const params = { ...target };
      if (args.component_index !== undefined) {
        params.component_index = validateIndex(args.component_index, "component_index", 99);
      }
      if (args.component_name) params.component_name = String(args.component_name).trim();
      if (args.property_index !== undefined) {
        params.property_index = validateIndex(args.property_index, "property_index", 999);
      }
      if (args.property_name) params.property_name = String(args.property_name).trim();

      const res = await bridge.sendCommand("get_property_keyframes", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "add_property_keyframe": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError("Must specify component_index or component_name.", "MISSING_COMPONENT_IDENTIFIER");
      }
      if (args.property_index === undefined && (!args.property_name || !String(args.property_name).trim())) {
        throw new ValidationError("Must specify property_index or property_name.", "MISSING_PROPERTY_IDENTIFIER");
      }
      const timeSeconds = validateTimeSeconds(args.time_seconds, "time_seconds");
      const timeReference = args.time_reference || "clip_relative";
      if (!["clip_relative", "timeline", "source"].includes(timeReference)) {
        throw new ValidationError("time_reference must be 'clip_relative', 'timeline', or 'source'.", "INVALID_TIME_REFERENCE");
      }
      if (args.value === undefined) {
        throw new ValidationError("value is required for add_property_keyframe.", "MISSING_KEYFRAME_VALUE");
      }
      let interp = null;
      if (args.interpolation_mode !== undefined) {
        interp = validateKeyframeInterpolation(args.interpolation_mode);
      }

      const params = {
        ...target,
        time_seconds: timeSeconds,
        time_reference: timeReference,
        value: args.value,
        normalized_coordinates: Boolean(args.normalized_coordinates),
        interpolation_code: interp ? interp.code : null,
        interpolation_mode: interp ? interp.mode : null
      };
      if (args.component_index !== undefined) params.component_index = validateIndex(args.component_index, "component_index", 99);
      if (args.component_name) params.component_name = String(args.component_name).trim();
      if (args.property_index !== undefined) params.property_index = validateIndex(args.property_index, "property_index", 999);
      if (args.property_name) params.property_name = String(args.property_name).trim();

      const res = await bridge.sendCommand("add_property_keyframe", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "update_property_keyframe": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError("Must specify component_index or component_name.", "MISSING_COMPONENT_IDENTIFIER");
      }
      if (args.property_index === undefined && (!args.property_name || !String(args.property_name).trim())) {
        throw new ValidationError("Must specify property_index or property_name.", "MISSING_PROPERTY_IDENTIFIER");
      }
      const timeSeconds = validateTimeSeconds(args.time_seconds, "time_seconds");
      const timeReference = args.time_reference || "clip_relative";
      if (!["clip_relative", "timeline", "source"].includes(timeReference)) {
        throw new ValidationError("time_reference must be 'clip_relative', 'timeline', or 'source'.", "INVALID_TIME_REFERENCE");
      }
      if (args.value === undefined) {
        throw new ValidationError("value is required for update_property_keyframe.", "MISSING_KEYFRAME_VALUE");
      }
      let interp = null;
      if (args.interpolation_mode !== undefined) {
        interp = validateKeyframeInterpolation(args.interpolation_mode);
      }

      const params = {
        ...target,
        time_seconds: timeSeconds,
        time_reference: timeReference,
        tolerance_seconds: args.tolerance_seconds !== undefined ? Number(args.tolerance_seconds) : 0.1,
        value: args.value,
        normalized_coordinates: Boolean(args.normalized_coordinates),
        interpolation_code: interp ? interp.code : null,
        interpolation_mode: interp ? interp.mode : null
      };
      if (args.component_index !== undefined) params.component_index = validateIndex(args.component_index, "component_index", 99);
      if (args.component_name) params.component_name = String(args.component_name).trim();
      if (args.property_index !== undefined) params.property_index = validateIndex(args.property_index, "property_index", 999);
      if (args.property_name) params.property_name = String(args.property_name).trim();

      const res = await bridge.sendCommand("update_property_keyframe", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "remove_property_keyframe": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError("Must specify component_index or component_name.", "MISSING_COMPONENT_IDENTIFIER");
      }
      if (args.property_index === undefined && (!args.property_name || !String(args.property_name).trim())) {
        throw new ValidationError("Must specify property_index or property_name.", "MISSING_PROPERTY_IDENTIFIER");
      }
      const timeSeconds = validateTimeSeconds(args.time_seconds, "time_seconds");
      const timeReference = args.time_reference || "clip_relative";
      if (!["clip_relative", "timeline", "source"].includes(timeReference)) {
        throw new ValidationError("time_reference must be 'clip_relative', 'timeline', or 'source'.", "INVALID_TIME_REFERENCE");
      }
      const params = {
        ...target,
        time_seconds: timeSeconds,
        time_reference: timeReference,
        tolerance_seconds: args.tolerance_seconds !== undefined ? Number(args.tolerance_seconds) : 0.1
      };
      if (args.end_time_seconds !== undefined) {
        params.end_time_seconds = validateTimeSeconds(args.end_time_seconds, "end_time_seconds");
      }
      if (args.component_index !== undefined) params.component_index = validateIndex(args.component_index, "component_index", 99);
      if (args.component_name) params.component_name = String(args.component_name).trim();
      if (args.property_index !== undefined) params.property_index = validateIndex(args.property_index, "property_index", 999);
      if (args.property_name) params.property_name = String(args.property_name).trim();

      const res = await bridge.sendCommand("remove_property_keyframe", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    case "set_keyframe_interpolation_when_supported": {
      const target = validateClipTarget(args);
      if (args.component_index === undefined && (!args.component_name || !String(args.component_name).trim())) {
        throw new ValidationError("Must specify component_index or component_name.", "MISSING_COMPONENT_IDENTIFIER");
      }
      if (args.property_index === undefined && (!args.property_name || !String(args.property_name).trim())) {
        throw new ValidationError("Must specify property_index or property_name.", "MISSING_PROPERTY_IDENTIFIER");
      }
      const timeSeconds = validateTimeSeconds(args.time_seconds, "time_seconds");
      const interp = validateKeyframeInterpolation(args.interpolation_mode);
      const timeReference = args.time_reference || "clip_relative";

      const params = {
        ...target,
        time_seconds: timeSeconds,
        time_reference: timeReference,
        tolerance_seconds: args.tolerance_seconds !== undefined ? Number(args.tolerance_seconds) : 0.1,
        interpolation_code: interp.code,
        interpolation_mode: interp.mode
      };
      if (args.component_index !== undefined) params.component_index = validateIndex(args.component_index, "component_index", 99);
      if (args.component_name) params.component_name = String(args.component_name).trim();
      if (args.property_index !== undefined) params.property_index = validateIndex(args.property_index, "property_index", 999);
      if (args.property_name) params.property_name = String(args.property_name).trim();

      const res = await bridge.sendCommand("set_keyframe_interpolation", params);
      return { ok: true, tool: toolName, ...res.data };
    }

    // -----------------------------------------------------------------------
    // Export Tools
    // -----------------------------------------------------------------------
    case "get_export_capabilities": {
      const localPresets = Object.entries(EXPORT_PRESET_ALIASES).map(([alias, presetPath]) => ({
        alias,
        presetPath,
        existsOnDisk: fs.existsSync(presetPath)
      }));

      let hostCapabilities = null;
      const health = await bridge.getHealth();
      if (health.panelConnected) {
        const res = await bridge.sendCommand("get_export_capabilities", {});
        hostCapabilities = res.data;
      }

      return {
        ok: true,
        tool: toolName,
        panelConnected: health.panelConnected,
        hostCapabilities,
        verifiedExportPresets: localPresets
      };
    }

    case "validate_export_settings": {
      const validated = validateExportSettingsInput(args, { mustExistPreset: true });
      const issues = [];
      if (!validated.outputDirExists) {
        issues.push(`Output directory does not exist: ${validated.outputDir}`);
      }
      if (validated.outputFileExists) {
        issues.push(`Output file already exists and will require confirm_overwrite=true: ${validated.outputPath}`);
      }

      let hostValidation = null;
      const health = await bridge.getHealth();
      if (health.panelConnected) {
        const res = await bridge.sendCommand("validate_export_in_host", {
          output_path: validated.outputPath,
          preset_path: validated.presetPath,
          export_mode: validated.exportMode,
          work_area_code: validated.workAreaCode
        });
        hostValidation = res.data;
        if (hostValidation && !hostValidation.sequenceReady) {
          issues.push(hostValidation.reason || "Active sequence is not ready for export.");
        }
      }

      return {
        ok: true,
        tool: toolName,
        valid: issues.length === 0 || (issues.length === 1 && validated.outputFileExists),
        requiresOverwriteConfirmation: validated.outputFileExists,
        validatedSettings: validated,
        hostValidation,
        issues
      };
    }

    case "export_active_sequence": {
      if (args.confirm_export !== true) {
        throw new ValidationError(
          "Starting a final export requires explicit authorization: set confirm_export=true after user confirmation.",
          "CONFIRMATION_REQUIRED"
        );
      }

      const validated = validateExportSettingsInput(args, { mustExistPreset: true });
      if (!validated.outputDirExists) {
        throw new ValidationError(`Output directory does not exist: ${validated.outputDir}`, "OUTPUT_DIR_NOT_FOUND");
      }
      if (validated.outputFileExists && args.confirm_overwrite !== true) {
        throw new ValidationError(
          `Output file already exists (${validated.outputPath}). Set confirm_overwrite=true to overwrite it.`,
          "OVERWRITE_CONFIRMATION_REQUIRED"
        );
      }

      const res = await bridge.sendCommand(
        "export_active_sequence",
        {
          output_path: validated.outputPath,
          preset_path: validated.presetPath,
          export_mode: validated.exportMode,
          work_area_code: validated.workAreaCode,
          start_ame_batch: Boolean(args.start_ame_batch)
        },
        { timeoutMs: 120000 }
      );

      // Verify output file on disk if synchronous export completed
      let fileVerification = null;
      if (fs.existsSync(validated.outputPath)) {
        const stat = fs.statSync(validated.outputPath);
        fileVerification = {
          existsOnDisk: true,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString()
        };
      } else {
        fileVerification = {
          existsOnDisk: false,
          sizeBytes: 0
        };
      }

      return {
        ok: true,
        tool: toolName,
        ...res.data,
        fileVerification
      };
    }

    case "get_export_status": {
      let diskStatus = null;
      if (args.output_path) {
        const outPath = validateWindowsFilePath(args.output_path, {
          fieldName: "output_path",
          mustExist: false
        });
        if (fs.existsSync(outPath)) {
          const stat = fs.statSync(outPath);
          diskStatus = {
            outputPath: outPath,
            existsOnDisk: true,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString()
          };
        } else {
          diskStatus = {
            outputPath: outPath,
            existsOnDisk: false,
            sizeBytes: 0
          };
        }
      }

      let hostJobs = null;
      const health = await bridge.getHealth();
      if (health.panelConnected) {
        const res = await bridge.sendCommand("get_export_status", {
          job_id: args.job_id ? String(args.job_id).trim() : ""
        });
        hostJobs = res.data;
      }

      return {
        ok: true,
        tool: toolName,
        diskStatus,
        hostJobs
      };
    }

    case "cancel_export_when_supported": {
      if (!args.job_id || typeof args.job_id !== "string") {
        throw new ValidationError("job_id must be a non-empty string.", "INVALID_JOB_ID");
      }
      const res = await bridge.sendCommand("cancel_export", {
        job_id: args.job_id.trim()
      });
      return {
        ok: true,
        tool: toolName,
        ...res.data
      };
    }

    default:
      throw new ValidationError(`Unknown MCP tool '${toolName}'.`, "UNKNOWN_TOOL");
  }
}

module.exports = {
  TOOL_DEFINITIONS,
  executeToolCall,
  checkPremiereProcessRunning,
  createProjectBackupFile
};
