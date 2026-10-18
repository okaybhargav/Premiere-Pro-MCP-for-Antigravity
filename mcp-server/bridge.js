"use strict";

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  validateBridgeCommand,
  ValidationError,
  PREMIERE_2019_EXE,
  AME_2019_EXE
} = require("./validation");

const DEFAULT_BRIDGE_HOST = "127.0.0.1";
const DEFAULT_BRIDGE_PORT = Number(process.env.PREMIERE_BRIDGE_PORT) || 17890;
const DEFAULT_STATE_FILE =
  process.env.PREMIERE_BRIDGE_STATE_FILE || path.join(__dirname, "..", ".bridge-state.json");
const PANEL_HEARTBEAT_TTL_MS = 4500;
const MAX_HISTORY_ITEMS = 50;

class BridgeError extends Error {
  constructor(message, code = "BRIDGE_ERROR", details = null) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Local loopback HTTP bridge between the Node.js MCP server and the Premiere Pro 2019 CEP panel.
 */
class PremiereBridge {
  constructor(options = {}) {
    this.host = DEFAULT_BRIDGE_HOST;
    this.port = options.port !== undefined ? Number(options.port) : DEFAULT_BRIDGE_PORT;
    this.stateFilePath = options.stateFilePath || DEFAULT_STATE_FILE;
    this.panelHeartbeatTtlMs = options.panelHeartbeatTtlMs || PANEL_HEARTBEAT_TTL_MS;
    this.defaultTimeoutMs = options.defaultTimeoutMs || 15000;
    this.allowClientProxy = options.allowClientProxy !== false;

    this.currentUser = this._getCurrentUsername();
    this.token = options.token || this._loadOrCreateToken();

    this.server = null;
    this.mode = "stopped"; // "primary" | "client" | "stopped"
    this.startedAt = null;

    // Queue and active commands
    this.queue = [];
    this.pending = new Map(); // id -> { cmd, resolve, reject, timer }
    this.history = [];

    // Connected CEP panel state
    this.lastPanelPollAt = 0;
    this.panelInfo = null;
  }

  _getCurrentUsername() {
    try {
      return os.userInfo().username || process.env.USERNAME || "local";
    } catch (_) {
      return process.env.USERNAME || "local";
    }
  }

