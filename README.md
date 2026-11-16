# Brimgauge

A focused context gauge for the Antigravity Desktop agent manager. It answers one question: **how close is this session to auto-compaction?**

---

## Why Brimgauge exists

Most tools measure context by dividing token usage by the model's advertised maximum window (e.g. 1,048,576 tokens). But **Antigravity does not wait for 1M tokens**. It auto-compacts sessions at roughly **255,500 tokens** (~24% of the advertised window).

When a generic gauge shows you at "24%", you are actually at 100% of what matters. Brimgauge measures distance to the real compaction threshold, giving you actionable awareness and clear guidance before a compaction resets your context mid-task.

### Core capabilities
- **Hero arc gauge**: 180-degree semicircle peripheral instrument. Displays remaining tokens centered inside the arc with automatic font scaling, thin radial cuts at the 60%, 80%, and 92% state boundaries, and clear status summaries.
- **Pure black and white design**: Grounded in pure black (`#000000`) in dark theme and pure white (`#FFFFFF`) in light theme to match Antigravity Desktop, with a dedicated four-step state color ramp (Plenty of room `#35B6D6`, Filling up `#E8C547`, Compact soon `#F2873B`, Imminent `#F0505A`).
- **Offline typography**: Embedded subset fonts (`Bricolage Grotesque` for figures and brand, `Atkinson Hyperlegible` for readable text at all sizes) encoded directly in the offline bundle under SIL Open Font License.
- **One-click `/compact`**: One click on "Compact now" sends `/compact` directly through the sidecar messaging API when available, with automatic clipboard copy fallback and single-point feedback.
- **Learns from past compactions**: Dynamically inspects recent compaction checkpoints on your machine to find exact observed limits. Excludes manual `/compact` triggers from corrupting automatic trigger thresholds, never allows learned limits below safe observations, and requires 2+ consistent trigger observations before shifting default limits.
- **Readable chat titles**: Automatically resolves readable chat titles from the first non-empty line of the conversation request without joining following text.
- **Tool context attribution**: Breakdown showing which agent tools consumed context across the cycle or whole session (with sentence-case tool names in "plenty" blue), plus top single jumps.
- **Recent turns**: Visual bar chart comparing recent turn growth against the tokens left, warning if recent spikes would overflow.
- **Context over time**: Semicircular / flat line chart showing the current cycle in the active state color and prior cycles dimmed.
- **Cycle rhythm & cache hit rate**: Tracks floor context sizes after compaction, cycle duration, and cache read efficiency.

---

## Installation

### Requirements
- **Antigravity Desktop 2.24.0+**
- **Node.js 20.4+** on `PATH`
- No other dependencies

### Install
Install Brimgauge for all your workspaces:

```bash
npx brimgauge install
```

This installs into `~/.gemini/config/plugins/brimgauge` (on Windows, `%USERPROFILE%\.gemini\config\plugins\brimgauge`).

### Install for one project only
To install into a specific workspace instead:

```bash
npx brimgauge install --project
```

This installs into `./.agents/plugins/brimgauge` in the current folder.

### Activate
Restart Antigravity Desktop. Then in chat, click the skill link or ask the agent:
> *"Open Brimgauge to check my context."*

### Update
To update to the latest release:

```bash
npx brimgauge@latest update
```

Updates preserve any custom edits you made to `brimgauge.config.json`.

### Uninstall
To remove the plugin:

```bash
npx brimgauge uninstall
```

### Upgrading from Headroom
Brimgauge was previously named Headroom. Running `install` (or `update`) automatically detects and removes the legacy Headroom plugin folder if one is found.

### Troubleshooting
- **Node version too old**: Node.js 20.4.0 or higher is required. The installer validates your Node version on launch and reports a clear message if it needs updating.
- **Plugin not showing up**: Ensure Antigravity Desktop has been completely restarted. Verify that the plugin directory exists in `~/.gemini/config/plugins/brimgauge` (or `.agents/plugins/brimgauge` for project installs).
- **Editing configuration**: Your configuration file is located directly in the installed plugin folder under `sidecars/brimgauge/brimgauge.config.json`.

