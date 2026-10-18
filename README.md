# Premiere Pro 2019 MCP Server & CEP Bridge (`C:\PremiereMCP`)

A production-ready **Model Context Protocol (MCP)** integration that enables **Google Antigravity** to inspect, automate, edit, keyframe, and export projects in **Adobe Premiere Pro CC 2019 (v13.x / 13.1.4)** on Windows.

---

## 1. Architecture Overview

Premiere Pro 2019 uses an **ES3 ExtendScript** host runtime and **CEP 9 (CSXS 9.0 / CEPHtmlEngine 9.3.1)**, which cannot directly load modern Node.js ESM/CJS MCP SDK packages inside ExtendScript. This project keeps the Node.js MCP server and ExtendScript host cleanly separated and connected via an authenticated loopback-only HTTP bridge:

```text
Antigravity MCP Client
  │  (stdio JSON-RPC 2.0)
  ▼
Node.js MCP Server (C:\PremiereMCP\mcp-server\index.js)
  │  - Input & path validation, tick/timecode math, .prproj backup safety
  ▼
Local HTTP Bridge (127.0.0.1:17890, X-Premiere-Bridge-Token auth)
  │  - Command queue, heartbeats, timeouts, primary/client-proxy sharing
  ▼
CEP 9 Extension Panel (com.antigravity.premiere.mcp)
  │  - Polls 127.0.0.1:17890, dispatches via window.__adobe_cep__.evalScript
  ▼
Premiere Pro 2019 ExtendScript Host (cep-extension/host/premiere.jsx)
  │  - Documented app.project / Sequence / TrackItem / Component / ComponentParam APIs
  │  - Isolated QEAdapter for preset sequence creation & razor splitting
  ▼
Verified Post-Operation State Returned to Antigravity
```

### Security & Safety Guarantees
- **Loopback Only**: The HTTP bridge binds strictly to `127.0.0.1:17890` and rejects any non-loopback socket or cross-origin browser `Origin` header.
- **Per-User Secret Token**: A 256-bit random token is persisted to `C:\PremiereMCP\.bridge-state.json` and verified using `crypto.timingSafeEqual` via the `X-Premiere-Bridge-Token` header.
- **Zero Arbitrary Code/Shell Execution**: Only the 40 whitelisted action names in `ALLOWED_HOST_ACTIONS` (`mcp-server/validation.js`) are accepted. Prototype-pollution keys (`__proto__`, `constructor`, `prototype`), UNC network paths (`\\server\share`), relative paths, and null bytes are rejected before reaching CEP.
- **Destructive Edit & Overwrite Protection**:
  - `save_project` requires `confirm_overwrite: true` (or `save_as_path`) and automatically creates a timestamped `.prproj` backup copy before overwriting.
  - `remove_clip` requires `confirm_removal: true` and creates a `.prproj` backup by default.
  - `export_active_sequence` requires `confirm_export: true` (and `confirm_overwrite: true` if the target file exists).

---

## 2. Project Structure

```text
C:\PremiereMCP
├── package.json
├── package-lock.json
├── README.md
├── mcp-server
│   ├── index.js          # MCP stdio server entry point
│   ├── tools.js          # 41 MCP tool definitions, schemas, safety guards, and handlers
│   ├── bridge.js         # 127.0.0.1:17890 HTTP bridge with token auth & client-proxy mode
│   └── validation.js     # Strict parameter validation, tick math (254016000000 ticks/sec), preset aliases
├── cep-extension
│   ├── CSXS
│   │   └── manifest.xml  # CEP 9.0 / PPRO [13.0,99.9] manifest (com.antigravity.premiere.mcp)
│   ├── index.html        # Panel UI (status, active command, operation history, config override)
│   ├── panel.js          # Polling client + __adobe_cep__.evalScript bridge
│   ├── styles.css        # Premiere Pro dark-theme styling
│   └── host
│       └── premiere.jsx  # ES3 ExtendScript host + JSON polyfill + isolated QEAdapter
├── scripts
│   ├── install.ps1       # Copies CEP panel to %APPDATA%\Adobe\CEP\extensions\com.antigravity.premiere.mcp
│   ├── diagnose.ps1      # Full environment, registry, config, and live bridge diagnostic check
│   └── uninstall.ps1     # Cleanly removes the CEP extension directory
└── tests
    ├── validation.test.js
    └── bridge.test.js
```

---

## 3. Installation & Setup Commands

