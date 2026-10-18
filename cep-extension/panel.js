/* global window, document, XMLHttpRequest */
(function () {
  "use strict";

  var DEFAULT_STATE_FILE = "C:/MCP/Premiere pro MCP/.bridge-state.json";
  var FALLBACK_STATE_FILES = [
    "C:/MCP/Premiere pro MCP/.bridge-state.json"
  ];
  var DEFAULT_PORT = 17890;
  var POLL_INTERVAL_CONNECTED_MS = 350;
  var POLL_INTERVAL_DISCONNECTED_MS = 2000;
  var HOST_REFRESH_INTERVAL_MS = 3000;
  var MAX_LOG_ENTRIES = 60;

  var state = {
    bridgeHost: "127.0.0.1",
    bridgePort: DEFAULT_PORT,
    bridgeToken: "",
    stateFilePath: DEFAULT_STATE_FILE,
    connected: false,
    pollingInFlight: false,
    executingCommand: false,
    lastHeartbeat: null,
    hostStatus: {
      hostVersion: "",
      projectOpen: false,
      projectName: "",
      projectPath: "",
      activeSequence: ""
    },
    lastHostRefreshMs: 0,
    pollTimer: null
  };

  // DOM Elements
  var elBadge = document.getElementById("connection-badge");
  var elEndpoint = document.getElementById("val-endpoint");
  var elTokenStatus = document.getElementById("val-token-status");
  var elAppVersion = document.getElementById("val-app-version");
  var elProjectName = document.getElementById("val-project-name");
  var elSequenceName = document.getElementById("val-sequence-name");
  var elHeartbeat = document.getElementById("val-heartbeat");
  var elQueueState = document.getElementById("val-queue-state");
  var elActiveCommandBox = document.getElementById("active-command-box");
  var elOperationLog = document.getElementById("operation-log");
  var elInputStatePath = document.getElementById("input-state-path");
  var elInputPort = document.getElementById("input-port");
  var elInputToken = document.getElementById("input-token");

  /**
   * Evaluates an ExtendScript expression inside Premiere Pro's host runtime.
   */
  function evalExtendScript(script, callback) {
    if (window.__adobe_cep__ && typeof window.__adobe_cep__.evalScript === "function") {
      window.__adobe_cep__.evalScript(script, function (result) {
        callback(null, result);
      });
    } else {
      callback(new Error("CEP runtime (window.__adobe_cep__) is not available in this window."));
    }
  }

  /**
   * Escapes a string so it can be safely embedded inside a single-quoted ExtendScript string literal.
   */
  function escapeForExtendScriptLiteral(str) {
    return String(str)
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n");
  }

  /**
   * Ensures $._PremiereMCP_ is loaded in the ExtendScript host.
   */
  function ensureHostLoaded(callback) {
    evalExtendScript("typeof $._PremiereMCP_", function (err, res) {
      if (err) {
        callback(err);
        return;
      }
      if (res === "object") {
        callback(null, true);
        return;
      }
      try {
        var extPath = "";
        if (window.__adobe_cep__ && typeof window.__adobe_cep__.getSystemPath === "function") {
          extPath = window.__adobe_cep__.getSystemPath("extension");
        }
        if (extPath) {
          var normalized = extPath.replace(/\\/g, "/") + "/host/premiere.jsx";
          var loadScript = "$.evalFile('" + escapeForExtendScriptLiteral(normalized) + "'); typeof $._PremiereMCP_";
          evalExtendScript(loadScript, function (err2, res2) {
            if (err2 || res2 !== "object") {
              callback(new Error("Failed to load host/premiere.jsx (" + (res2 || "unknown") + ")"));
            } else {
              callback(null, true);
            }
          });
          return;
        }
      } catch (e) {
        callback(e);
        return;
      }
      callback(new Error("$._PremiereMCP_ is not initialized in ExtendScript host."));
    });
  }

  /**
   * Attempts to load the bridge token & port from .bridge-state.json
   * using either CEP Node.js fs or ExtendScript File IO.
   */
  function loadBridgeState(callback) {
    var manualToken = elInputToken && elInputToken.value ? elInputToken.value.trim() : "";
    var manualPort = elInputPort && elInputPort.value ? parseInt(elInputPort.value, 10) : DEFAULT_PORT;
    if (manualPort >= 1024 && manualPort <= 65535) {
      state.bridgePort = manualPort;
    }
    if (elInputStatePath && elInputStatePath.value.trim()) {
      state.stateFilePath = elInputStatePath.value.trim();
    }

    if (manualToken.length >= 16) {
      state.bridgeToken = manualToken;
      updateStatusUI();
      callback(null, true);
      return;
    }

    var candidateFiles = [];
    if (state.stateFilePath) {
      candidateFiles.push(state.stateFilePath);
    }
    for (var fi = 0; fi < FALLBACK_STATE_FILES.length; fi++) {
      if (candidateFiles.indexOf(FALLBACK_STATE_FILES[fi]) === -1) {
        candidateFiles.push(FALLBACK_STATE_FILES[fi]);
      }
    }

    // Method 1: Node.js in CEF (--enable-nodejs)
    try {
      var nodeRequire = (window.cep_node && window.cep_node.require) || window.require;
      if (typeof nodeRequire === "function") {
        var fs = nodeRequire("fs");
        for (var i = 0; i < candidateFiles.length; i++) {
          var testPath = candidateFiles[i];
          if (fs.existsSync(testPath)) {
            var raw = fs.readFileSync(testPath, "utf8");
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed.token === "string" && parsed.token.length >= 16) {
              state.stateFilePath = testPath;
              state.bridgeToken = parsed.token;
              if (parsed.port) {
                state.bridgePort = Number(parsed.port) || state.bridgePort;
              }
              if (elInputStatePath) {
                elInputStatePath.value = testPath;
              }
              updateStatusUI();
              callback(null, true);
              return;
            }
          }
        }
      }
    } catch (_nodeErr) {
      // Fall back to ExtendScript File reader
    }

    // Method 2: ExtendScript File reader
    ensureHostLoaded(function (hostErr) {
      if (hostErr) {
        updateStatusUI();
        callback(hostErr);
        return;
      }
      function tryNextExtendScript(index) {
        if (index >= candidateFiles.length) {
          updateStatusUI();
          callback(new Error("Token not ready yet in any candidate state file"));
          return;
        }
        var targetFile = candidateFiles[index];
        var script =
          "$._PremiereMCP_.readBridgeState('" +
          escapeForExtendScriptLiteral(targetFile) +
          "')";
        evalExtendScript(script, function (err, rawResult) {
          if (!err && rawResult) {
            try {
              var resp = JSON.parse(rawResult);
              var st = (resp && (resp.state || resp.result)) || null;
              if (resp && resp.ok && st && typeof st.token === "string" && st.token.length >= 16) {
                state.stateFilePath = targetFile;
                state.bridgeToken = st.token;
                if (st.port) {
                  state.bridgePort = Number(st.port) || state.bridgePort;
                }
                if (elInputStatePath) {
                  elInputStatePath.value = targetFile;
                }
                updateStatusUI();
                callback(null, true);
                return;
              }
            } catch (_ignore) {}
          }
          tryNextExtendScript(index + 1);
        });
      }
      tryNextExtendScript(0);
    });
  }

  /**
   * Queries Premiere Pro ExtendScript host for current project & sequence summary.
   */
  function refreshHostStatus(callback) {
    ensureHostLoaded(function (hostErr) {
      if (hostErr) {
        if (callback) callback(hostErr);
        return;
      }
      evalExtendScript("$._PremiereMCP_.getHostSummary()", function (err, rawResponse) {
        if (err || !rawResponse) {
          if (callback) callback(err || new Error("No host response"));
          return;
        }
        try {
          var parsed = JSON.parse(rawResponse);
          if (parsed && parsed.ok) {
            state.hostStatus.hostVersion = parsed.hostVersion || "";
            state.hostStatus.projectOpen = Boolean(parsed.projectOpen);
            state.hostStatus.projectName = parsed.projectName || "";
            state.hostStatus.projectPath = parsed.projectPath || "";
            state.hostStatus.activeSequence = parsed.activeSequence || "";
            state.lastHostRefreshMs = Date.now();
            updateStatusUI();
          }
          if (callback) callback(null, parsed);
        } catch (e) {
          if (callback) callback(e);
        }
      });
    });
  }

  /**
   * Updates the panel DOM with current connection & host metadata.
   */
  function updateStatusUI() {
    elEndpoint.textContent = state.bridgeHost + ":" + state.bridgePort;
    if (state.bridgeToken && state.bridgeToken.length >= 16) {
      elTokenStatus.textContent =
        "Loaded (" + state.bridgeToken.slice(0, 6) + "…" + state.bridgeToken.slice(-4) + ")";
    } else {
      elTokenStatus.textContent = "Waiting for MCP server...";
    }

    elAppVersion.textContent = state.hostStatus.hostVersion || "—";
    elProjectName.textContent = state.hostStatus.projectOpen
      ? state.hostStatus.projectName || "Untitled"
      : "No Project Open";
    elProjectName.title = state.hostStatus.projectPath || "";
    elSequenceName.textContent = state.hostStatus.activeSequence || "None";

    if (state.lastHeartbeat) {
      var d = new Date(state.lastHeartbeat);
      elHeartbeat.textContent = d.toLocaleTimeString();
    } else {
      elHeartbeat.textContent = "Never";
    }

    if (state.connected) {
      elBadge.textContent = "Connected";
      elBadge.className = "badge badge-connected";
    } else if (state.bridgeToken) {
      elBadge.textContent = "Polling Bridge";
      elBadge.className = "badge badge-polling";
    } else {
      elBadge.textContent = "Disconnected";
      elBadge.className = "badge badge-disconnected";
    }
  }

  /**
   * Appends an entry to the panel's operation log.
   */
  function appendLog(action, commandId, ok, summaryText, durationMs) {
    var emptyEl = elOperationLog.querySelector(".log-empty");
    if (emptyEl) {
      emptyEl.remove();
    }

    var entry = document.createElement("div");
    entry.className = "log-entry " + (ok ? "ok" : "err");

    var header = document.createElement("div");
    header.className = "log-entry-header";

    var titleSpan = document.createElement("span");
    titleSpan.textContent = (ok ? "✓ " : "✗ ") + action;

    var metaSpan = document.createElement("span");
    metaSpan.className = "log-entry-meta";
    var timeStr = new Date().toLocaleTimeString();
    metaSpan.textContent =
      (durationMs !== undefined ? durationMs + "ms • " : "") + timeStr;

    header.appendChild(titleSpan);
    header.appendChild(metaSpan);

    var detail = document.createElement("div");
    detail.className = "log-entry-detail";
    detail.textContent = summaryText || (commandId ? "ID: " + commandId : "");

    entry.appendChild(header);
    entry.appendChild(detail);

    elOperationLog.insertBefore(entry, elOperationLog.firstChild);

    while (elOperationLog.children.length > MAX_LOG_ENTRIES) {
      elOperationLog.removeChild(elOperationLog.lastChild);
    }
  }

  /**
   * Makes an HTTP request to the local loopback bridge.
   */
  function bridgeRequest(method, path, bodyObj, callback) {
    var xhr = new XMLHttpRequest();
    var url = "http://" + state.bridgeHost + ":" + state.bridgePort + path;
    xhr.open(method, url, true);
    xhr.timeout = 4500;
    xhr.setRequestHeader("X-Premiere-Bridge-Token", state.bridgeToken);
    if (bodyObj !== null && bodyObj !== undefined) {
      xhr.setRequestHeader("Content-Type", "application/json; charset=utf-8");
    }

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          var parsed = JSON.parse(xhr.responseText);
          callback(null, parsed, xhr.status);
        } catch (e) {
          callback(e, null, xhr.status);
        }
      } else {
        callback(
          new Error("HTTP " + xhr.status + ": " + (xhr.responseText || xhr.statusText)),
          null,
          xhr.status
        );
      }
    };

    xhr.onerror = function () {
      callback(new Error("Bridge connection refused or unreachable"), null, 0);
    };

    xhr.ontimeout = function () {
      callback(new Error("Bridge HTTP request timed out"), null, 0);
    };

    try {
      xhr.send(bodyObj ? JSON.stringify(bodyObj) : null);
    } catch (sendErr) {
      callback(sendErr, null, 0);
    }
  }

  /**
   * Executes a command received from the MCP bridge inside ExtendScript and posts the result back.
   */
  function executeBridgeCommand(cmd) {
    state.executingCommand = true;
    elQueueState.textContent = "Executing";
    elQueueState.className = "queue-pill active";
    elActiveCommandBox.className = "command-box";
    elActiveCommandBox.textContent = cmd.action + " (" + cmd.id.slice(0, 12) + ")";

    var startMs = Date.now();
    var payloadStr = JSON.stringify({
      id: cmd.id,
      action: cmd.action,
      params: cmd.params || {}
    });

    var script = "$._PremiereMCP_.dispatch('" + escapeForExtendScriptLiteral(payloadStr) + "')";
    evalExtendScript(script, function (evalErr, rawResponse) {
      var durationMs = Date.now() - startMs;
      var resultPayload;

      if (evalErr) {
        resultPayload = {
          id: cmd.id,
          ok: false,
          code: "CEP_EVALSCRIPT_ERROR",
          error: String(evalErr.message || evalErr)
        };
      } else {
        try {
          var parsed = JSON.parse(rawResponse);
          if (parsed && parsed.ok) {
            resultPayload = {
              id: cmd.id,
              ok: true,
              data: parsed.data !== undefined ? parsed.data : {}
            };
          } else {
            var errMsg =
              parsed && parsed.error
                ? typeof parsed.error === "object"
                  ? parsed.error.message
                  : String(parsed.error)
                : "ExtendScript command failed";
            var errCode =
              (parsed && (parsed.code || (parsed.error && parsed.error.code))) ||
              "HOST_OPERATION_ERROR";
            resultPayload = {
              id: cmd.id,
              ok: false,
              code: errCode,
              error: errMsg,
              details: parsed && parsed.line ? { line: parsed.line } : null
            };
          }
        } catch (parseErr) {
          resultPayload = {
            id: cmd.id,
            ok: false,
            code: "INVALID_EXTENDSCRIPT_JSON",
            error: "ExtendScript returned non-JSON output: " + String(rawResponse).slice(0, 200)
          };
        }
      }

      refreshHostStatus(function () {
        resultPayload.hostInfo = state.hostStatus;
        bridgeRequest("POST", "/api/panel/result", resultPayload, function (postErr) {
          state.executingCommand = false;
          elQueueState.textContent = "Idle";
          elQueueState.className = "queue-pill";
          elActiveCommandBox.className = "command-box empty";
          elActiveCommandBox.textContent = "No command currently executing.";

          var summary;
          if (postErr) {
            summary = "Failed posting result to bridge: " + postErr.message;
            appendLog(cmd.action, cmd.id, false, summary, durationMs);
          } else if (resultPayload.ok) {
            summary = JSON.stringify(resultPayload.data).slice(0, 180);
            appendLog(cmd.action, cmd.id, true, summary, durationMs);
          } else {
            summary = (resultPayload.code || "ERR") + ": " + (resultPayload.error || "Failed");
            appendLog(cmd.action, cmd.id, false, summary, durationMs);
          }
        });
      });
    });
  }

  /**
   * Main polling loop to fetch queued MCP commands from 127.0.0.1:17890.
   */
  function pollStep() {
    if (state.pollingInFlight || state.executingCommand) {
      scheduleNextPoll();
      return;
    }

    if (!state.bridgeToken) {
      loadBridgeState(function () {
        scheduleNextPoll();
      });
      return;
    }

    var now = Date.now();
    if (now - state.lastHostRefreshMs > HOST_REFRESH_INTERVAL_MS) {
      refreshHostStatus();
    }

    state.pollingInFlight = true;
    var qs =
      "?hostVersion=" +
      encodeURIComponent(state.hostStatus.hostVersion || "") +
      "&projectOpen=" +
      encodeURIComponent(String(Boolean(state.hostStatus.projectOpen))) +
      "&projectName=" +
      encodeURIComponent(state.hostStatus.projectName || "") +
      "&activeSequence=" +
      encodeURIComponent(state.hostStatus.activeSequence || "");

    bridgeRequest("GET", "/api/panel/poll" + qs, null, function (err, data, statusCode) {
      state.pollingInFlight = false;

      if (err) {
        var wasConnected = state.connected;
        state.connected = false;
        if (statusCode === 401) {
          state.bridgeToken = "";
          loadBridgeState(function () {});
        }
        if (wasConnected) {
          appendLog("bridge_poll", "", false, err.message);
        }
        updateStatusUI();
        scheduleNextPoll();
        return;
      }

      if (!state.connected) {
        state.connected = true;
        appendLog(
          "bridge_connected",
          "",
          true,
          "Connected to MCP bridge on " + state.bridgeHost + ":" + state.bridgePort
        );
      }
      state.lastHeartbeat = Date.now();
      updateStatusUI();

      if (data && data.command && data.command.id && data.command.action) {
        executeBridgeCommand(data.command);
      }

      scheduleNextPoll();
    });
  }

  function scheduleNextPoll() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
    }
    var delay = state.connected ? POLL_INTERVAL_CONNECTED_MS : POLL_INTERVAL_DISCONNECTED_MS;
    state.pollTimer = setTimeout(pollStep, delay);
  }

  // Wire up UI buttons
  document.getElementById("btn-refresh-host").addEventListener("click", function () {
    refreshHostStatus(function (err, res) {
      if (err) {
        appendLog("host_ping", "", false, err.message);
      } else if (res && res.ok) {
        appendLog(
          "host_ping",
          "",
          true,
          "Premiere " +
            (res.hostVersion || "") +
            " | Project: " +
            (res.projectName || "None")
        );
      }
    });
  });

  document.getElementById("btn-reconnect").addEventListener("click", function () {
    state.bridgeToken = "";
    state.connected = false;
    loadBridgeState(function (err) {
      if (err) {
        appendLog("reconnect", "", false, "Token reload failed: " + err.message);
      } else {
        appendLog("reconnect", "", true, "Loaded bridge token; polling now...");
        pollStep();
      }
    });
  });

  document.getElementById("btn-clear-log").addEventListener("click", function () {
    elOperationLog.innerHTML =
      '<div class="log-empty">Waiting for MCP requests from Antigravity...</div>';
  });

  document.getElementById("btn-apply-config").addEventListener("click", function () {
    state.bridgeToken = "";
    state.connected = false;
    loadBridgeState(function (err) {
      if (err) {
        appendLog("config_update", "", false, err.message);
      } else {
        appendLog("config_update", "", true, "Applied bridge configuration.");
        pollStep();
      }
    });
  });

  // Initialize on startup
  refreshHostStatus(function () {
    loadBridgeState(function () {
      pollStep();
    });
  });
})();
