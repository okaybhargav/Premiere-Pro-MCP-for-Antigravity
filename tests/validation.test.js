"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const {
  TICKS_PER_SECOND,
  ValidationError,
  validateBridgeCommand,
  validateWindowsFilePath,
  validateTrackType,
  validateIndex,
  validateClipTarget,
  secondsToTicks,
  ticksToSeconds,
  snapSecondsToFrameGrid,
  secondsToTimecode,
  validateMotionPosition,
  validateMotionScale,
  validateOpacity,
  validateBlendMode,
  validateKeyframeInterpolation,
  resolveSequencePresetPath,
  resolveExportPresetPath
} = require("../mcp-server/validation");

describe("validation.js — Premiere Pro 2019 input & frame math validation", () => {
  it("validates allowed host actions and rejects unknown actions", () => {
    const valid = validateBridgeCommand("ping", {});
    assert.equal(valid.action, "ping");
    assert.deepEqual(valid.params, {});

    assert.throws(
      () => validateBridgeCommand("execute_arbitrary_shell", {}),
      (err) => err instanceof ValidationError && err.code === "UNSUPPORTED_ACTION"
    );
  });

  it("rejects prototype pollution keys in command params", () => {
    const malicious = JSON.parse('{"__proto__": {"polluted": true}}');
    assert.throws(
      () => validateBridgeCommand("ping", malicious),
      (err) => err instanceof ValidationError && err.code === "FORBIDDEN_KEY"
    );
  });

  it("validates Windows local paths and blocks UNC shares and relative paths", () => {
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const resolved = validateWindowsFilePath(pkgPath, {
      mustExist: true,
      allowDirectory: false,
      allowedExtensions: [".json"]
    });
    assert.equal(resolved.toLowerCase(), pkgPath.toLowerCase());

    assert.throws(
      () => validateWindowsFilePath("\\\\192.168.1.10\\share\\video.mp4"),
      (err) => err instanceof ValidationError && err.code === "UNC_PATH_FORBIDDEN"
    );

    assert.throws(
      () => validateWindowsFilePath("relative/path/video.mp4"),
      (err) => err instanceof ValidationError && err.code === "RELATIVE_PATH_FORBIDDEN"
    );

    assert.throws(
      () => validateWindowsFilePath("C:\\PremiereMCP\\bad\0file.mp4"),
      (err) => err instanceof ValidationError && err.code === "INVALID_PATH"
    );
  });

  it("performs frame-accurate Premiere tick and SMPTE timecode conversions", () => {
    assert.equal(TICKS_PER_SECOND, 254016000000);
    // 1.5 seconds = 381024000000 ticks
    const ticks = secondsToTicks(1.5);
    assert.equal(ticks, "381024000000");
    assert.equal(ticksToSeconds(ticks), 1.5);

    // Frame-snapped at 24 fps
    const grid24 = snapSecondsToFrameGrid(1.0, 24);
    assert.equal(grid24.frameIndex, 24);
    assert.equal(grid24.snappedTicks, "254016000000");

    // SMPTE timecode formatting: 2.5s at 24fps = 00:00:02:12
    const tc = secondsToTimecode(2.5, 24, false);
    assert.equal(tc, "00:00:02:12");
  });

  it("validates track indices, clip targets, and motion/opacity bounds", () => {
    assert.equal(validateTrackType("video"), "video");
    assert.equal(validateIndex(0, "track_index"), 0);
    assert.equal(validateIndex(3, "track_index"), 3);
    assert.throws(
      () => validateIndex(-1, "track_index"),
      (err) => err instanceof ValidationError && err.code === "INVALID_INDEX"
    );

    const clipTarget = validateClipTarget({ track_type: "video", track_index: 0, clip_index: 1 });
    assert.equal(clipTarget.track_type, "video");
    assert.equal(clipTarget.clip_index, 1);

    assert.deepEqual(validateMotionPosition(960, 540, "pixels"), {
      x: 960,
      y: 540,
      coordinate_mode: "pixels"
    });
    assert.deepEqual(validateMotionScale(120, undefined, true), {
      scale: 120,
      uniform_scale: true
    });
    assert.equal(validateOpacity(75), 75);
    assert.throws(
      () => validateOpacity(150),
      (err) => err instanceof ValidationError && err.code === "INVALID_OPACITY"
    );
  });

  it("resolves blend modes and keyframe interpolation modes", () => {
    const multiply = validateBlendMode("multiply");
    assert.equal(multiply.label, "Multiply");
    assert.equal(typeof multiply.index, "number");

    const bezier = validateKeyframeInterpolation("bezier");
    assert.equal(bezier.mode, "bezier");
    assert.equal(bezier.code, 5);
  });

  it("resolves built-in Premiere Pro 2019 sequence and export presets on this system", () => {
    const seqPreset = resolveSequencePresetPath("1080p30");
    assert.ok(seqPreset.presetPath.endsWith(".sqpreset"));

    const expPreset = resolveExportPresetPath("h264_match_high");
    assert.ok(expPreset.presetPath.endsWith(".epr"));
  });
});
