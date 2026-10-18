/*************************************************************************
 * Premiere Pro 2019 (v13.x) ExtendScript Host for Antigravity MCP Bridge
 * Compatible with ES3 ExtendScript runtime in Premiere Pro CC 2019.
 *************************************************************************/

if (typeof $ === "undefined") {
  $ = {};
}

// ============================================================================
// ES3 JSON Polyfill for ExtendScript (JSON.parse / JSON.stringify)
// ============================================================================
if (typeof JSON !== "object") {
  JSON = {};
}
(function () {
  function f(n) {
    return n < 10 ? "0" + n : n;
  }
  var cx = /[\u0000\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
  var escapable = /[\\\"\x00-\x1f\x7f-\x9f\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
  var meta = {
    "\b": "\\b",
    "\t": "\\t",
    "\n": "\\n",
    "\f": "\\f",
    "\r": "\\r",
    '"': '\\"',
    "\\": "\\\\"
  };
  function quote(string) {
    escapable.lastIndex = 0;
    return escapable.test(string)
      ? '"' +
          string.replace(escapable, function (a) {
            var c = meta[a];
            return typeof c === "string"
              ? c
              : "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
          }) +
          '"'
      : '"' + string + '"';
  }
  function str(key, holder) {
    var i, k, v, length, partial, value = holder[key];
    if (value && typeof value === "object" && typeof value.toJSON === "function") {
      value = value.toJSON(key);
    }
    switch (typeof value) {
      case "string":
        return quote(value);
      case "number":
        return isFinite(value) ? String(value) : "null";
      case "boolean":
      case "null":
        return String(value);
      case "object":
        if (!value) {
          return "null";
        }
        partial = [];
        if (Object.prototype.toString.apply(value) === "[object Array]") {
          length = value.length;
          for (i = 0; i < length; i += 1) {
            partial[i] = str(i, value) || "null";
          }
          return partial.length === 0 ? "[]" : "[" + partial.join(",") + "]";
        }
        for (k in value) {
          if (Object.prototype.hasOwnProperty.call(value, k)) {
            v = str(k, value);
            if (v) {
              partial.push(quote(k) + ":" + v);
            }
          }
        }
        return partial.length === 0 ? "{}" : "{" + partial.join(",") + "}";
    }
  }
  if (typeof JSON.stringify !== "function") {
    JSON.stringify = function (value) {
      return str("", { "": value });
    };
  }
  if (typeof JSON.parse !== "function") {
    JSON.parse = function (text) {
      var j;
      text = String(text);
      cx.lastIndex = 0;
      if (cx.test(text)) {
        text = text.replace(cx, function (a) {
          return "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
        });
      }
      if (
        /^[\],:{}\s]*$/.test(
          text
            .replace(/\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4})/g, "@")
            .replace(/"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g, "]")
            .replace(/(?:^|:|,)(?:\s*\[)+/g, "")
        )
      ) {
        j = eval("(" + text + ")");
        return j;
      }
      throw new SyntaxError("JSON.parse: invalid JSON string");
    };
  }
})();

// ============================================================================
// Constants & Isolated QE DOM Adapter (Phase 5 Rule 3)
// ============================================================================
var TICKS_PER_SECOND = 254016000000;

/**
 * QEAdapter isolates all undocumented Quality Engineering (QE) DOM operations.
 * Used strictly where Premiere Pro 2019 (v13.x) lacks a standard ExtendScript DOM method:
 *   1. Creating a sequence from a .sqpreset file (qe.project.newSequence)
 *   2. Splitting (razoring) a clip on a track at a timecode (qeTrack.razor)
 *   3. Fallback clip enable/disable if TrackItem.disabled is unavailable
 */
var QEAdapter = {
  _ensureQE: function () {
    app.enableQE();
    if (typeof qe === "undefined" || !qe) {
      throw new Error("QE DOM could not be initialized in this Premiere Pro host.");
    }
    return qe;
  },

  createSequenceFromPreset: function (sequenceName, presetPath) {
    var q = this._ensureQE();
    var presetFile = new File(presetPath);
    if (!presetFile.exists) {
      throw new Error("Sequence preset file does not exist: " + presetPath);
    }
    var created = q.project.newSequence(sequenceName, presetFile.fsName);
    return created;
  },

  razorTrackAtTimecode: function (trackType, trackIndex, timecodeStr) {
    var q = this._ensureQE();
    var qeSeq = q.project.getActiveSequence();
    if (!qeSeq) {
      throw new Error("QE DOM could not resolve active sequence.");
    }
    var qeTrack =
      trackType === "audio"
        ? qeSeq.getAudioTrackAt(trackIndex)
        : qeSeq.getVideoTrackAt(trackIndex);
    if (!qeTrack) {
      throw new Error("QE DOM could not find " + trackType + " track at index " + trackIndex + ".");
    }
    qeTrack.razor(timecodeStr);
    return true;
  },

  setClipEnabledFallback: function (trackType, trackIndex, clipIndex, enabled) {
    var q = this._ensureQE();
    var qeSeq = q.project.getActiveSequence();
    if (!qeSeq) {
      return false;
    }
    var qeTrack =
      trackType === "audio"
        ? qeSeq.getAudioTrackAt(trackIndex)
        : qeSeq.getVideoTrackAt(trackIndex);
    if (!qeTrack) {
      return false;
    }
    // Note: QE track items include empty gap items, so match non-empty clips or index carefully
    var matchedClipIdx = 0;
    for (var i = 0; i < qeTrack.numItems; i++) {
      var item = qeTrack.getItemAt(i);
      if (item && item.type !== "Empty") {
        if (matchedClipIdx === clipIndex) {
          if (typeof item.setEnable === "function") {
            item.setEnable(enabled);
            return true;
          }
        }
        matchedClipIdx++;
      }
    }
    return false;
  },

  getExportFileExtension: function (presetPath) {
    try {
      var q = this._ensureQE();
      var qeSeq = q.project.getActiveSequence();
      if (qeSeq && typeof qeSeq.getExportFileExtension === "function") {
        return qeSeq.getExportFileExtension(presetPath);
      }
    } catch (_) {}
    return null;
  }
};