---

## Configuration (`brimgauge.config.json`)

Located in the installed plugin folder under `sidecars/brimgauge/brimgauge.config.json`:

| Key | Default | Meaning |
|---|---|---|
| `models` | List of models | Substring matcher with model `window` and `compactAt` limits |
| `defaultWindow` | `1048576` | Advertised token window for unknown models |
| `defaultCompactAt` | `255500` | Default compaction limit for unknown models |
| `states` | `{ "ok": 0.6, "watch": 0.8, "soon": 0.92 }` | Progress cut-offs for status transitions |
| `learning.enabled` | `true` | Learn limits dynamically from recent sessions |
| `learning.maxSessions` | `10` | Maximum recent transcripts scanned for learning |
| `learning.manualBelowFraction` | `0.9` | Checkpoints below 90% of default are classified as manual |
| `learning.clampFraction` | `0.1` | Sanity clamp rejecting learned limits outside ±10% of default |
| `paceTurns` | `5` | Number of recent completed turns used to calculate pace |
| `recentTurns` | `8` | Number of recent turns displayed in the recent turns chart |
| `activeGapMinutes` | `10` | Maximum gap between responses considered active time |
| `projectionWindowMinutes` | `15` | Window of active minutes used to project compaction ETA |
| `titleMaxChars` | `48` | Maximum length of shortened chat titles |
| `compactTemplate` | Text | Default editable focus instructions for `/compact` |
| `brainDir` | `null` | Path to brain directory (defaults to `~/.gemini/antigravity/brain`) |
| `pollSeconds` | `3` | UI refresh interval |

---

## Undocumented internals & discovery notes

### Theme source & detection
Brimgauge checks whether `window.sidecar` (or the sidecar SDK) reports the host theme. If unavailable, it follows `prefers-color-scheme` from the operating system, which may differ from Antigravity's internal theme setting. `color-scheme` is set to match.

### Title discovery
1. **Sidecar API**: `sidecar_sdk` exports only `SidecarApp` and `Response`. `window.sidecar` provides `fetch`, `conversationId`, and `agent.sendMessage`. No title or conversation list methods exist.
2. **Conversation directories (`~/.gemini/antigravity/brain/<id>`)**: Contains user artifacts and internal files in `.system_generated/` (`logs`, `steps`, `tasks`, `messages`), but no plaintext title file.
3. **Sibling stores**: `conversations/<id>.db` contains SQLite tables with opaque protobuf binary blobs (`trajectory_metadata_blob`, `battle_mode_infos`), and `conversation_summaries.db` contains an FTS5 token index without clean human-readable title columns.
4. **Implementation**: Brimgauge reads only the first line of each transcript (capped at 256 KB) to extract the primary user request inside `<USER_REQUEST>`, takes the first non-empty line, strips markdown heading markers and tags, truncates to 48 characters with an ellipsis, and caches the result by file modification time.

### Interfaces used
- Session transcript format (`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript_full.jsonl`)
- `CHECKPOINT` resumption markers (`# Resuming from a compaction`)
- Client-side bridge `window.sidecar` (`sidecar.fetch`, `sidecar.conversationId`, `sidecar.agent.sendMessage`)
- Sidecar app lifecycle and RPC via `sidecar_sdk`

---

## Open Font Licenses

This software embeds subset builds of the following typefaces:

### Bricolage Grotesque
- Copyright 2023 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage)
- Licensed under the SIL Open Font License, Version 1.1 (http://scripts.sil.org/OFL)

### Atkinson Hyperlegible
- Copyright 2020 Braille Institute of America, Inc. (https://www.brailleinstitute.org/freefont)
- Licensed under the SIL Open Font License, Version 1.1 (http://scripts.sil.org/OFL)

---

## License

Proprietary. Free to install and use, but not open source: copying, modification, redistribution and reverse engineering are not permitted. See `LICENSE`.

