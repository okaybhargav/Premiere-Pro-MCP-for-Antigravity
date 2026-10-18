"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");

const { PremiereBridge } = require("../mcp-server/bridge");
const { TOOL_DEFINITIONS, executeToolCall } = require("../mcp-server/tools");
const { ValidationError } = require("../mcp-server/validation");

function httpRequestJson(port, method, reqPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: {
          ...headers,
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload)
              }
            : {})
        }
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => {
          raw += c.toString("utf8");
        });
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch (_e) {
            parsed = { raw };
          }
          resolve({ statusCode: res.statusCode, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("bridge.js & tools.js — Loopback Bridge, Security & End-to-End Tool Dispatch", () => {
  const testPort = 17899;
  const testStateFile = path.join(__dirname, ".test-bridge-state.json");
  let primaryBridge;
  let secondaryBridge;

  before(async () => {
    primaryBridge = new PremiereBridge({
      host: "127.0.0.1",
      port: testPort,
      stateFilePath: testStateFile
    });
    await primaryBridge.start();
  });

  after(async () => {
    if (secondaryBridge) {
      await secondaryBridge.stop();
    }
    if (primaryBridge) {
      await primaryBridge.stop();
    }
    if (fs.existsSync(testStateFile)) {
      fs.unlinkSync(testStateFile);
    }
  });

  it("registers all 41 required Premiere Pro 2019 MCP tools with valid schemas", () => {
    assert.equal(TOOL_DEFINITIONS.length, 41);
    const names = new Set(TOOL_DEFINITIONS.map((t) => t.name));
    const expectedTools = [
      "premiere_ping",
      "premiere_health_check",
      "get_project_info",
      "get_active_sequence",
      "get_sequence_settings",
      "list_sequences",
      "list_project_items",
      "save_project",
      "create_sequence_from_supported_preset",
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
      "set_keyframe_interpolation_when_supported",
      "get_export_capabilities",
      "validate_export_settings",
      "export_active_sequence",
      "get_export_status",
      "cancel_export_when_supported"
    ];
    for (const toolName of expectedTools) {
      assert.ok(names.has(toolName), `Missing expected MCP tool: ${toolName}`);
    }
  });

  it("rejects unauthenticated requests and non-local Origins", async () => {
    const unauth = await httpRequestJson(testPort, "GET", "/api/panel/status", {});
    assert.equal(unauth.statusCode, 401);

    const badOrigin = await httpRequestJson(testPort, "GET", "/api/panel/status", {
      "X-Premiere-Bridge-Token": primaryBridge.token,
      Origin: "https://evil.example.com"
    });
    assert.equal(badOrigin.statusCode, 403);
  });

  it("fails fast with PANEL_NOT_CONNECTED when CEP panel has not polled", async () => {
    await assert.rejects(
      () => primaryBridge.sendCommand("ping", {}, { graceWaitMs: 0 }),
      (err) => err.code === "PANEL_NOT_CONNECTED"
    );
  });

  it("completes full poll -> dispatch -> result cycle and supports secondary client-proxy mode", async () => {
    // 1. Simulate CEP panel polling
    const poll1 = await httpRequestJson(
      testPort,
      "GET",
      "/api/panel/poll?hostVersion=13.1.4x2&projectOpen=true&projectName=TestProj.prproj&activeSequence=MainSeq",
      { "X-Premiere-Bridge-Token": primaryBridge.token }
    );
    assert.equal(poll1.statusCode, 200);
    assert.equal(poll1.body.command, null);
    assert.equal(primaryBridge.isPanelConnected(), true);

    // 2. Start a secondary bridge on the same port to verify automatic client-proxy mode
    secondaryBridge = new PremiereBridge({
      host: "127.0.0.1",
      port: testPort,
      stateFilePath: testStateFile
    });
    const modeInfo = await secondaryBridge.start();
    assert.equal(modeInfo.mode, "client");

    // 3. Enqueue a command via secondaryBridge (through executeToolCall) while simulated panel answers
    const toolPromise = executeToolCall(secondaryBridge, "premiere_ping", {});

    // Give the HTTP proxy request a brief tick to arrive in primaryBridge queue
    await new Promise((r) => setTimeout(r, 40));

    const poll2 = await httpRequestJson(
      testPort,
      "GET",
      "/api/panel/poll?hostVersion=13.1.4x2&projectOpen=true",
      { "X-Premiere-Bridge-Token": primaryBridge.token }
    );
    assert.equal(poll2.statusCode, 200);
    assert.ok(poll2.body.command);
    assert.equal(poll2.body.command.action, "ping");

    const cmdId = poll2.body.command.id;
    const postRes = await httpRequestJson(
      testPort,
      "POST",
      "/api/panel/result",
      { "X-Premiere-Bridge-Token": primaryBridge.token },
      {
        id: cmdId,
        ok: true,
        data: {
          pong: true,
          appVersion: "13.1.4",
          projectOpen: true,
          projectName: "TestProj.prproj"
        }
      }
    );
    assert.equal(postRes.statusCode, 200);

    const toolOutput = await toolPromise;
    assert.equal(toolOutput.ok, true);
    assert.equal(toolOutput.host.pong, true);
    assert.equal(toolOutput.host.appVersion, "13.1.4");
  });

  it("enforces confirmation flags before destructive clip removal or final export", async () => {
    await assert.rejects(
      () =>
        executeToolCall(primaryBridge, "remove_clip", {
          track_type: "video",
          track_index: 0,
          clip_index: 0,
          confirm_removal: false
        }),
      (err) => err instanceof ValidationError && err.code === "CONFIRMATION_REQUIRED"
    );

    await assert.rejects(
      () =>
        executeToolCall(primaryBridge, "export_active_sequence", {
          output_path: "C:\\PremiereMCP\\test_out.mp4",
          preset_path: "h264_match_high",
          confirm_export: false
        }),
      (err) => err instanceof ValidationError && err.code === "CONFIRMATION_REQUIRED"
    );
  });

  it("starts MCP stdio server, completes initialize handshake, lists 41 tools, and runs premiere_health_check", async () => {
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

    const serverScript = path.resolve(__dirname, "..", "mcp-server", "index.js");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverScript],
      env: {
        ...process.env,
        PREMIERE_BRIDGE_PORT: String(testPort),
        PREMIERE_BRIDGE_STATE_FILE: testStateFile
      }
    });

    const client = new Client(
      { name: "antigravity-test-client", version: "1.0.0" },
      { capabilities: {} }
    );

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      assert.ok(Array.isArray(listed.tools));
      assert.equal(listed.tools.length, 41);

      const healthRes = await client.callTool({
        name: "premiere_health_check",
        arguments: { verify_live_ping: false }
      });
      assert.equal(healthRes.isError, false);
      const healthJson = JSON.parse(healthRes.content[0].text);
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.tool, "premiere_health_check");
      assert.equal(healthJson.bridge.port, testPort);
    } finally {
      await client.close();
    }
  });
});
