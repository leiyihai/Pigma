---
status: accepted
---

# Interactive Pi Panel Subprotocol via Bundled Extension

The Pi Panel needs live task tracking (`Steps Bar`), structured mid-turn clarification (`Question Card`), and confirmation gates before destructive Figma canvas operations without introducing approval prompts on routine design edits. We implement these interactions in Pigma's bundled Pi extension (`panel-figwright.js`) over Pi RPC's `extension_ui_request` channel—using `setStatus` for non-blocking `Steps Bar` updates and namespaced `pigma:*` `input` dialogs for blocking `Question Card` prompts and destructive-action gates—while keeping `--approve` enabled so routine canvas edits run uninterrupted.

## Considered Options

- **Modify vendored Figwright `tools.json`**: Adds interactive tools alongside Figwright's canvas schema, but mutates vendored upstream files (`src-tauri/vendor/figwright/tools.json`) and introduces merge conflicts on every Figwright upgrade.
- **Disable `--approve` globally**: Routes canvas mutations through Pi's generic tool-approval flow, which adds constant friction to routine edits while still failing to provide structured `Question Card` inputs or live `Steps Bar` milestones.

## Consequences

- Vendored Figwright definitions remain unmodified, and all Pigma-specific UI protocol extensions stay isolated in `panel-figwright.js` and the Pi Panel host bridge.
- Routine canvas mutations remain fast under `--approve`, while destructive operations and mid-turn clarifications reliably block on structured `pigma:*` dialogs and `setStatus` keeps the `Steps Bar` synchronized without interrupting the turn.