  _loadOrCreateToken() {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        const raw = fs.readFileSync(this.stateFilePath, "utf8");
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          typeof parsed.token === "string" &&
          parsed.token.length >= 32 &&
          (!parsed.ownerUser || parsed.ownerUser === this.currentUser)
        ) {
          return parsed.token;
        }
      }
    } catch (_) {
      // Regenerate below if state file is missing or corrupted
    }
    return crypto.randomBytes(32).toString("hex");
  }

  _persistStateFile(actualPort) {
    try {
      const statePayload = {
        host: this.host,
        port: actualPort,
        token: this.token,
        ownerUser: this.currentUser,
        pid: process.pid,
        updatedAt: new Date().toISOString()
      };
      fs.writeFileSync(this.stateFilePath, JSON.stringify(statePayload, null, 2), {
        encoding: "utf8",
        mode: 0o600
      });
    } catch (_) {
      // Non-fatal if running in a read-only test dir
    }
  }

  /**
   * Starts the local HTTP bridge on 127.0.0.1.
   * If the port is already bound by another PremiereBridge instance owned by the same user,
   * switches into authenticated client-proxy mode.
   */
  async start() {
    if (this.mode !== "stopped") {
      return { mode: this.mode, host: this.host, port: this.port };
    }

    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this._handleHttpRequest(req, res));

      srv.on("error", async (err) => {
        if (err && err.code === "EADDRINUSE" && this.allowClientProxy) {
          try {
            this.token = this._loadOrCreateToken();
            const probe = await this._httpRequestJson("GET", "/api/client/health", null, 2000);
            if (probe && probe.ok && probe.bridge) {
              this.mode = "client";
              this.startedAt = new Date().toISOString();
              return resolve({ mode: "client", host: this.host, port: this.port });
            }
          } catch (_) {
            // Fall through and reject with EADDRINUSE
          }
        }
        reject(
          new BridgeError(
            `Failed to bind Premiere HTTP bridge on ${this.host}:${this.port}: ${err.message}`,
            err.code || "BRIDGE_START_ERROR"
          )
        );
      });

      srv.listen(this.port, this.host, () => {
        const address = srv.address();
        this.port = address && typeof address === "object" ? address.port : this.port;
        this.server = srv;
        this.mode = "primary";
        this.startedAt = new Date().toISOString();
        this._persistStateFile(this.port);
        resolve({ mode: "primary", host: this.host, port: this.port });
      });
    });
  }

  /**
   * Stops the HTTP bridge and cancels any pending commands.
   */
  async stop() {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new BridgeError(`Bridge stopped while command '${id}' was pending.`, "BRIDGE_STOPPED"));
    }
    this.pending.clear();
    this.queue = [];

    if (!this.server) {
      this.mode = "stopped";
      return;
    }

    return new Promise((resolve) => {
      const srv = this.server;
      this.server = null;
      this.mode = "stopped";
      srv.close(() => resolve());
    });
  }

  /**
   * Returns true if the CEP panel has polled within the heartbeat window.
   */
  isPanelConnected() {
    if (this.lastPanelPollAt <= 0) {
      return false;
    }
    return Date.now() - this.lastPanelPollAt <= this.panelHeartbeatTtlMs;
  }

  /**
   * Returns current bridge health and environment status.
   */
  async getHealth() {
    if (this.mode === "client") {
      const remoteHealth = await this._httpRequestJson("GET", "/api/client/health", null, 3000);
      return {
        ...remoteHealth.bridge,
        proxyMode: "client"
      };
    }

    const panelConnected = this.isPanelConnected();
    const lastPollAgoMs = this.lastPanelPollAt > 0 ? Date.now() - this.lastPanelPollAt : null;

    const cepUserExtDir = path.join(
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      "Adobe",
      "CEP",
      "extensions",
      "com.antigravity.premiere.mcp"
    );

    return {
      bridgeRunning: this.mode === "primary",
      mode: this.mode,
      host: this.host,
      port: this.port,
      startedAt: this.startedAt,
      ownerUser: this.currentUser,
      panelConnected,
      lastPanelPollAt: this.lastPanelPollAt > 0 ? new Date(this.lastPanelPollAt).toISOString() : null,
      lastPanelPollAgoMs: lastPollAgoMs,
      panelInfo: this.panelInfo,
      queueLength: this.queue.length,
      pendingCount: this.pending.size,
      recentHistoryCount: this.history.length,
      environment: {
        premiereExePath: PREMIERE_2019_EXE,
        premiereInstalled: fs.existsSync(PREMIERE_2019_EXE),
        ameExePath: AME_2019_EXE,
        ameInstalled: fs.existsSync(AME_2019_EXE),
        cepExtensionPath: cepUserExtDir,
        cepExtensionInstalled: fs.existsSync( path.join(cepUserExtDir, "CSXS", "manifest.xml") )
      }
    };
  }

  /**
   * Enqueues and awaits a validated command on the Premiere Pro CEP bridge.
   */
  async sendCommand(action, params = {}, options = {}) {
    const validated = validateBridgeCommand(action, params);
    const timeoutMs = options.timeoutMs || this.defaultTimeoutMs;
    const requirePanel = options.requirePanel !== false;

    if (this.mode === "stopped") {
      await this.start();
    }

    if (this.mode === "client") {
      const response = await this._httpRequestJson(
        "POST",
        "/api/client/command",
        {
          action: validated.action,
          params: validated.params,
          timeoutMs,
          requirePanel
        },
        timeoutMs + 2000
      );
      if (!response.ok) {
        throw new BridgeError(
          response.error || "Bridge command failed",
          response.code || "COMMAND_FAILED",
          response.details || null
        );
      }
      return response.result;
    }

    if (requirePanel && !this.isPanelConnected()) {
      // Wait briefly (up to 1200ms) in case the panel is just about to send its first poll
      const waitMs = options.graceWaitMs !== undefined ? options.graceWaitMs : 1200;
      if (waitMs > 0) {
        await this._waitForPanelConnection(waitMs);
      }
      if (!this.isPanelConnected()) {
        throw new BridgeError(
          "Adobe Premiere Pro 2019 CEP panel is not connected to the local bridge. " +
            "Please open Premiere Pro 2019 and open Window > Extensions > Premiere MCP Bridge.",
          "PANEL_NOT_CONNECTED",
          {
            bridgeHost: this.host,
            bridgePort: this.port,
            lastPanelPollAt: this.lastPanelPollAt > 0 ? new Date(this.lastPanelPollAt).toISOString() : null
          }
        );
      }
    }

    const commandId = `cmd_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
    const commandRecord = {
      id: commandId,
      action: validated.action,
      params: validated.params,
      createdAt: Date.now(),
      dispatchedAt: null,
      completedAt: null,
      timeoutMs,
      status: "queued"
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(commandId);
        this.queue = this.queue.filter((item) => item.id !== commandId);
        commandRecord.status = "timed_out";
        commandRecord.completedAt = Date.now();
        this._recordHistory({
          id: commandId,
          action: commandRecord.action,
          status: "timed_out",
          createdAt: commandRecord.createdAt,
          completedAt: commandRecord.completedAt,
          error: `Command '${commandRecord.action}' timed out after ${timeoutMs}ms`
        });
        reject(
          new BridgeError(
            `Premiere Pro command '${commandRecord.action}' (${commandId}) timed out after ${timeoutMs}ms. ` +
              "Ensure Premiere Pro 2019 is responsive and not blocked by a modal dialog.",
            "COMMAND_TIMEOUT",
            { commandId, action: commandRecord.action, timeoutMs }
          )
        );
      }, timeoutMs);

      this.pending.set(commandId, {
        cmd: commandRecord,
        resolve,
        reject,
        timer
      });
      this.queue.push(commandRecord);
    });
  }

  async _waitForPanelConnection(maxWaitMs) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (this.isPanelConnected()) {
        return true;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return this.isPanelConnected();
  }

  _recordHistory(item) {
    this.history.unshift(item);
    if (this.history.length > MAX_HISTORY_ITEMS) {
      this.history.length = MAX_HISTORY_ITEMS;
    }
  }

  _isLoopbackAddress(remoteAddress) {
    return (
      remoteAddress === "127.0.0.1" ||
      remoteAddress === "::ffff:127.0.0.1" ||
      remoteAddress === "::1"
    );
  }

  _verifyRequestSecurity(req, res) {
    const remoteAddress = req.socket && req.socket.remoteAddress;
    if (!this._isLoopbackAddress(remoteAddress)) {
      this._sendJson(res, 403, {
        ok: false,
        code: "FORBIDDEN_REMOTE_ADDRESS",
        error: "Access denied: bridge accepts local loopback connections only."
      });
      return false;
    }

    // Reject browser requests from web origins (allow absent Origin or CEP file:// / null origin)
    const origin = req.headers["origin"];
    if (origin && origin !== "file://" && origin !== "null" && !origin.startsWith("file://")) {
      this._sendJson(res, 403, {
        ok: false,
        code: "FORBIDDEN_ORIGIN",
        error: "Access denied: cross-origin web requests are prohibited."
      });
      return false;
    }

    // Public discovery endpoint for local CEP panel bootstrap (returns non-sensitive status only)
    const parsedUrl = new URL(req.url, `http://${this.host}:${this.port}`);
    if (req.method === "GET" && parsedUrl.pathname === "/api/bridge/discover") {
      return true;
    }

    // Constant-time token comparison for all protected endpoints
    const providedToken = req.headers["x-premiere-bridge-token"] || "";
    if (typeof providedToken !== "string" || providedToken.length !== this.token.length) {
      this._sendJson(res, 401, {
        ok: false,
        code: "UNAUTHORIZED_BRIDGE_TOKEN",
        error: "Unauthorized: valid X-Premiere-Bridge-Token header is required."
      });
      return false;
    }

    const expectedBuf = Buffer.from(this.token, "utf8");
    const providedBuf = Buffer.from(providedToken, "utf8");
    if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      this._sendJson(res, 401, {
        ok: false,
        code: "UNAUTHORIZED_BRIDGE_TOKEN",
        error: "Unauthorized: invalid X-Premiere-Bridge-Token."
      });
      return false;
    }

    return true;
  }

  async _handleHttpRequest(req, res) {
    // Handle CORS preflight strictly for local CEP file:// context
    if (req.method === "OPTIONS") {
      const origin = req.headers["origin"];
      if (origin && origin !== "file://" && origin !== "null" && !origin.startsWith("file://")) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(204, {
        "Access-Control-Allow-Origin": origin || "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Premiere-Bridge-Token",
        "Access-Control-Max-Age": "600"
      });
      res.end();
      return;
    }

    if (!this._verifyRequestSecurity(req, res)) {
      return;
    }

    const parsedUrl = new URL(req.url, `http://${this.host}:${this.port}`);
    const pathname = parsedUrl.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/bridge/discover") {
        return this._sendJson(res, 200, {
          ok: true,
          service: "premiere-pro-2019-mcp-bridge",
          host: this.host,
          port: this.port,
          requiresToken: true
        });
      }

      if (req.method === "GET" && pathname === "/api/panel/poll") {
        this.lastPanelPollAt = Date.now();
        const hostVersion = parsedUrl.searchParams.get("hostVersion");
        const projectName = parsedUrl.searchParams.get("projectName");
        const activeSequence = parsedUrl.searchParams.get("activeSequence");
        if (hostVersion || projectName || activeSequence) {
          this.panelInfo = {
            hostVersion: hostVersion || (this.panelInfo && this.panelInfo.hostVersion) || null,
            projectName: projectName || null,
            activeSequence: activeSequence || null,
            updatedAt: new Date(this.lastPanelPollAt).toISOString()
          };
        }

        const nextCmd = this.queue.shift() || null;
        if (nextCmd) {
          nextCmd.status = "dispatched";
          nextCmd.dispatchedAt = Date.now();
        }

        return this._sendJson(res, 200, {
          ok: true,
          command: nextCmd
            ? {
                id: nextCmd.id,
                action: nextCmd.action,
                params: nextCmd.params,
                createdAt: nextCmd.createdAt,
                timeoutMs: nextCmd.timeoutMs
              }
            : null,
          queueDepth: this.queue.length,
          serverTime: Date.now()
        });
      }

      if (req.method === "POST" && pathname === "/api/panel/heartbeat") {
        const body = await this._readJsonBody(req);
        this.lastPanelPollAt = Date.now();
        if (body && typeof body === "object") {
          this.panelInfo = {
            ...this.panelInfo,
            ...body,
            updatedAt: new Date(this.lastPanelPollAt).toISOString()
          };
        }
        return this._sendJson(res, 200, {
          ok: true,
          serverTime: this.lastPanelPollAt
        });
      }

      if (req.method === "POST" && pathname === "/api/panel/result") {
        const body = await this._readJsonBody(req);
        this.lastPanelPollAt = Date.now();

        if (!body || typeof body.id !== "string") {
          return this._sendJson(res, 400, {
            ok: false,
            code: "INVALID_RESULT_PAYLOAD",
            error: "Result payload must include a string command 'id'."
          });
        }

        if (body.hostInfo && typeof body.hostInfo === "object") {
          this.panelInfo = {
            ...this.panelInfo,
            ...body.hostInfo,
            updatedAt: new Date(this.lastPanelPollAt).toISOString()
          };
        }

        const pendingEntry = this.pending.get(body.id);
        if (!pendingEntry) {
          return this._sendJson(res, 404, {
            ok: false,
            code: "UNKNOWN_COMMAND_ID",
            error: `Command '${body.id}' is not pending (may have timed out or already completed).`
          });
        }

        clearTimeout(pendingEntry.timer);
        this.pending.delete(body.id);

        const completedAt = Date.now();
        const durationMs = completedAt - pendingEntry.cmd.createdAt;

        if (body.ok) {
          this._recordHistory({
            id: body.id,
            action: pendingEntry.cmd.action,
            status: "completed",
            createdAt: pendingEntry.cmd.createdAt,
            completedAt,
            durationMs
          });
          pendingEntry.resolve({
            commandId: body.id,
            action: pendingEntry.cmd.action,
            durationMs,
            data: body.data !== undefined ? body.data : {}
          });
        } else {
          const errMsg = body.error || `ExtendScript operation '${pendingEntry.cmd.action}' failed.`;
          const errCode = body.code || "HOST_OPERATION_ERROR";
          this._recordHistory({
            id: body.id,
            action: pendingEntry.cmd.action,
            status: "failed",
            createdAt: pendingEntry.cmd.createdAt,
            completedAt,
            durationMs,
            error: errMsg,
            code: errCode
          });
          pendingEntry.reject(new BridgeError(errMsg, errCode, body.details || null));
        }

        return this._sendJson(res, 200, { ok: true, id: body.id });
      }

      if (req.method === "GET" && pathname === "/api/panel/status") {
        const health = await this.getHealth();
        return this._sendJson(res, 200, {
          ok: true,
          bridge: health,
          recentHistory: this.history.slice(0, 15)
        });
      }

      if (req.method === "GET" && pathname === "/api/client/health") {
        const health = await this.getHealth();
        return this._sendJson(res, 200, {
          ok: true,
          bridge: health
        });
      }

      if (req.method === "POST" && pathname === "/api/client/command") {
        const body = await this._readJsonBody(req);
        try {
          const result = await this.sendCommand(body.action, body.params || {}, {
            timeoutMs: body.timeoutMs,
            requirePanel: body.requirePanel
          });
          return this._sendJson(res, 200, { ok: true, result });
        } catch (cmdErr) {
          return this._sendJson(res, 200, {
            ok: false,
            code: cmdErr.code || "COMMAND_ERROR",
            error: cmdErr.message,
            details: cmdErr.details || null
          });
        }
      }

      return this._sendJson(res, 404, {
        ok: false,
        code: "NOT_FOUND",
        error: `Unknown endpoint: ${req.method} ${pathname}`
      });
    } catch (err) {
      const status = err instanceof ValidationError ? 400 : 500;
      return this._sendJson(res, status, {
        ok: false,
        code: err.code || "INTERNAL_BRIDGE_ERROR",
        error: err.message
      });
    }
  }

  _readJsonBody(req, maxBytes = 262144) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let totalBytes = 0;

      req.on("data", (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          req.destroy();
          reject(new ValidationError("Request body exceeds maximum size limit.", "BODY_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      });

      req.on("end", () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        try {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(new ValidationError("Invalid JSON request body.", "INVALID_JSON"));
        }
      });

      req.on("error", (err) => reject(err));
    });
  }

  _sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "null",
      "Content-Length": Buffer.byteLength(body)
    });
    res.end(body);
  }

  _httpRequestJson(method, urlPath, bodyObj = null, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const payloadStr = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request(
        {
          hostname: this.host,
          port: this.port,
          path: urlPath,
          method,
          timeout: timeoutMs,
          headers: {
            "Accept": "application/json",
            "X-Premiere-Bridge-Token": this.token,
            ...(payloadStr
              ? {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(payloadStr)
                }
              : {})
          }
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            try {
              const raw = Buffer.concat(chunks).toString("utf8");
              const parsed = JSON.parse(raw);
              if (res.statusCode >= 400) {
                reject(new BridgeError(parsed.error || `HTTP ${res.statusCode}`, parsed.code || "HTTP_ERROR"));
                return;
              }
              resolve(parsed);
            } catch (e) {
              reject(new BridgeError(`Invalid JSON from bridge (${res.statusCode})`, "INVALID_BRIDGE_RESPONSE"));
            }
          });
        }
      );

      req.on("timeout", () => {
        req.destroy();
        reject(new BridgeError(`HTTP request to ${urlPath} timed out`, "BRIDGE_HTTP_TIMEOUT"));
      });
      req.on("error", (err) => reject(err));

      if (payloadStr) {
        req.write(payloadStr);
      }
      req.end();
    });
  }
}

module.exports = {
  PremiereBridge,
  BridgeError,
  DEFAULT_BRIDGE_HOST,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_STATE_FILE,
  PANEL_HEARTBEAT_TTL_MS
};