### Step 1: Install the CEP Extension
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\PremiereMCP\scripts\install.ps1
```
This copies `C:\PremiereMCP\cep-extension` to:
`C:\Users\Okay Bhargav\AppData\Roaming\Adobe\CEP\extensions\com.antigravity.premiere.mcp`

### Step 2: Unsigned CEP Extension Registry Setting (`PlayerDebugMode`)
Premiere Pro 2019 (v13.x) uses the **CSXS.9** CEP engine. To load unsigned local development panels, `PlayerDebugMode` must be set to `"1"` under `HKCU:\Software\Adobe\CSXS.9`.
- **Security Implication**: Enabling `PlayerDebugMode=1` allows Adobe CEP 9 applications under the current Windows user account to load unsigned CEP extensions from the user/system CEP folders.
- **How to Enable Manually** (if not already set):
  ```powershell
  reg add HKCU\Software\Adobe\CSXS.9 /v PlayerDebugMode /t REG_SZ /d 1 /f
  ```
- **How to Revert Manually**:
  ```powershell
  reg delete HKCU\Software\Adobe\CSXS.9 /v PlayerDebugMode /f
  ```

### Step 3: Antigravity MCP Configuration
File location: `C:\Users\Okay Bhargav\.gemini\config\mcp_config.json`

```json
{
  "mcpServers": {
    "blender": {
      "command": "uvx",
      "args": [
        "blender-mcp"
      ]
    },
    "premiere-pro-2019": {
      "command": "node",
      "args": [
        "C:\\PremiereMCP\\mcp-server\\index.js"
      ]
    }
  }
}
```

### Step 4: Launch & Connect in Premiere Pro 2019
1. Launch **Adobe Premiere Pro CC 2019** and open or create a project.
2. In the top menu bar, click **Window > Extensions > Premiere MCP Bridge**.
3. The panel badge will turn green (**Connected**) as soon as the MCP server is running.

### Step 5: Run Diagnostics & Automated Tests
```powershell
# Run environment & live bridge diagnostics
powershell -NoProfile -ExecutionPolicy Bypass -File C:\PremiereMCP\scripts\diagnose.ps1

# Run unit, bridge, and stdio MCP protocol tests
node --test C:\PremiereMCP\tests\validation.test.js C:\PremiereMCP\tests\bridge.test.js
```

### Uninstall
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\PremiereMCP\scripts\uninstall.ps1
```

---

## 4. Supported vs. Unsupported Operations in Premiere Pro 2019 (v13.1.4)

### Genuinely Supported via Documented ExtendScript DOM (`app.project` / `Sequence` / `TrackItem` / `ComponentParam`)
1. **Project & Sequence Inspection**:
   - `premiere_ping`, `premiere_health_check`, `get_project_info`, `get_active_sequence`, `get_sequence_settings`, `list_sequences`, `list_project_items`
2. **Project Saving**:
   - `save_project` (`app.project.save()` / `app.project.saveAs()`, with automatic `.prproj` backup)
3. **Media Import & Search**:
   - `import_media` (`app.project.importFiles()`), `search_project_media`, `get_selected_project_items` (`ProjectItem.isSelected()` / event cache)
4. **Timeline Inspection & Editing**:
   - `get_selected_timeline_clips`, `get_track_information`, `get_clip_information`
   - `place_media_on_timeline` (`Track.insertClip()` / `Track.overwriteClip()`)
   - `move_clip` (`TrackItem.move()`), `trim_clip` (`TrackItem.inPoint`, `TrackItem.outPoint`, `TrackItem.end`)
   - `remove_clip` (`TrackItem.remove(ripple, alignToVideo)`), `set_clip_enabled` (`TrackItem.disabled = !enabled`)
5. **Effects, Motion, Opacity & Blend Modes**:
   - `list_clip_components`, `list_component_properties`, `read_clip_properties`, `set_supported_clip_property`
   - `set_motion_position` (automatic conversion between pixel coordinates and Premiere Pro 2019 normalized `[x/width, y/height]` coordinates)
   - `set_motion_scale`, `set_motion_rotation`, `set_opacity`, `set_supported_blend_mode`
6. **Keyframes**:
   - `list_supported_keyframe_properties`, `get_property_keyframes` (`getKeys() / getValueAtKey()`)
   - `add_property_keyframe` (`setTimeVarying(true)` + `addKey(ticks)` + `setValueAtKey(ticks, val, true)`)
   - `update_property_keyframe`, `remove_property_keyframe` (`removeKey(ticks)` / `removeKeyRange()`), `set_keyframe_interpolation_when_supported` (`setInterpolationTypeAtKey()`)
7. **Export**:
   - `get_export_capabilities`, `validate_export_settings`
   - `export_active_sequence` via `Sequence.exportAsMediaDirect(outputPath, presetPath, workAreaType)` (synchronous in Premiere Pro 2019) or `app.encoder.encodeSequence(...)` (Adobe Media Encoder CC 2019 v13.0.2 queue)
   - `get_export_status` (checks tracked jobs and verifies output file existence and byte size on disk)

### Supported via Isolated `QEAdapter` (`cep-extension/host/premiere.jsx`)
Premiere Pro 2019's standard DOM does not expose sequence creation from `.sqpreset` without a modal dialog or track razor-splitting. These two operations are isolated inside `QEAdapter`:
- `create_sequence_from_supported_preset` → `qe.project.newSequence(name, presetPath)`
- `split_clip_at_time` → `qeSeq.getVideoTrackAt(i).razor(timecode)` / `qeSeq.getAudioTrackAt(i).razor(timecode)`

### Explicitly Unsupported in Premiere Pro 2019 (Returns Honest `UNSUPPORTED_OPERATION_IN_PPRO_2019`)
- `cancel_export_when_supported`: Premiere Pro 2019 (v13.1.4) does not expose an ExtendScript method to abort an active synchronous `exportAsMediaDirect` call or remove/cancel a queued job in `app.encoder`. Calling this tool returns an explicit `UNSUPPORTED_OPERATION_IN_PPRO_2019` status explaining how to cancel manually via the Premiere Pro progress dialog or Adobe Media Encoder UI.
