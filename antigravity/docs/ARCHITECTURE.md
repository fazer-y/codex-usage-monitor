# Architecture

`desktop/native` contains the WPF bar and a Win32 observer. The observer reads window geometry, focus, and the caption from Antigravity Desktop. The controller translates observations into window placement and renders a usage snapshot over a private stdio connection.

`lib/window-selection.js` resolves the caption to a unique conversation from the local summary index. Captions that match multiple titles are left unresolved. `lib/session-store.js` opens the selected SQLite database read-only. SQLite's data version avoids repeated parsing on idle refreshes. A bounded, in-memory cache retains decoded generation records across chat switches.

`lib/generation.js` reads generation usage, model names, and timing from the SQLite protobuf records. [CodeBurn's storage notes](https://github.com/getagentseal/codeburn/blob/main/docs/providers/antigravity.md) document the underlying SQLite format. The reader counts user input and tool steps from the steps table.

`desktop/native/StripEditor.cs` edits a local copy of the metric order and visibility. The controller validates the complete set of metrics and saves it with the window placement. Presentation filters only the title bar. The sidebar always receives the full snapshot.

## Sidebar and history

`desktop/sidebar.js` serves static assets from `web/` and exposes two read-only operations through the [Antigravity Sidecar SDK](https://antigravity.google/docs/sidecars). The page uses the SDK's authenticated POST requests. Both data routes disable HTTP caching.

- `/api/snapshot` reads the conversation ID provided by the host. When the host omits the ID, the controller uses the active or most recently matched window caption.
- `/api/history` lists catalog entries and revisions, then accepts batches of up to six IDs from that catalog. Each revision includes the local time zone and the state of the SQLite database and its write-ahead log.

`lib/history.js` opens a separate read transaction per conversation and groups deduplicated responses by request day and model. The timestamp comes from the model step. Requests without a date contribute to all-time totals. Project labels use the first workspace folder name and project keys use a hash. The page retains aggregates in memory, requests changes when visible, and replaces the previous report after a complete refresh.

The dashboard shares aggregation, grouping, and calendar code with the Codex edition in the repository's `desktop/dashboard/` directory. The Windows package includes these modules alongside the Antigravity runtime.

## Installation

`desktop/install-plugin.js` stages a versioned runtime, writes the Sidecar descriptor and plugin manifest, then enables both entries in the active profile. Setup verifies existing files before reusing a runtime. A failed update rolls back the files written by that attempt. The native bar runs as a single instance in the Windows user session and closes when the host window exits.

## Build and test

Run these commands from the `antigravity` folder using Windows x64 and Node.js 24 or later.

| Command | Result |
| --- | --- |
| `npm test` | Run the data, controller, and native layout tests. |
| `npm run build` | Compile the Windows executables. |
| `npm run install:plugin` | Build and install the Sidecar into the current Antigravity profile. |
| `npm run package:windows` | Build the installer and its SHA-256 checksum in `dist/`. |
| `npm start` | Launch the bar manually while Antigravity is open. |

The release installer accepts `/quiet` for unattended installation.
