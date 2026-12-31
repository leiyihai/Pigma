---
status: accepted
---

# Expose Headless Nine-Slice via Shared Core and Loopback Bridge

Both the embedded Pi Panel and external AI agents (Antigravity, Claude Code, Cursor) need to create, upgrade, and update nine-slice Figma components without opening the Power-Slice GUI. We bundle the single-source `@myfigma/nine-slice` core into Pigma's `bundled-image-tools` and execute it directly on `window.figma` while writing `myfigma.nineSlice.v1` to `sharedPluginData`, exposing the same Rust execution path to Pi (`pi_canvas`) and to external agents via a token-protected localhost loopback endpoint paired with a thin stdio MCP wrapper.

## Considered Options

- **Modify upstream `@figwright/mcp` and its external plugin**: Avoids a local loopback bridge, but couples our nine-slice schema to a third-party MCP release cycle and requires re-patching on every Figwright upgrade.
- **Pi-only internal tool**: Simpler, but leaves external agents unable to invoke Pigma's native nine-slice capability.

## Consequences

- Both internal and external callers share identical validation, slicing, error messages, and `myfigma.nineSlice.v1` compatibility with Power-Slice GUI and official Figma desktop.
- External agents configure the thin stdio MCP wrapper once and discover the running Pigma loopback port/token automatically from Pigma's local config directory.