// ============================================================================
// Main Premiere MCP Host Implementation
// ============================================================================
$._PremiereMCP_ = {
  extensionId: "com.antigravity.premiere.mcp.panel",
  selectedProjectItemsCache: [],
  exportJobs: {},
  encoderBound: false,

  initHost: function () {
    try {
      if (typeof app.setExtensionPersistent === "function") {
        app.setExtensionPersistent(this.extensionId, 1);
      }
    } catch (_) {}

    try {
      var self = this;
      if (typeof app.bind === "function") {
        app.bind("onSourceClipSelectedInProjectPanel", function (items) {
          self.selectedProjectItemsCache = items || [];
        });
      }
    } catch (_) {}

    return JSON.stringify({
      ok: true,
      version: app.version,
      build: app.build
    });
  },

  /**
   * Reads C:\PremiereMCP\.bridge-state.json so the CEP panel can authenticate
   * with the local 127.0.0.1 HTTP bridge.
   */
  readBridgeState: function (customPath) {
    try {
      var filePath = customPath || "C:/PremiereMCP/.bridge-state.json";
      var f = new File(filePath);
      if (!f.exists) {
        return JSON.stringify({ ok: false, error: "Bridge state file not found: " + filePath });
      }
      f.encoding = "UTF8";
      if (!f.open("r")) {
        return JSON.stringify({ ok: false, error: "Unable to open bridge state file." });
      }
      var content = f.read();
      f.close();
      var parsed = JSON.parse(content);
      return JSON.stringify({ ok: true, state: parsed });
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e.message || e) });
    }
  },

  /**
   * Lightweight host summary for CEP panel status display and poll heartbeats.
   */
  getHostSummary: function () {
    try {
      var hasProject = false;
      try {
        hasProject = Boolean(app.isDocumentOpen && app.isDocumentOpen() && app.project);
      } catch (_) {
        hasProject = Boolean(app.project && app.project.name);
      }
      var projName = hasProject && app.project ? String(app.project.name || "") : "";
      var projPath = hasProject && app.project ? String(app.project.path || "") : "";
      var seqName = "";
      if (hasProject && app.project && app.project.activeSequence) {
        seqName = String(app.project.activeSequence.name || "");
      }
      return JSON.stringify({
        ok: true,
        hostVersion: String(app.version) + "x" + String(app.build),
        projectOpen: hasProject,
        projectName: projName,
        projectPath: projPath,
        activeSequence: seqName
      });
    } catch (e) {
      return JSON.stringify({
        ok: false,
        error: String(e.message || e)
      });
    }
  },

  // --------------------------------------------------------------------------
  // Internal Helpers
  // --------------------------------------------------------------------------
  _requireProject: function () {
    var open = false;
    try {
      open = Boolean(app.isDocumentOpen && app.isDocumentOpen() && app.project);
    } catch (_) {
      open = Boolean(app.project && app.project.rootItem);
    }
    if (!open || !app.project) {
      throw new Error("No Premiere Pro project is currently open. Please open or create a project in Premiere Pro 2019.");
    }
    return app.project;
  },

  _requireActiveSequence: function () {
    var proj = this._requireProject();
    var seq = proj.activeSequence;
    if (!seq) {
      throw new Error("No active sequence in the current Premiere Pro project. Please open or create a sequence.");
    }
    return seq;
  },

  _getSequenceFpsInfo: function (seq) {
    var ticksPerFrame = Number(seq.timebase);
    if (!ticksPerFrame || isNaN(ticksPerFrame) || ticksPerFrame <= 0) {
      ticksPerFrame = 8467200000; // Default 30fps
    }
    var fps = TICKS_PER_SECOND / ticksPerFrame;
    var secondsPerFrame = ticksPerFrame / TICKS_PER_SECOND;
    var frameWidth = 1920;
    var frameHeight = 1080;
    var videoDisplayFormat = seq.videoDisplayFormat || 104;

    try {
      if (seq.frameSizeHorizontal) frameWidth = Number(seq.frameSizeHorizontal);
      if (seq.frameSizeVertical) frameHeight = Number(seq.frameSizeVertical);
    } catch (_) {}

    try {
      if (typeof seq.getSettings === "function") {
        var settings = seq.getSettings();
        if (settings) {
          if (settings.videoFrameWidth) frameWidth = Number(settings.videoFrameWidth);
          if (settings.videoFrameHeight) frameHeight = Number(settings.videoFrameHeight);
          if (settings.videoDisplayFormat) videoDisplayFormat = Number(settings.videoDisplayFormat);
        }
      }
    } catch (_) {}

    var dropFrame = videoDisplayFormat === 102 || videoDisplayFormat === 106;
    return {
      fps: Number(fps.toFixed(4)),
      ticksPerFrame: ticksPerFrame,
      secondsPerFrame: secondsPerFrame,
      frameWidth: frameWidth,
      frameHeight: frameHeight,
      videoDisplayFormat: videoDisplayFormat,
      dropFrame: dropFrame
    };
  },

  _secondsToTimecode: function (seconds, fpsInfo) {
    var fps = fpsInfo.fps || 30;
    var nominalFps = Math.round(fps);
    if (nominalFps <= 0) nominalFps = 30;
    var frameIndex = Math.round(seconds * fps);
    var frames = frameIndex % nominalFps;
    var totalSeconds = Math.floor(frameIndex / nominalFps);
    var secs = totalSeconds % 60;
    var totalMinutes = Math.floor(totalSeconds / 60);
    var mins = totalMinutes % 60;
    var hours = Math.floor(totalMinutes / 60);
    var sep = fpsInfo.dropFrame ? ";" : ":";
    function pad2(n) {
      return n < 10 ? "0" + n : String(n);
    }
    return pad2(hours) + sep + pad2(mins) + sep + pad2(secs) + sep + pad2(frames);
  },

  _makeTime: function (seconds) {
    var t = new Time();
    t.seconds = Number(seconds);
    return t;
  },

  _classifyProjectItemType: function (item) {
    if (!item) return "UNKNOWN";
    try {
      if (item.type === 2 || (typeof ProjectItemType !== "undefined" && item.type === ProjectItemType.BIN)) {
        return "BIN";
      }
    } catch (_) {}
    try {
      if (typeof item.isSequence === "function" && item.isSequence()) {
        return "SEQUENCE";
      }
    } catch (_) {}
    return "FOOTAGE";
  },

  _serializeProjectItem: function (item) {
    if (!item) return null;
    var itemType = this._classifyProjectItemType(item);
    var mediaPath = "";
    var isOffline = false;
    var hasProxy = false;
    try {
      if (itemType === "FOOTAGE" && typeof item.getMediaPath === "function") {
        mediaPath = String(item.getMediaPath() || "");
      }
    } catch (_) {}
    try {
      if (typeof item.isOffline === "function") {
        isOffline = Boolean(item.isOffline());
      }
    } catch (_) {}
    try {
      if (typeof item.hasProxy === "function") {
        hasProxy = Boolean(item.hasProxy());
      }
    } catch (_) {}

    return {
      nodeId: String(item.nodeId || ""),
      name: String(item.name || ""),
      treePath: String(item.treePath || ""),
      type: itemType,
      rawType: item.type,
      mediaPath: mediaPath,
      isOffline: isOffline,
      hasProxy: hasProxy,
      childCount: item.children ? item.children.numItems : 0
    };
  },

  _findBinByPath: function (binPath) {
    var proj = this._requireProject();
    if (!binPath || String(binPath).length === 0) {
      return proj.rootItem;
    }
    var parts = String(binPath).replace(/\\/g, "/").split("/");
    var current = proj.rootItem;
    for (var p = 0; p < parts.length; p++) {
      var part = parts[p];
      if (!part) continue;
      var found = null;
      for (var i = 0; i < current.children.numItems; i++) {
        var child = current.children[i];
        if (child && this._classifyProjectItemType(child) === "BIN" && child.name === part) {
          found = child;
          break;
        }
      }
      if (!found) {
        return null;
      }
      current = found;
    }
    return current;
  },

  _findProjectItem: function (criteria) {
    var proj = this._requireProject();
    var targetNodeId = criteria.project_item_node_id ? String(criteria.project_item_node_id) : "";
    var targetName = criteria.project_item_name ? String(criteria.project_item_name).toLowerCase() : "";
    var targetPath = criteria.media_path ? String(criteria.media_path).toLowerCase().replace(/\//g, "\\") : "";
    var self = this;

    function searchFolder(folder) {
      if (!folder || !folder.children) return null;
      for (var i = 0; i < folder.children.numItems; i++) {
        var item = folder.children[i];
        if (!item) continue;
        if (targetNodeId && String(item.nodeId) === targetNodeId) {
          return item;
        }
        var itemType = self._classifyProjectItemType(item);
        if (itemType !== "BIN") {
          if (targetName && String(item.name).toLowerCase() === targetName) {
            return item;
          }
          if (targetPath && typeof item.getMediaPath === "function") {
            var mp = String(item.getMediaPath() || "").toLowerCase().replace(/\//g, "\\");
            if (mp === targetPath) {
              return item;
            }
          }
        }
        if (itemType === "BIN") {
          var sub = searchFolder(item);
          if (sub) return sub;
        }
      }
      return null;
    }

    return searchFolder(proj.rootItem);
  },

  _serializeClip: function (clip, trackType, trackIndex, clipIndex, fpsInfo) {
    if (!clip) return null;
    var startSec = clip.start ? Number(clip.start.seconds) : 0;
    var endSec = clip.end ? Number(clip.end.seconds) : 0;
    var durSec = clip.duration ? Number(clip.duration.seconds) : endSec - startSec;
    var inSec = clip.inPoint ? Number(clip.inPoint.seconds) : 0;
    var outSec = clip.outPoint ? Number(clip.outPoint.seconds) : 0;

    var speed = 1;
    var isReversed = false;
    var isSelected = false;
    var isDisabled = false;
    try {
      if (typeof clip.getSpeed === "function") speed = Number(clip.getSpeed());
    } catch (_) {}
    try {
      if (typeof clip.isSpeedReversed === "function") isReversed = Boolean(clip.isSpeedReversed());
    } catch (_) {}
    try {
      if (typeof clip.isSelected === "function") isSelected = Boolean(clip.isSelected());
    } catch (_) {}
    try {
      if (typeof clip.disabled !== "undefined") isDisabled = Boolean(clip.disabled);
    } catch (_) {}

    var projItemInfo = null;
    try {
      if (clip.projectItem) {
        projItemInfo = {
          nodeId: String(clip.projectItem.nodeId || ""),
          name: String(clip.projectItem.name || ""),
          mediaPath:
            typeof clip.projectItem.getMediaPath === "function"
              ? String(clip.projectItem.getMediaPath() || "")
              : ""
        };
      }
    } catch (_) {}

    return {
      nodeId: String(clip.nodeId || ""),
      name: String(clip.name || ""),
      trackType: trackType,
      trackIndex: trackIndex,
      clipIndex: clipIndex,
      startSeconds: Number(startSec.toFixed(6)),
      startTicks: clip.start ? String(clip.start.ticks) : "0",
      startTimecode: fpsInfo ? this._secondsToTimecode(startSec, fpsInfo) : null,
      endSeconds: Number(endSec.toFixed(6)),
      endTicks: clip.end ? String(clip.end.ticks) : "0",
      endTimecode: fpsInfo ? this._secondsToTimecode(endSec, fpsInfo) : null,
      durationSeconds: Number(durSec.toFixed(6)),
      inPointSeconds: Number(inSec.toFixed(6)),
      inPointTicks: clip.inPoint ? String(clip.inPoint.ticks) : "0",
      outPointSeconds: Number(outSec.toFixed(6)),
      outPointTicks: clip.outPoint ? String(clip.outPoint.ticks) : "0",
      speed: speed,
      isSpeedReversed: isReversed,
      isSelected: isSelected,
      enabled: !isDisabled,
      disabled: isDisabled,
      projectItem: projItemInfo
    };
  },

  _resolveTimelineClip: function (seq, params) {
    var targetNodeId = params.clip_node_id ? String(params.clip_node_id) : "";
    var targetTrackType = params.track_type ? String(params.track_type).toLowerCase() : "";
    var hasTrackIdx = typeof params.track_index === "number";
    var hasClipIdx = typeof params.clip_index === "number";
    var targetName = params.clip_name ? String(params.clip_name).toLowerCase() : "";

    if (targetTrackType && hasTrackIdx && hasClipIdx) {
      var group = targetTrackType === "audio" ? seq.audioTracks : seq.videoTracks;
      if (params.track_index < 0 || params.track_index >= group.numTracks) {
        throw new Error(
          "Track index " + params.track_index + " out of range for " + targetTrackType + " tracks (total: " + group.numTracks + ")."
        );
      }
      var track = group[params.track_index];
      if (params.clip_index < 0 || params.clip_index >= track.clips.numItems) {
        throw new Error(
          "Clip index " + params.clip_index + " out of range on " + targetTrackType + " track " + params.track_index + " (total clips: " + track.clips.numItems + ")."
        );
      }
      var directClip = track.clips[params.clip_index];
      if (targetNodeId && String(directClip.nodeId) !== targetNodeId) {
        // Fall through to nodeId search if indices shifted
      } else {
        return {
          clip: directClip,
          track: track,
          trackType: targetTrackType,
          trackIndex: params.track_index,
          clipIndex: params.clip_index
        };
      }
    }

    var groups = [
      { type: "video", tracks: seq.videoTracks },
      { type: "audio", tracks: seq.audioTracks }
    ];

    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      if (targetTrackType && grp.type !== targetTrackType) continue;
      for (var t = 0; t < grp.tracks.numTracks; t++) {
        if (hasTrackIdx && t !== params.track_index) continue;
        var trk = grp.tracks[t];
        for (var c = 0; c < trk.clips.numItems; c++) {
          var clp = trk.clips[c];
          if (!clp) continue;
          if (targetNodeId && String(clp.nodeId) === targetNodeId) {
            return {
              clip: clp,
              track: trk,
              trackType: grp.type,
              trackIndex: t,
              clipIndex: c
            };
          }
          if (!targetNodeId && targetName && String(clp.name).toLowerCase() === targetName) {
            return {
              clip: clp,
              track: trk,
              trackType: grp.type,
              trackIndex: t,
              clipIndex: c
            };
          }
        }
      }
    }

    throw new Error("Could not find matching clip on the active sequence timeline.");
  },

  _resolveClipComponent: function (clip, params) {
    if (!clip || !clip.components) {
      throw new Error("Clip does not expose any effect components.");
    }
    if (typeof params.component_index === "number") {
      if (params.component_index < 0 || params.component_index >= clip.components.numItems) {
        throw new Error(
          "component_index " + params.component_index + " out of range (total components: " + clip.components.numItems + ")."
        );
      }
      return {
        component: clip.components[params.component_index],
        componentIndex: params.component_index
      };
    }
    var targetName = params.component_name ? String(params.component_name).toLowerCase() : "";
    for (var i = 0; i < clip.components.numItems; i++) {
      var comp = clip.components[i];
      if (!comp) continue;
      var disp = String(comp.displayName || "").toLowerCase();
      var match = String(comp.matchName || "").toLowerCase();
      if (disp === targetName || match === targetName || match.indexOf(targetName) !== -1) {
        return { component: comp, componentIndex: i };
      }
    }
    throw new Error("Component '" + (params.component_name || "") + "' not found on clip '" + clip.name + "'.");
  },

  _resolveComponentProperty: function (component, params) {
    if (!component || !component.properties) {
      throw new Error("Component does not have accessible properties.");
    }
    if (typeof params.property_index === "number") {
      if (params.property_index < 0 || params.property_index >= component.properties.numItems) {
        throw new Error(
          "property_index " + params.property_index + " out of range on component '" + component.displayName + "'."
        );
      }
      return {
        param: component.properties[params.property_index],
        propertyIndex: params.property_index
      };
    }
    var targetProp = params.property_name ? String(params.property_name).toLowerCase() : "";
    for (var j = 0; j < component.properties.numItems; j++) {
      var prop = component.properties[j];
      if (!prop) continue;
      var pName = String(prop.displayName || "").toLowerCase();
      if (pName === targetProp) {
        return { param: prop, propertyIndex: j };
      }
    }
    throw new Error("Property '" + (params.property_name || "") + "' not found on component '" + component.displayName + "'.");
  },

  _safeReadParamValue: function (param) {
    try {
      return param.getValue();
    } catch (_) {
      return null;
    }
  },

  _safeGetKeys: function (param) {
    try {
      if (typeof param.isTimeVarying === "function" && !param.isTimeVarying()) {
        return [];
      }
      if (typeof param.getKeys === "function") {
        var keys = param.getKeys();
        if (keys && keys.length) {
          return keys;
        }
      }
    } catch (_) {}
    return [];
  },

  _computeKeyframeInternalSeconds: function (clip, timeSeconds, timeReference) {
    var ref = timeReference || "clip_relative";
    var inPointSec = clip.inPoint ? Number(clip.inPoint.seconds) : 0;
    var clipStartSec = clip.start ? Number(clip.start.seconds) : 0;
    if (ref === "source") {
      return Number(timeSeconds);
    }
    if (ref === "timeline") {
      return inPointSec + (Number(timeSeconds) - clipStartSec);
    }
    // Default: clip_relative (0 = start of clip on timeline)
    return inPointSec + Number(timeSeconds);
  },

  _serializeKeyframesList: function (clip, param) {
    var keys = this._safeGetKeys(param);
    var inPointSec = clip.inPoint ? Number(clip.inPoint.seconds) : 0;
    var clipStartSec = clip.start ? Number(clip.start.seconds) : 0;
    var out = [];
    for (var k = 0; k < keys.length; k++) {
      var keyTime = keys[k];
      if (!keyTime) continue;
      var srcSec = Number(keyTime.seconds);
      var relSec = srcSec - inPointSec;
      var tlSec = clipStartSec + relSec;
      var val = null;
      try {
        if (typeof param.getValueAtKey === "function") {
          val = param.getValueAtKey(keyTime);
        } else if (typeof param.getValueAtTime === "function") {
          val = param.getValueAtTime(keyTime);
        }
      } catch (_) {
        try {
          if (typeof param.getValueAtTime === "function") {
            val = param.getValueAtTime(keyTime);
          }
        } catch (_) {}
      }
      out.push({
        index: k,
        sourceSeconds: Number(srcSec.toFixed(6)),
        clipRelativeSeconds: Number(relSec.toFixed(6)),
        timelineSeconds: Number(tlSec.toFixed(6)),
        ticks: String(keyTime.ticks),
        value: val
      });
    }
    return out;
  },

  _bindEncoderEvents: function () {
    if (this.encoderBound) return;
    if (typeof app.encoder === "undefined" || !app.encoder || typeof app.encoder.bind !== "function") {
      return;
    }
    var self = this;
    try {
      app.encoder.bind("onEncoderJobQueued", function (jobID) {
        var id = String(jobID);
        if (!self.exportJobs[id]) self.exportJobs[id] = { jobId: id };
        self.exportJobs[id].status = "queued";
      });
      app.encoder.bind("onEncoderJobProgress", function (jobID, progress) {
        var id = String(jobID);
        if (!self.exportJobs[id]) self.exportJobs[id] = { jobId: id };
        self.exportJobs[id].status = "encoding";
        self.exportJobs[id].progress = Number(progress);
      });
      app.encoder.bind("onEncoderJobComplete", function (jobID, outputFilePath) {
        var id = String(jobID);
        if (!self.exportJobs[id]) self.exportJobs[id] = { jobId: id };
        self.exportJobs[id].status = "completed";
        self.exportJobs[id].progress = 1.0;
        self.exportJobs[id].outputFilePath = String(outputFilePath || "");
      });
      app.encoder.bind("onEncoderJobError", function (jobID, errorMessage) {
        var id = String(jobID);
        if (!self.exportJobs[id]) self.exportJobs[id] = { jobId: id };
        self.exportJobs[id].status = "error";
        self.exportJobs[id].error = String(errorMessage || "Encoder error");
      });
      app.encoder.bind("onEncoderJobCanceled", function (jobID) {
        var id = String(jobID);
        if (!self.exportJobs[id]) self.exportJobs[id] = { jobId: id };
        self.exportJobs[id].status = "canceled";
      });
      this.encoderBound = true;
    } catch (_) {}
  },

  // --------------------------------------------------------------------------
  // Action Handlers
  // --------------------------------------------------------------------------
  handle_ping: function () {
    var open = false;
    try {
      open = Boolean(app.isDocumentOpen && app.isDocumentOpen() && app.project);
    } catch (_) {
      open = Boolean(app.project && app.project.name);
    }
    return {
      hostApplication: "Adobe Premiere Pro",
      hostVersion: String(app.version),
      hostBuild: String(app.build),
      isDocumentOpen: open,
      projectName: open && app.project ? String(app.project.name || "") : null,
      projectPath: open && app.project ? String(app.project.path || "") : null,
      activeSequenceName:
        open && app.project && app.project.activeSequence
          ? String(app.project.activeSequence.name || "")
          : null
    };
  },

  handle_get_project_info: function () {
    var proj = this._requireProject();
    var rootChildren = proj.rootItem && proj.rootItem.children ? proj.rootItem.children : null;
    var counts = { totalRootItems: 0, footage: 0, bins: 0, sequences: 0 };
    if (rootChildren) {
      counts.totalRootItems = rootChildren.numItems;
      for (var i = 0; i < rootChildren.numItems; i++) {
        var t = this._classifyProjectItemType(rootChildren[i]);
        if (t === "BIN") counts.bins++;
        else if (t === "SEQUENCE") counts.sequences++;
        else counts.footage++;
      }
    }
    var proxiesEnabled = false;
    try {
      if (typeof app.getEnableProxies === "function") {
        proxiesEnabled = Boolean(app.getEnableProxies());
      }
    } catch (_) {}

    var activeSeq = proj.activeSequence;
    return {
      name: String(proj.name || ""),
      path: String(proj.path || ""),
      documentID: String(proj.documentID || ""),
      isSaved: Boolean(proj.path && String(proj.path).length > 0),
      proxiesEnabled: proxiesEnabled,
      sequenceCount: proj.sequences ? proj.sequences.numSequences : 0,
      activeSequence: activeSeq
        ? {
            name: String(activeSeq.name || ""),
            sequenceID: String(activeSeq.sequenceID || ""),
            videoTrackCount: activeSeq.videoTracks ? activeSeq.videoTracks.numTracks : 0,
            audioTrackCount: activeSeq.audioTracks ? activeSeq.audioTracks.numTracks : 0
          }
        : null,
      rootItemCounts: counts
    };
  },

  handle_get_active_sequence: function () {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var zeroSec = seq.zeroPoint ? Number(seq.zeroPoint.seconds) : 0;
    var endSec = seq.end ? Number(seq.end.seconds) : 0;
    var durationSec = endSec - zeroSec;
    var cti = seq.getPlayerPosition ? seq.getPlayerPosition() : null;
    var ctiSec = cti ? Number(cti.seconds) : 0;

    var inPointSec = null;
    var outPointSec = null;
    try {
      var inVal = seq.getInPoint();
      if (String(inVal) !== "-400000") inPointSec = Number(inVal);
      var outVal = seq.getOutPoint();
      if (String(outVal) !== "-400000") outPointSec = Number(outVal);
    } catch (_) {}

    var videoTracksSummary = [];
    for (var v = 0; v < seq.videoTracks.numTracks; v++) {
      var vt = seq.videoTracks[v];
      videoTracksSummary.push({
        trackIndex: v,
        name: String(vt.name || "Video " + (v + 1)),
        clipCount: vt.clips ? vt.clips.numItems : 0,
        transitionCount: vt.transitions ? vt.transitions.numItems : 0,
        isMuted: typeof vt.isMuted === "function" ? Boolean(vt.isMuted()) : false,
        isTargeted: typeof vt.isTargeted === "function" ? Boolean(vt.isTargeted()) : false
      });
    }

    var audioTracksSummary = [];
    for (var a = 0; a < seq.audioTracks.numTracks; a++) {
      var at = seq.audioTracks[a];
      audioTracksSummary.push({
        trackIndex: a,
        name: String(at.name || "Audio " + (a + 1)),
        clipCount: at.clips ? at.clips.numItems : 0,
        transitionCount: at.transitions ? at.transitions.numItems : 0,
        isMuted: typeof at.isMuted === "function" ? Boolean(at.isMuted()) : false,
        isTargeted: typeof at.isTargeted === "function" ? Boolean(at.isTargeted()) : false
      });
    }

    return {
      name: String(seq.name || ""),
      sequenceID: String(seq.sequenceID || ""),
      id: seq.id !== undefined ? seq.id : null,
      frameSizeHorizontal: fpsInfo.frameWidth,
      frameSizeVertical: fpsInfo.frameHeight,
      fps: fpsInfo.fps,
      timebaseTicksPerFrame: String(fpsInfo.ticksPerFrame),
      zeroPointSeconds: Number(zeroSec.toFixed(6)),
      endSeconds: Number(endSec.toFixed(6)),
      durationSeconds: Number(durationSec.toFixed(6)),
      durationTimecode: this._secondsToTimecode(durationSec, fpsInfo),
      playerPositionSeconds: Number(ctiSec.toFixed(6)),
      playerPositionTicks: cti ? String(cti.ticks) : "0",
      playerPositionTimecode: this._secondsToTimecode(ctiSec, fpsInfo),
      inPointSeconds: inPointSec,
      outPointSeconds: outPointSec,
      videoTrackCount: seq.videoTracks.numTracks,
      audioTrackCount: seq.audioTracks.numTracks,
      videoTracks: videoTracksSummary,
      audioTracks: audioTracksSummary
    };
  },

  handle_get_sequence_settings: function (params) {
    var proj = this._requireProject();
    var seq = proj.activeSequence;
    if (params.sequence_id || params.sequence_name) {
      seq = null;
      for (var i = 0; i < proj.sequences.numSequences; i++) {
        var candidate = proj.sequences[i];
        if (
          (params.sequence_id && String(candidate.sequenceID) === String(params.sequence_id)) ||
          (params.sequence_name && String(candidate.name) === String(params.sequence_name))
        ) {
          seq = candidate;
          break;
        }
      }
      if (!seq) {
        throw new Error("Requested sequence not found in project.");
      }
    }
    if (!seq) {
      throw new Error("No active sequence available.");
    }

    var fpsInfo = this._getSequenceFpsInfo(seq);
    var rawSettings = null;
    try {
      if (typeof seq.getSettings === "function") {
        rawSettings = seq.getSettings();
      }
    } catch (_) {}

    return {
      sequenceName: String(seq.name || ""),
      sequenceID: String(seq.sequenceID || ""),
      frameWidth: rawSettings && rawSettings.videoFrameWidth ? Number(rawSettings.videoFrameWidth) : fpsInfo.frameWidth,
      frameHeight: rawSettings && rawSettings.videoFrameHeight ? Number(rawSettings.videoFrameHeight) : fpsInfo.frameHeight,
      fps: fpsInfo.fps,
      secondsPerFrame: Number(fpsInfo.secondsPerFrame.toFixed(6)),
      ticksPerFrame: String(fpsInfo.ticksPerFrame),
      videoDisplayFormat: rawSettings ? rawSettings.videoDisplayFormat : seq.videoDisplayFormat,
      videoFieldType: rawSettings ? rawSettings.videoFieldType : null,
      pixelAspectRatioNumerator: rawSettings ? rawSettings.videoPixelAspectRatio : null,
      audioSampleRate: rawSettings && rawSettings.audioSampleRate ? Number(rawSettings.audioSampleRate.seconds) : null,
      audioDisplayFormat: rawSettings ? rawSettings.audioDisplayFormat : seq.audioDisplayFormat,
      audioChannelType: rawSettings ? rawSettings.audioChannelType : null,
      audioChannelCount: rawSettings ? rawSettings.audioChannelCount : null,
      workingColorSpace: rawSettings && rawSettings.workingColorSpace ? String(rawSettings.workingColorSpace) : null,
      previewFileFormat: rawSettings && rawSettings.previewFileFormat ? String(rawSettings.previewFileFormat) : null,
      previewFrameWidth: rawSettings ? rawSettings.previewFrameWidth : null,
      previewFrameHeight: rawSettings ? rawSettings.previewFrameHeight : null
    };
  },

  handle_list_sequences: function () {
    var proj = this._requireProject();
    var activeId = proj.activeSequence ? String(proj.activeSequence.sequenceID) : "";
    var list = [];
    for (var i = 0; i < proj.sequences.numSequences; i++) {
      var s = proj.sequences[i];
      if (!s) continue;
      var fpsInfo = this._getSequenceFpsInfo(s);
      var vClips = 0;
      for (var v = 0; v < s.videoTracks.numTracks; v++) {
        vClips += s.videoTracks[v].clips.numItems;
      }
      var aClips = 0;
      for (var a = 0; a < s.audioTracks.numTracks; a++) {
        aClips += s.audioTracks[a].clips.numItems;
      }
      var zeroSec = s.zeroPoint ? Number(s.zeroPoint.seconds) : 0;
      var endSec = s.end ? Number(s.end.seconds) : 0;
      list.push({
        index: i,
        name: String(s.name || ""),
        sequenceID: String(s.sequenceID || ""),
        id: s.id !== undefined ? s.id : null,
        isActive: String(s.sequenceID) === activeId,
        frameWidth: fpsInfo.frameWidth,
        frameHeight: fpsInfo.frameHeight,
        fps: fpsInfo.fps,
        durationSeconds: Number((endSec - zeroSec).toFixed(6)),
        videoTrackCount: s.videoTracks.numTracks,
        audioTrackCount: s.audioTracks.numTracks,
        videoClipCount: vClips,
        audioClipCount: aClips
      });
    }
    return {
      sequenceCount: list.length,
      activeSequenceID: activeId || null,
      sequences: list
    };
  },

  handle_list_project_items: function (params) {
    var startBin = this._findBinByPath(params.bin_path);
    if (!startBin) {
      throw new Error("Bin path not found in project: " + params.bin_path);
    }
    var filterType = (params.item_type || "all").toUpperCase();
    var limit = params.limit || 200;
    var recursive = params.recursive !== false;
    var results = [];
    var self = this;

    function walk(folder) {
      if (!folder || !folder.children) return;
      for (var i = 0; i < folder.children.numItems; i++) {
        if (results.length >= limit) return;
        var item = folder.children[i];
        if (!item) continue;
        var info = self._serializeProjectItem(item);
        if (filterType === "ALL" || info.type === filterType) {
          results.push(info);
        }
        if (recursive && info.type === "BIN") {
          walk(item);
        }
      }
    }

    walk(startBin);
    return {
      binPath: params.bin_path || "/",
      count: results.length,
      items: results
    };
  },

  handle_save_project: function (params) {
    var proj = this._requireProject();
    if (params.save_as_path) {
      proj.saveAs(params.save_as_path);
    } else {
      if (!proj.path || String(proj.path).length === 0) {
        throw new Error("Project has never been saved to disk. Provide save_as_path to save it.");
      }
      proj.save();
    }
    var savedPath = String(app.project.path || params.save_as_path || "");
    var savedFile = new File(savedPath);
    if (!savedFile.exists) {
      throw new Error("Save operation completed in ExtendScript, but file was not found at: " + savedPath);
    }
    return {
      saved: true,
      projectName: String(app.project.name || ""),
      projectPath: savedFile.fsName
    };
  },

  handle_create_sequence_from_preset: function (params) {
    var proj = this._requireProject();
    var beforeCount = proj.sequences.numSequences;
    var existingIds = {};
    for (var i = 0; i < beforeCount; i++) {
      existingIds[String(proj.sequences[i].sequenceID)] = true;
    }

    var usedMethod = "qe.project.newSequence";
    try {
      QEAdapter.createSequenceFromPreset(params.sequence_name, params.preset_path);
    } catch (qeErr) {
      // Fallback to standard DOM createNewSequence if QE fails
      usedMethod = "app.project.createNewSequence";
      proj.createNewSequence(params.sequence_name, "seq_" + new Date().getTime());
    }

    var afterCount = proj.sequences.numSequences;
    var createdSeq = null;
    for (var j = 0; j < afterCount; j++) {
      var seq = proj.sequences[j];
      if (!existingIds[String(seq.sequenceID)]) {
        createdSeq = seq;
        break;
      }
    }
    if (!createdSeq && proj.activeSequence && proj.activeSequence.name === params.sequence_name) {
      createdSeq = proj.activeSequence;
    }
    if (!createdSeq) {
      throw new Error("Sequence creation did not produce a verifiable new sequence in app.project.sequences.");
    }

    var fpsInfo = this._getSequenceFpsInfo(createdSeq);
    return {
      created: true,
      methodUsed: usedMethod,
      presetPath: params.preset_path,
      sequence: {
        name: String(createdSeq.name),
        sequenceID: String(createdSeq.sequenceID),
        frameWidth: fpsInfo.frameWidth,
        frameHeight: fpsInfo.frameHeight,
        fps: fpsInfo.fps,
        videoTrackCount: createdSeq.videoTracks.numTracks,
        audioTrackCount: createdSeq.audioTracks.numTracks
      }
    };
  },

  handle_import_media: function (params) {
    var proj = this._requireProject();
    var targetBin = proj.rootItem;

    if (params.target_bin_name && String(params.target_bin_name).length > 0) {
      var foundBin = this._findBinByPath(params.target_bin_name);
      if (!foundBin && params.create_bin_if_missing !== false) {
        proj.rootItem.createBin(params.target_bin_name);
        foundBin = this._findBinByPath(params.target_bin_name);
      }
      if (!foundBin) {
        throw new Error("Target bin '" + params.target_bin_name + "' does not exist.");
      }
      targetBin = foundBin;
    }

    var existingNodeIds = {};
    for (var i = 0; i < targetBin.children.numItems; i++) {
      var child = targetBin.children[i];
      if (child) existingNodeIds[String(child.nodeId)] = true;
    }

    var importOk = proj.importFiles(
      params.file_paths,
      true, // suppressWarnings
      targetBin,
      Boolean(params.import_as_numbered_stills)
    );

    var importedItems = [];
    for (var j = 0; j < targetBin.children.numItems; j++) {
      var item = targetBin.children[j];
      if (item && !existingNodeIds[String(item.nodeId)]) {
        importedItems.push(this._serializeProjectItem(item));
      }
    }

    if (importedItems.length === 0) {
      throw new Error(
        "app.project.importFiles returned " +
          String(importOk) +
          ", but no new project items were verified in target bin '" +
          targetBin.name +
          "'."
      );
    }

    return {
      importedCount: importedItems.length,
      targetBinName: String(targetBin.name || "Root"),
      importedItems: importedItems
    };
  },

  handle_search_project_media: function (params) {
    var proj = this._requireProject();
    var q = String(params.query || "").toLowerCase();
    var filterType = String(params.item_type || "all").toUpperCase();
    var matches = [];
    var self = this;

    function search(folder) {
      if (!folder || !folder.children) return;
      for (var i = 0; i < folder.children.numItems; i++) {
        var item = folder.children[i];
        if (!item) continue;
        var info = self._serializeProjectItem(item);
        var nameMatch = info.name.toLowerCase().indexOf(q) !== -1;
        var pathMatch = info.mediaPath && info.mediaPath.toLowerCase().indexOf(q) !== -1;
        if ((nameMatch || pathMatch) && (filterType === "ALL" || info.type === filterType)) {
          matches.push(info);
        }
        if (info.type === "BIN") {
          search(item);
        }
      }
    }

    search(proj.rootItem);
    return {
      query: params.query,
      matchCount: matches.length,
      items: matches
    };
  },

  handle_get_selected_project_items: function () {
    var proj = this._requireProject();
    var selected = [];
    try {
      if (typeof app.getProjectViewIDs === "function" && typeof app.getProjectViewSelection === "function") {
        var viewIDs = app.getProjectViewIDs();
        if (viewIDs && viewIDs.length > 0) {
          var sel = app.getProjectViewSelection(viewIDs[0]);
          if (sel && sel.length) {
            selected = sel;
          }
        }
      }
    } catch (_) {}

    if ((!selected || selected.length === 0) && this.selectedProjectItemsCache && this.selectedProjectItemsCache.length > 0) {
      selected = this.selectedProjectItemsCache;
    }

    var serialized = [];
    for (var i = 0; i < selected.length; i++) {
      if (selected[i]) {
        serialized.push(this._serializeProjectItem(selected[i]));
      }
    }
    return {
      selectedCount: serialized.length,
      items: serialized
    };
  },

  handle_get_selected_timeline_clips: function () {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var selectedClips = [];

    var groups = [
      { type: "video", tracks: seq.videoTracks },
      { type: "audio", tracks: seq.audioTracks }
    ];

    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      for (var t = 0; t < grp.tracks.numTracks; t++) {
        var trk = grp.tracks[t];
        for (var c = 0; c < trk.clips.numItems; c++) {
          var clip = trk.clips[c];
          if (clip && typeof clip.isSelected === "function" && clip.isSelected()) {
            selectedClips.push(this._serializeClip(clip, grp.type, t, c, fpsInfo));
          }
        }
      }
    }

    return {
      sequenceName: String(seq.name),
      selectedClipCount: selectedClips.length,
      clips: selectedClips
    };
  },

  handle_get_track_information: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var trackType = params.track_type || "all";
    var hasSpecificIndex = typeof params.track_index === "number";

    var result = {
      sequenceName: String(seq.name),
      videoTracks: [],
      audioTracks: []
    };

    if (trackType === "all" || trackType === "video") {
      for (var v = 0; v < seq.videoTracks.numTracks; v++) {
        if (hasSpecificIndex && v !== params.track_index) continue;
        var vt = seq.videoTracks[v];
        var vClips = [];
        for (var vc = 0; vc < vt.clips.numItems; vc++) {
          vClips.push(this._serializeClip(vt.clips[vc], "video", v, vc, fpsInfo));
        }
        result.videoTracks.push({
          trackType: "video",
          trackIndex: v,
          name: String(vt.name || "Video " + (v + 1)),
          id: vt.id !== undefined ? vt.id : v,
          isMuted: typeof vt.isMuted === "function" ? Boolean(vt.isMuted()) : false,
          isTargeted: typeof vt.isTargeted === "function" ? Boolean(vt.isTargeted()) : false,
          isLocked: typeof vt.isLocked === "function" ? Boolean(vt.isLocked()) : false,
          clipCount: vClips.length,
          transitionCount: vt.transitions ? vt.transitions.numItems : 0,
          clips: vClips
        });
      }
    }

    if (trackType === "all" || trackType === "audio") {
      for (var a = 0; a < seq.audioTracks.numTracks; a++) {
        if (hasSpecificIndex && a !== params.track_index) continue;
        var at = seq.audioTracks[a];
        var aClips = [];
        for (var ac = 0; ac < at.clips.numItems; ac++) {
          aClips.push(this._serializeClip(at.clips[ac], "audio", a, ac, fpsInfo));
        }
        result.audioTracks.push({
          trackType: "audio",
          trackIndex: a,
          name: String(at.name || "Audio " + (a + 1)),
          id: at.id !== undefined ? at.id : a,
          isMuted: typeof at.isMuted === "function" ? Boolean(at.isMuted()) : false,
          isTargeted: typeof at.isTargeted === "function" ? Boolean(at.isTargeted()) : false,
          isLocked: typeof at.isLocked === "function" ? Boolean(at.isLocked()) : false,
          clipCount: aClips.length,
          transitionCount: at.transitions ? at.transitions.numItems : 0,
          clips: aClips
        });
      }
    }

    return result;
  },

  handle_get_clip_information: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var baseInfo = this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo);

    var components = [];
    if (clip.components) {
      for (var i = 0; i < clip.components.numItems; i++) {
        var comp = clip.components[i];
        if (comp) {
          components.push({
            componentIndex: i,
            displayName: String(comp.displayName || ""),
            matchName: String(comp.matchName || ""),
            propertyCount: comp.properties ? comp.properties.numItems : 0
          });
        }
      }
    }

    var linkedItems = [];
    try {
      if (typeof clip.getLinkedItems === "function") {
        var linked = clip.getLinkedItems();
        if (linked) {
          for (var l = 0; l < linked.numItems; l++) {
            var li = linked[l];
            if (li) {
              linkedItems.push({
                nodeId: String(li.nodeId || ""),
                name: String(li.name || ""),
                type: String(li.type || "")
              });
            }
          }
        }
      }
    } catch (_) {}

    baseInfo.components = components;
    baseInfo.linkedItems = linkedItems;
    return baseInfo;
  },

  handle_place_media_on_timeline: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var projectItem = this._findProjectItem(params);
    if (!projectItem) {
      throw new Error("Could not find specified project item in the open Premiere Pro project.");
    }
    var itemType = this._classifyProjectItemType(projectItem);
    if (itemType === "BIN") {
      throw new Error("Cannot place a bin directly onto the timeline: " + projectItem.name);
    }

    var trackGroup = params.track_type === "audio" ? seq.audioTracks : seq.videoTracks;
    if (params.track_index < 0 || params.track_index >= trackGroup.numTracks) {
      throw new Error(
        "Target " +
          params.track_type +
          " track index " +
          params.track_index +
          " does not exist (available tracks: " +
          trackGroup.numTracks +
          ")."
      );
    }
    var targetTrack = trackGroup[params.track_index];
    var startSeconds = Number(params.start_time_seconds || 0);

    // Check for overlap when edit_mode === "overwrite"
    if (params.edit_mode === "overwrite" && !params.confirm_overwrite) {
      for (var i = 0; i < targetTrack.clips.numItems; i++) {
        var existing = targetTrack.clips[i];
        if (existing && existing.start.seconds <= startSeconds && existing.end.seconds > startSeconds + 0.001) {
          throw new Error(
            "Overwriting at " +
              startSeconds +
              "s on " +
              params.track_type +
              " track " +
              params.track_index +
              " would overwrite existing clip '" +
              existing.name +
              "' (" +
              existing.start.seconds.toFixed(2) +
              "s - " +
              existing.end.seconds.toFixed(2) +
              "s). Pass confirm_overwrite=true or use edit_mode='insert'."
          );
        }
      }
    }

    var existingNodeIds = {};
    for (var c = 0; c < targetTrack.clips.numItems; c++) {
      var clp = targetTrack.clips[c];
      if (clp) existingNodeIds[String(clp.nodeId)] = true;
    }

    if (params.edit_mode === "insert") {
      targetTrack.insertClip(projectItem, startSeconds);
    } else {
      targetTrack.overwriteClip(projectItem, startSeconds);
    }

    // Locate the newly placed clip on targetTrack (or audio track if audio-only media was placed via videoTrack.insertClip)
    var placedClipInfo = null;
    for (var k = 0; k < targetTrack.clips.numItems; k++) {
      var candidate = targetTrack.clips[k];
      if (candidate && !existingNodeIds[String(candidate.nodeId)]) {
        placedClipInfo = this._serializeClip(candidate, params.track_type, params.track_index, k, fpsInfo);
        break;
      }
    }

    // Fallback match by start time and projectItem nodeId
    if (!placedClipInfo) {
      for (var m = 0; m < targetTrack.clips.numItems; m++) {
        var cand = targetTrack.clips[m];
        if (
          cand &&
          Math.abs(Number(cand.start.seconds) - startSeconds) < fpsInfo.secondsPerFrame * 1.5 &&
          cand.projectItem &&
          String(cand.projectItem.nodeId) === String(projectItem.nodeId)
        ) {
          placedClipInfo = this._serializeClip(cand, params.track_type, params.track_index, m, fpsInfo);
          break;
        }
      }
    }

    if (!placedClipInfo) {
      throw new Error(
        "Clip placement call executed, but no matching clip could be verified on " +
          params.track_type +
          " track " +
          params.track_index +
          "."
      );
    }

    return {
      placed: true,
      editMode: params.edit_mode,
      projectItemName: String(projectItem.name),
      clip: placedClipInfo
    };
  },

  handle_move_clip: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var track = resolved.track;

    var oldStart = Number(clip.start.seconds);
    var oldEnd = Number(clip.end.seconds);
    var duration = oldEnd - oldStart;

    var targetStart =
      params.new_start_time_seconds !== undefined
        ? Number(params.new_start_time_seconds)
        : oldStart + Number(params.delta_seconds || 0);
    if (targetStart < 0) {
      throw new Error("Target clip start time cannot be negative (" + targetStart + "s).");
    }

    var delta = targetStart - oldStart;
    if (Math.abs(delta) < 0.0001) {
      return {
        moved: true,
        methodUsed: "no_op_already_at_target",
        previousStartSeconds: oldStart,
        clip: this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo)
      };
    }

    var movedOk = false;
    var methodUsed = "";

    // Strategy 1: Native TrackItem.move(deltaSeconds) if present
    if (typeof clip.move === "function") {
      try {
        var moveTime = this._makeTime(delta);
        clip.move(moveTime);
        if (Math.abs(Number(clip.start.seconds) - targetStart) <= fpsInfo.secondsPerFrame * 1.5) {
          movedOk = true;
          methodUsed = "TrackItem.move(Time)";
        }
      } catch (_) {}
      if (!movedOk) {
        try {
          clip.move(delta);
          if (Math.abs(Number(clip.start.seconds) - targetStart) <= fpsInfo.secondsPerFrame * 1.5) {
            movedOk = true;
            methodUsed = "TrackItem.move(seconds)";
          }
        } catch (_) {}
      }
    }

    // Strategy 2: Direct start/end Time assignment in Premiere Pro 2019 DOM
    if (!movedOk) {
      try {
        var newStartTime = this._makeTime(targetStart);
        var newEndTime = this._makeTime(targetStart + duration);
        if (delta > 0) {
          clip.end = newEndTime;
          clip.start = newStartTime;
        } else {
          clip.start = newStartTime;
          clip.end = newEndTime;
        }
        if (Math.abs(Number(clip.start.seconds) - targetStart) <= fpsInfo.secondsPerFrame * 1.5) {
          movedOk = true;
          methodUsed = "TrackItem.start/end assignment";
        }
      } catch (_) {}
    }

    // Strategy 3: Verified re-placement preserving inPoint, outPoint, and component properties
    if (!movedOk && clip.projectItem) {
      var projItem = clip.projectItem;
      var savedInSec = Number(clip.inPoint.seconds);
      var savedOutSec = Number(clip.outPoint.seconds);
      var savedProps = [];

      if (clip.components) {
        for (var ci = 0; ci < clip.components.numItems; ci++) {
          var comp = clip.components[ci];
          var compVals = [];
          if (comp && comp.properties) {
            for (var pi = 0; pi < comp.properties.numItems; pi++) {
              compVals.push(this._safeReadParamValue(comp.properties[pi]));
            }
          }
          savedProps.push(compVals);
        }
      }

      var oldNodeId = String(clip.nodeId);
      if (typeof clip.remove === "function") {
        clip.remove(false, true);
      }
      track.overwriteClip(projItem, targetStart);

      var newClip = null;
      var newClipIndex = -1;
      for (var k = 0; k < track.clips.numItems; k++) {
        var cand = track.clips[k];
        if (
          cand &&
          String(cand.nodeId) !== oldNodeId &&
          Math.abs(Number(cand.start.seconds) - targetStart) <= fpsInfo.secondsPerFrame * 2
        ) {
          newClip = cand;
          newClipIndex = k;
          break;
        }
      }

      if (newClip) {
        try {
          newClip.inPoint = this._makeTime(savedInSec);
          newClip.outPoint = this._makeTime(savedOutSec);
          newClip.end = this._makeTime(targetStart + (savedOutSec - savedInSec));
        } catch (_) {}

        if (newClip.components) {
          for (var c2 = 0; c2 < newClip.components.numItems && c2 < savedProps.length; c2++) {
            var targetComp = newClip.components[c2];
            if (targetComp && targetComp.properties) {
              for (var p2 = 0; p2 < targetComp.properties.numItems && p2 < savedProps[c2].length; p2++) {
                var valToRestore = savedProps[c2][p2];
                if (valToRestore !== null && valToRestore !== undefined) {
                  try {
                    targetComp.properties[p2].setValue(valToRestore, true);
                  } catch (_) {}
                }
              }
            }
          }
        }

        clip = newClip;
        resolved.clipIndex = newClipIndex;
        movedOk = true;
        methodUsed = "Track.overwriteClip + state preservation";
      }
    }

    if (!movedOk) {
      throw new Error("Unable to move clip '" + clip.name + "' to " + targetStart + "s and verify the new position.");
    }

    return {
      moved: true,
      methodUsed: methodUsed,
      previousStartSeconds: Number(oldStart.toFixed(6)),
      previousEndSeconds: Number(oldEnd.toFixed(6)),
      clip: this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo)
    };
  },

  handle_trim_clip: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;

    var before = this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo);

    if (params.in_point_seconds !== undefined) {
      var inT = this._makeTime(params.in_point_seconds);
      clip.inPoint = inT;
    }
    if (params.out_point_seconds !== undefined) {
      var outT = this._makeTime(params.out_point_seconds);
      clip.outPoint = outT;
    }
    if (params.timeline_end_seconds !== undefined) {
      if (Number(params.timeline_end_seconds) <= Number(clip.start.seconds)) {
        throw new Error("timeline_end_seconds must be greater than clip.start (" + clip.start.seconds + "s).");
      }
      var endT = this._makeTime(params.timeline_end_seconds);
      clip.end = endT;
    }

    var after = this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo);
    return {
      trimmed: true,
      before: before,
      after: after
    };
  },

  handle_split_clip_at_time: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var trackGroup = params.track_type === "audio" ? seq.audioTracks : seq.videoTracks;
    if (params.track_index < 0 || params.track_index >= trackGroup.numTracks) {
      throw new Error("Track index " + params.track_index + " out of range.");
    }
    var track = trackGroup[params.track_index];
    var splitSec = Number(params.split_time_seconds);

    var targetClip = null;
    for (var i = 0; i < track.clips.numItems; i++) {
      var c = track.clips[i];
      if (
        c &&
        Number(c.start.seconds) + fpsInfo.secondsPerFrame * 0.5 < splitSec &&
        Number(c.end.seconds) - fpsInfo.secondsPerFrame * 0.5 > splitSec
      ) {
        targetClip = c;
        break;
      }
    }

    if (!targetClip) {
      throw new Error(
        "No clip on " +
          params.track_type +
          " track " +
          params.track_index +
          " strictly spans split_time_seconds=" +
          splitSec +
          "s."
      );
    }

    var beforeClipCount = track.clips.numItems;
    var timecode = this._secondsToTimecode(splitSec, fpsInfo);
    QEAdapter.razorTrackAtTimecode(params.track_type, params.track_index, timecode);

    var afterClipCount = track.clips.numItems;
    if (afterClipCount <= beforeClipCount) {
      throw new Error(
        "QE razor executed at timecode " +
          timecode +
          " (" +
          splitSec +
          "s), but clip count on track did not increase (remained " +
          afterClipCount +
          ")."
      );
    }

    var updatedClips = [];
    for (var k = 0; k < track.clips.numItems; k++) {
      updatedClips.push(this._serializeClip(track.clips[k], params.track_type, params.track_index, k, fpsInfo));
    }

    return {
      split: true,
      adapterUsed: "QEAdapter.razorTrackAtTimecode (QE DOM)",
      splitTimeSeconds: splitSec,
      splitTimecode: timecode,
      beforeClipCount: beforeClipCount,
      afterClipCount: afterClipCount,
      trackClips: updatedClips
    };
  },

  handle_remove_clip: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var track = resolved.track;
    var removedClipSummary = this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo);
    var beforeCount = track.clips.numItems;

    if (typeof clip.remove !== "function") {
      throw new Error("TrackItem.remove() is not available on this Premiere Pro host.");
    }
    clip.remove(Boolean(params.ripple), params.align_to_video !== false);

    var afterCount = track.clips.numItems;
    if (afterCount >= beforeCount) {
      throw new Error("clip.remove() was called, but track clip count did not decrease.");
    }

    return {
      removed: true,
      ripple: Boolean(params.ripple),
      beforeClipCount: beforeCount,
      afterClipCount: afterCount,
      removedClip: removedClipSummary
    };
  },

  handle_set_clip_enabled: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var desiredDisabled = !Boolean(params.enabled);
    var methodUsed = "TrackItem.disabled";

    try {
      clip.disabled = desiredDisabled;
    } catch (_) {}

    var readbackDisabled = typeof clip.disabled !== "undefined" ? Boolean(clip.disabled) : null;
    if (readbackDisabled !== desiredDisabled) {
      var qeOk = QEAdapter.setClipEnabledFallback(
        resolved.trackType,
        resolved.trackIndex,
        resolved.clipIndex,
        Boolean(params.enabled)
      );
      if (qeOk) {
        methodUsed = "QEAdapter.setClipEnabledFallback";
        readbackDisabled = typeof clip.disabled !== "undefined" ? Boolean(clip.disabled) : desiredDisabled;
      } else {
        throw new Error(
          "Setting clip enabled state is not supported or could not be verified on this clip in Premiere Pro 2019."
        );
      }
    }

    return {
      updated: true,
      methodUsed: methodUsed,
      enabled: !readbackDisabled,
      clip: this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo)
    };
  },

  handle_list_clip_components: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var list = [];

    if (clip.components) {
      for (var i = 0; i < clip.components.numItems; i++) {
        var comp = clip.components[i];
        if (!comp) continue;
        list.push({
          componentIndex: i,
          displayName: String(comp.displayName || ""),
          matchName: String(comp.matchName || ""),
          propertyCount: comp.properties ? comp.properties.numItems : 0
        });
      }
    }

    return {
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      trackType: resolved.trackType,
      trackIndex: resolved.trackIndex,
      clipIndex: resolved.clipIndex,
      componentCount: list.length,
      components: list
    };
  },

  handle_list_component_properties: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var comp = compInfo.component;
    var props = [];

    if (comp.properties) {
      for (var j = 0; j < comp.properties.numItems; j++) {
        var p = comp.properties[j];
        if (!p) continue;
        var val = this._safeReadParamValue(p);
        var isTV = false;
        var supportsKF = false;
        try {
          if (typeof p.isTimeVarying === "function") isTV = Boolean(p.isTimeVarying());
          if (typeof p.areKeyframesSupported === "function") {
            supportsKF = Boolean(p.areKeyframesSupported());
          } else {
            supportsKF = typeof p.setTimeVarying === "function";
          }
        } catch (_) {}
        var keys = isTV ? this._safeGetKeys(p) : [];
        var propEntry = {
          propertyIndex: j,
          displayName: String(p.displayName || ""),
          value: val,
          isTimeVarying: isTV,
          supportsKeyframes: supportsKF,
          keyframeCount: keys.length
        };
        if (
          String(p.displayName) === "Position" &&
          val &&
          val.length === 2 &&
          typeof val[0] === "number" &&
          typeof val[1] === "number"
        ) {
          propEntry.pixelValue = [
            Number((val[0] * fpsInfo.frameWidth).toFixed(2)),
            Number((val[1] * fpsInfo.frameHeight).toFixed(2))
          ];
        }
        props.push(propEntry);
      }
    }

    return {
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      componentIndex: compInfo.componentIndex,
      componentDisplayName: String(comp.displayName || ""),
      componentMatchName: String(comp.matchName || ""),
      propertyCount: props.length,
      properties: props
    };
  },

  handle_read_clip_properties: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var components = [];

    if (clip.components) {
      for (var i = 0; i < clip.components.numItems; i++) {
        var comp = clip.components[i];
        if (!comp) continue;
        var propList = [];
        if (comp.properties) {
          for (var j = 0; j < comp.properties.numItems; j++) {
            var p = comp.properties[j];
            if (!p) continue;
            var val = this._safeReadParamValue(p);
            var isTV = false;
            try {
              if (typeof p.isTimeVarying === "function") isTV = Boolean(p.isTimeVarying());
            } catch (_) {}
            var entry = {
              propertyIndex: j,
              displayName: String(p.displayName || ""),
              value: val,
              isTimeVarying: isTV
            };
            if (
              (String(p.displayName) === "Position" || String(p.displayName) === "Anchor Point") &&
              val &&
              val.length === 2 &&
              typeof val[0] === "number"
            ) {
              entry.pixelValue = [
                Number((val[0] * fpsInfo.frameWidth).toFixed(2)),
                Number((val[1] * fpsInfo.frameHeight).toFixed(2))
              ];
            }
            propList.push(entry);
          }
        }
        components.push({
          componentIndex: i,
          displayName: String(comp.displayName || ""),
          matchName: String(comp.matchName || ""),
          properties: propList
        });
      }
    }

    return {
      clip: this._serializeClip(clip, resolved.trackType, resolved.trackIndex, resolved.clipIndex, fpsInfo),
      frameSize: { width: fpsInfo.frameWidth, height: fpsInfo.frameHeight },
      components: components
    };
  },

  _setParamValueAndVerify: function (clip, param, newValue) {
    var previousValue = this._safeReadParamValue(param);
    var isTV = false;
    try {
      if (typeof param.isTimeVarying === "function") {
        isTV = Boolean(param.isTimeVarying());
      }
    } catch (_) {}

    if (isTV) {
      // When time-varying is active, set value at playhead or nearest keyframe so the edit takes effect
      var seq = app.project.activeSequence;
      var ctiSec = seq && seq.getPlayerPosition ? Number(seq.getPlayerPosition().seconds) : Number(clip.start.seconds);
      var internalSec = this._computeKeyframeInternalSeconds(clip, ctiSec, "timeline");
      var keyTime = this._makeTime(internalSec);
      param.addKey(keyTime);
      param.setValueAtKey(keyTime, newValue, true);
    } else {
      param.setValue(newValue, true);
    }

    var readbackValue = this._safeReadParamValue(param);
    return {
      previousValue: previousValue,
      readbackValue: readbackValue,
      isTimeVarying: isTV
    };
  },

  handle_set_supported_clip_property: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var propInfo = this._resolveComponentProperty(compInfo.component, params);
    var mutation = this._setParamValueAndVerify(clip, propInfo.param, params.value);

    return {
      updated: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      componentDisplayName: String(compInfo.component.displayName),
      propertyDisplayName: String(propInfo.param.displayName),
      previousValue: mutation.previousValue,
      requestedValue: params.value,
      verifiedValue: mutation.readbackValue
    };
  },

  handle_set_motion_position: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, { component_name: "Motion" });
    var propInfo = this._resolveComponentProperty(compInfo.component, { property_name: "Position" });

    var normX = Number(params.x);
    var normY = Number(params.y);
    if (params.coordinate_mode !== "normalized") {
      normX = Number(params.x) / fpsInfo.frameWidth;
      normY = Number(params.y) / fpsInfo.frameHeight;
    }

    var mutation = this._setParamValueAndVerify(clip, propInfo.param, [normX, normY]);
    var rb = mutation.readbackValue;
    var pixelReadback =
      rb && rb.length === 2
        ? [Number((rb[0] * fpsInfo.frameWidth).toFixed(2)), Number((rb[1] * fpsInfo.frameHeight).toFixed(2))]
        : null;

    return {
      updated: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      coordinateMode: params.coordinate_mode,
      frameSize: { width: fpsInfo.frameWidth, height: fpsInfo.frameHeight },
      verifiedNormalizedPosition: rb,
      verifiedPixelPosition: pixelReadback
    };
  },

  handle_set_motion_scale: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, { component_name: "Motion" });

    try {
      var uniformProp = this._resolveComponentProperty(compInfo.component, { property_name: "Uniform Scale" });
      if (uniformProp && uniformProp.param) {
        this._setParamValueAndVerify(clip, uniformProp.param, Boolean(params.uniform_scale));
      }
    } catch (_) {}

    var scaleProp = this._resolveComponentProperty(compInfo.component, { property_name: "Scale" });
    var mutation = this._setParamValueAndVerify(clip, scaleProp.param, Number(params.scale));

    var widthReadback = null;
    if (params.scale_width !== undefined && !params.uniform_scale) {
      try {
        var widthProp = this._resolveComponentProperty(compInfo.component, { property_name: "Scale Width" });
        var wMut = this._setParamValueAndVerify(clip, widthProp.param, Number(params.scale_width));
        widthReadback = wMut.readbackValue;
      } catch (_) {}
    }

    return {
      updated: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      previousScale: mutation.previousValue,
      verifiedScale: mutation.readbackValue,
      verifiedScaleWidth: widthReadback,
      uniformScale: Boolean(params.uniform_scale)
    };
  },

  handle_set_motion_rotation: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, { component_name: "Motion" });
    var rotProp = this._resolveComponentProperty(compInfo.component, { property_name: "Rotation" });
    var mutation = this._setParamValueAndVerify(clip, rotProp.param, Number(params.rotation_degrees));

    return {
      updated: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      previousRotationDegrees: mutation.previousValue,
      verifiedRotationDegrees: mutation.readbackValue
    };
  },

  handle_set_opacity: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, { component_name: "Opacity" });
    var opProp = this._resolveComponentProperty(compInfo.component, { property_name: "Opacity" });
    var mutation = this._setParamValueAndVerify(clip, opProp.param, Number(params.opacity));

    return {
      updated: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      previousOpacity: mutation.previousValue,
      verifiedOpacity: mutation.readbackValue
    };
  },

  handle_set_supported_blend_mode: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, { component_name: "Opacity" });
    var bmProp = this._resolveComponentProperty(compInfo.component, { property_name: "Blend Mode" });
    var mutation = this._setParamValueAndVerify(clip, bmProp.param, Number(params.blend_mode_index));

    return {
      updated: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      blendModeLabel: params.blend_mode_label,
      previousBlendModeIndex: mutation.previousValue,
      verifiedBlendModeIndex: mutation.readbackValue
    };
  },

  // --------------------------------------------------------------------------
  // Keyframe Handlers
  // --------------------------------------------------------------------------
  handle_list_supported_keyframe_properties: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var list = [];

    if (clip.components) {
      for (var i = 0; i < clip.components.numItems; i++) {
        var comp = clip.components[i];
        if (!comp || !comp.properties) continue;
        for (var j = 0; j < comp.properties.numItems; j++) {
          var p = comp.properties[j];
          if (!p) continue;
          var supports = false;
          try {
            if (typeof p.areKeyframesSupported === "function") {
              supports = Boolean(p.areKeyframesSupported());
            } else {
              supports = typeof p.setTimeVarying === "function" && typeof p.addKey === "function";
            }
          } catch (_) {}
          if (supports) {
            var isTV = false;
            try {
              isTV = Boolean(p.isTimeVarying());
            } catch (_) {}
            var keys = isTV ? this._safeGetKeys(p) : [];
            list.push({
              componentIndex: i,
              componentDisplayName: String(comp.displayName || ""),
              componentMatchName: String(comp.matchName || ""),
              propertyIndex: j,
              propertyDisplayName: String(p.displayName || ""),
              isTimeVarying: isTV,
              currentValue: this._safeReadParamValue(p),
              keyframeCount: keys.length
            });
          }
        }
      }
    }

    return {
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      supportedPropertyCount: list.length,
      properties: list
    };
  },

  handle_get_property_keyframes: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var propInfo = this._resolveComponentProperty(compInfo.component, params);
    var param = propInfo.param;

    var isTV = false;
    try {
      if (typeof param.isTimeVarying === "function") isTV = Boolean(param.isTimeVarying());
    } catch (_) {}

    var keyframes = isTV ? this._serializeKeyframesList(clip, param) : [];
    return {
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      componentDisplayName: String(compInfo.component.displayName),
      propertyDisplayName: String(propInfo.param.displayName),
      isTimeVarying: isTV,
      currentStaticValue: this._safeReadParamValue(param),
      keyframeCount: keyframes.length,
      keyframes: keyframes
    };
  },

  _prepareKeyframeValue: function (comp, param, rawValue, normalizedCoordinates, fpsInfo) {
    var propName = String(param.displayName || "");
    if (
      (propName === "Position" || propName === "Anchor Point") &&
      rawValue &&
      rawValue.length === 2 &&
      !normalizedCoordinates
    ) {
      return [Number(rawValue[0]) / fpsInfo.frameWidth, Number(rawValue[1]) / fpsInfo.frameHeight];
    }
    return rawValue;
  },

  handle_add_property_keyframe: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var propInfo = this._resolveComponentProperty(compInfo.component, params);
    var param = propInfo.param;

    if (!param.isTimeVarying()) {
      param.setTimeVarying(true);
    }

    var internalSec = this._computeKeyframeInternalSeconds(clip, params.time_seconds, params.time_reference);
    var keyTime = this._makeTime(internalSec);
    var preparedValue = this._prepareKeyframeValue(
      compInfo.component,
      param,
      params.value,
      params.normalized_coordinates,
      fpsInfo
    );

    param.addKey(keyTime);
    param.setValueAtKey(keyTime, preparedValue, true);

    if (params.interpolation_code !== null && params.interpolation_code !== undefined) {
      try {
        param.setInterpolationTypeAtKey(keyTime, Number(params.interpolation_code), true);
      } catch (_) {}
    }

    var keyframes = this._serializeKeyframesList(clip, param);
    return {
      added: true,
      clipName: String(clip.name),
      clipNodeId: String(clip.nodeId),
      componentDisplayName: String(compInfo.component.displayName),
      propertyDisplayName: String(param.displayName),
      keyframeSourceSeconds: Number(internalSec.toFixed(6)),
      appliedValue: preparedValue,
      keyframeCount: keyframes.length,
      keyframes: keyframes
    };
  },

  handle_update_property_keyframe: function (params) {
    var seq = this._requireActiveSequence();
    var fpsInfo = this._getSequenceFpsInfo(seq);
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var propInfo = this._resolveComponentProperty(compInfo.component, params);
    var param = propInfo.param;

    if (!param.isTimeVarying()) {
      throw new Error("Property '" + param.displayName + "' does not have time-varying keyframes enabled.");
    }

    var targetInternalSec = this._computeKeyframeInternalSeconds(clip, params.time_seconds, params.time_reference);
    var tolerance = params.tolerance_seconds !== undefined ? Number(params.tolerance_seconds) : 0.1;
    var nearestKeyTime = null;
    try {
      nearestKeyTime = param.findNearestKey(targetInternalSec, tolerance);
    } catch (_) {}

    if (!nearestKeyTime) {
      // Scan keys manually within tolerance
      var allKeys = this._safeGetKeys(param);
      for (var i = 0; i < allKeys.length; i++) {
        if (Math.abs(Number(allKeys[i].seconds) - targetInternalSec) <= tolerance) {
          nearestKeyTime = allKeys[i];
          break;
        }
      }
    }

    if (!nearestKeyTime) {
      throw new Error(
        "No existing keyframe found near " +
          params.time_seconds +
          "s (internal " +
          targetInternalSec.toFixed(3) +
          "s, tolerance " +
          tolerance +
          "s)."
      );
    }

    var preparedValue = this._prepareKeyframeValue(
      compInfo.component,
      param,
      params.value,
      params.normalized_coordinates,
      fpsInfo
    );
    param.setValueAtKey(nearestKeyTime, preparedValue, true);

    if (params.interpolation_code !== null && params.interpolation_code !== undefined) {
      try {
        param.setInterpolationTypeAtKey(nearestKeyTime, Number(params.interpolation_code), true);
      } catch (_) {}
    }

    var keyframes = this._serializeKeyframesList(clip, param);
    return {
      updated: true,
      matchedKeySourceSeconds: Number(nearestKeyTime.seconds),
      appliedValue: preparedValue,
      keyframeCount: keyframes.length,
      keyframes: keyframes
    };
  },

  handle_remove_property_keyframe: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var propInfo = this._resolveComponentProperty(compInfo.component, params);
    var param = propInfo.param;

    if (!param.isTimeVarying()) {
      throw new Error("Property '" + param.displayName + "' does not have keyframes enabled.");
    }

    var beforeKeys = this._safeGetKeys(param);
    var beforeCount = beforeKeys.length;
    var startInternalSec = this._computeKeyframeInternalSeconds(clip, params.time_seconds, params.time_reference);

    if (params.end_time_seconds !== undefined) {
      var endInternalSec = this._computeKeyframeInternalSeconds(clip, params.end_time_seconds, params.time_reference);
      param.removeKeyRange(startInternalSec, endInternalSec, true);
    } else {
      var tolerance = params.tolerance_seconds !== undefined ? Number(params.tolerance_seconds) : 0.1;
      var nearestKeyTime = null;
      try {
        nearestKeyTime = param.findNearestKey(startInternalSec, tolerance);
      } catch (_) {}
      if (!nearestKeyTime) {
        for (var i = 0; i < beforeKeys.length; i++) {
          if (Math.abs(Number(beforeKeys[i].seconds) - startInternalSec) <= tolerance) {
            nearestKeyTime = beforeKeys[i];
            break;
          }
        }
      }
      if (!nearestKeyTime) {
        throw new Error("No keyframe found near " + params.time_seconds + "s to remove.");
      }
      param.removeKey(nearestKeyTime);
    }

    var keyframes = this._serializeKeyframesList(clip, param);
    return {
      removed: true,
      beforeKeyframeCount: beforeCount,
      afterKeyframeCount: keyframes.length,
      keyframes: keyframes
    };
  },

  handle_set_keyframe_interpolation: function (params) {
    var seq = this._requireActiveSequence();
    var resolved = this._resolveTimelineClip(seq, params);
    var clip = resolved.clip;
    var compInfo = this._resolveClipComponent(clip, params);
    var propInfo = this._resolveComponentProperty(compInfo.component, params);
    var param = propInfo.param;

    if (!param.isTimeVarying()) {
      throw new Error("Property '" + param.displayName + "' does not have keyframes enabled.");
    }

    var targetInternalSec = this._computeKeyframeInternalSeconds(clip, params.time_seconds, params.time_reference);
    var tolerance = params.tolerance_seconds !== undefined ? Number(params.tolerance_seconds) : 0.1;
    var nearestKeyTime = null;
    try {
      nearestKeyTime = param.findNearestKey(targetInternalSec, tolerance);
    } catch (_) {}
    if (!nearestKeyTime) {
      var keys = this._safeGetKeys(param);
      for (var i = 0; i < keys.length; i++) {
        if (Math.abs(Number(keys[i].seconds) - targetInternalSec) <= tolerance) {
          nearestKeyTime = keys[i];
          break;
        }
      }
    }
    if (!nearestKeyTime) {
      throw new Error("No keyframe found near " + params.time_seconds + "s.");
    }

    var result = param.setInterpolationTypeAtKey(nearestKeyTime, Number(params.interpolation_code), true);
    return {
      updated: true,
      interpolationMode: params.interpolation_mode,
      interpolationCode: params.interpolation_code,
      keyframeSourceSeconds: Number(nearestKeyTime.seconds),
      hostReturnValue: result
    };
  },

  // --------------------------------------------------------------------------
  // Export Handlers
  // --------------------------------------------------------------------------
  handle_get_export_capabilities: function () {
    var hasProject = Boolean(app.project);
    var seq = hasProject ? app.project.activeSequence : null;
    var hasDirectExport = Boolean(seq && typeof seq.exportAsMediaDirect === "function");
    var hasFcpXmlExport = Boolean(seq && typeof seq.exportAsFinalCutProXML === "function");
    var hasProjectExport = Boolean(seq && typeof seq.exportAsProject === "function");
    var hasEncoder = Boolean(typeof app.encoder !== "undefined" && app.encoder);
    var ameBridgeTalkStatus = "UNKNOWN";
    try {
      if (typeof BridgeTalk !== "undefined" && typeof BridgeTalk.getStatus === "function") {
        ameBridgeTalkStatus = String(BridgeTalk.getStatus("ame"));
      }
    } catch (_) {}

    return {
      hostVersion: String(app.version),
      hasActiveSequence: Boolean(seq),
      capabilities: {
        directMediaExport: hasDirectExport,
        ameQueueExport: hasEncoder,
        finalCutProXmlExport: hasFcpXmlExport,
        sequenceProjectExport: hasProjectExport,
        ameBridgeTalkStatus: ameBridgeTalkStatus,
        programmaticCancelSupported: false,
        programmaticCancelReason:
          "Premiere Pro 2019 (v13.x) ExtendScript DOM does not expose an API to cancel an in-progress exportAsMediaDirect or active AME render job."
      }
    };
  },

  handle_validate_export_in_host: function (params) {
    var proj = this._requireProject();
    var seq = proj.activeSequence;
    if (!seq) {
      return {
        sequenceReady: false,
        reason: "No active sequence in the current Premiere Pro project."
      };
    }
    var zeroSec = seq.zeroPoint ? Number(seq.zeroPoint.seconds) : 0;
    var endSec = seq.end ? Number(seq.end.seconds) : 0;
    var durationSec = endSec - zeroSec;
    if (durationSec <= 0) {
      return {
        sequenceReady: false,
        sequenceName: String(seq.name),
        durationSeconds: 0,
        reason: "Active sequence '" + seq.name + "' is empty (duration is 0 seconds)."
      };
    }

    var expectedExtension = null;
    if (params.preset_path) {
      expectedExtension = QEAdapter.getExportFileExtension(params.preset_path);
    }

    return {
      sequenceReady: true,
      sequenceName: String(seq.name),
      sequenceID: String(seq.sequenceID),
      durationSeconds: Number(durationSec.toFixed(6)),
      expectedExtensionForPreset: expectedExtension,
      directExportAvailable: typeof seq.exportAsMediaDirect === "function",
      ameEncoderAvailable: typeof app.encoder !== "undefined" && Boolean(app.encoder)
    };
  },

  handle_export_active_sequence: function (params) {
    var seq = this._requireActiveSequence();
    var zeroSec = seq.zeroPoint ? Number(seq.zeroPoint.seconds) : 0;
    var endSec = seq.end ? Number(seq.end.seconds) : 0;
    if (endSec - zeroSec <= 0) {
      throw new Error("Cannot export active sequence '" + seq.name + "' because it is empty (0 duration).");
    }

    var mode = params.export_mode || "direct";
    var outputPath = params.output_path;
    var presetPath = params.preset_path;
    var workAreaCode = params.work_area_code !== undefined ? Number(params.work_area_code) : 0;
    var jobId = "export_" + new Date().getTime();

    if (mode === "fcp_xml") {
      seq.exportAsFinalCutProXML(outputPath, 1);
      this.exportJobs[jobId] = {
        jobId: jobId,
        mode: "fcp_xml",
        sequenceName: String(seq.name),
        outputPath: outputPath,
        status: "completed"
      };
      return this.exportJobs[jobId];
    }

    if (mode === "project") {
      seq.exportAsProject(outputPath);
      this.exportJobs[jobId] = {
        jobId: jobId,
        mode: "project",
        sequenceName: String(seq.name),
        outputPath: outputPath,
        status: "completed"
      };
      return this.exportJobs[jobId];
    }

    if (mode === "direct" && typeof seq.exportAsMediaDirect === "function") {
      var directResult = seq.exportAsMediaDirect(outputPath, presetPath, workAreaCode);
      this.exportJobs[jobId] = {
        jobId: jobId,
        mode: "direct",
        sequenceName: String(seq.name),
        outputPath: outputPath,
        presetPath: presetPath,
        status: "completed",
        hostReturnValue: directResult
      };
      return this.exportJobs[jobId];
    }

    // Adobe Media Encoder queue export (or fallback if exportAsMediaDirect is unavailable)
    if (typeof app.encoder === "undefined" || !app.encoder) {
      throw new Error("Neither exportAsMediaDirect nor app.encoder is available in this Premiere Pro host.");
    }

    this._bindEncoderEvents();
    app.encoder.launchEncoder();
    var ameJobId = app.encoder.encodeSequence(seq, outputPath, presetPath, workAreaCode, 1);
    var trackedId = String(ameJobId || jobId);
    this.exportJobs[trackedId] = {
      jobId: trackedId,
      mode: "ame_queue",
      sequenceName: String(seq.name),
      outputPath: outputPath,
      presetPath: presetPath,
      status: params.start_ame_batch ? "encoding_started" : "queued_in_ame"
    };

    if (params.start_ame_batch) {
      app.encoder.startBatch();
    }

    return this.exportJobs[trackedId];
  },

  handle_get_export_status: function (params) {
    if (params.job_id && this.exportJobs[params.job_id]) {
      return {
        job: this.exportJobs[params.job_id],
        allJobs: this.exportJobs
      };
    }
    return {
      job: null,
      allJobs: this.exportJobs
    };
  },

  handle_cancel_export: function (params) {
    var jobId = params.job_id;
    var existing = this.exportJobs[jobId] || null;
    return {
      supported: false,
      jobId: jobId,
      existingJob: existing,
      code: "UNSUPPORTED_OPERATION_IN_PPRO_2019",
      reason:
        "Adobe Premiere Pro 2019 (v13.1.4) ExtendScript API does not provide a method to cancel an active exportAsMediaDirect render or remove/abort an Adobe Media Encoder batch job programmatically.",
      safeAlternative:
        "To cancel a direct export in Premiere Pro 2019, click 'Cancel' or press Esc in Premiere Pro's Export Progress dialog. To cancel an AME queue job, stop or remove the job inside Adobe Media Encoder CC 2019."
    };
  },

  // --------------------------------------------------------------------------
  // Main Dispatcher Entry Point Called by CEP panel.js
  // --------------------------------------------------------------------------
  dispatch: function (rawCommandJson) {
    try {
      var cmd = JSON.parse(rawCommandJson);
      if (!cmd || typeof cmd.action !== "string") {
        return JSON.stringify({
          ok: false,
          code: "INVALID_COMMAND",
          error: "Command JSON must contain an 'action' string."
        });
      }

      var handlerName = "handle_" + cmd.action;
      if (typeof this[handlerName] !== "function") {
        return JSON.stringify({
          ok: false,
          code: "UNSUPPORTED_HOST_ACTION",
          error: "ExtendScript host does not implement action '" + cmd.action + "'."
        });
      }

      var data = this[handlerName](cmd.params || {});
      return JSON.stringify({
        ok: true,
        id: cmd.id || null,
        action: cmd.action,
        data: data
      });
    } catch (err) {
      return JSON.stringify({
        ok: false,
        code: "EXTENDSCRIPT_EXECUTION_ERROR",
        error: String(err.message || err),
        line: err.line || null
      });
    }
  }
};

$._PremiereMCP_.initHost();
