# AGENTS.md

## What this is

Ligma is a lightweight desktop app for Figma on macOS, Windows and Linux, built with Tauri 3. It opens figma.com in the system webview (WKWebView on macOS, WebView2 on Windows) instead of bundling a browser engine, and in Chromium through Electron on Linux, which has no system Chromium webview (the engine is picked in `engine` in `main.rs`), and adds tabs, Google sign-in, low memory use, color themes, plugins in the left rail, development plugins and Discord Rich Presence.

- `src-tauri/src/` is the app, one module per feature: `tabs.rs` the tabs, `auth.rs` sign-in, `appearance.rs` themes, `interface_font.rs` the interface font, `plugins.rs` the left rail and development plugins, `presence.rs` and `discord_ipc.rs` Discord, `mcp_bridge.rs` and `mcp_clients.rs` AI tools through Figwright (its plugin code is vendored in `src-tauri/vendor/`), `updater.rs` updates
- `wkwebview.rs`, `titlebar.rs`, `pressure.rs` and `web_auth.rs` are macOS only, `webview2.rs`, `frame.rs` and `figma_scheme.rs` are Windows only, `electron.rs`, `x11.rs` and `desktop_entry.rs` are Linux only. Linux runs Ligma's own Tauri runtime for Electron, `src-tauri/runtime-electron/`, which starts Electron and drives its windows and pages from Rust (see its README)
- `dist/` holds Ligma's own pages: the tab bar (`index.html`), settings, menus, tab previews and prompts. `dist/themes.js` is the source of truth for themes
- `site/` is the project website, published to GitHub Pages from `main`
- `scripts/` holds the release notes, Discord asset, memory measuring and worktree pruning scripts, `docs/` the feature, memory and development docs
- `PRODUCT.md` describes the product, its users and its voice, read it before UI or copy changes
- Every release needs a `## <version> - <date>` section in `CHANGELOG.md`, the release workflow fails without it. See `docs/DEVELOPMENT.md` for releasing
- All three platforms are supported, keep `cfg(target_os = ...)` paths in step and don't break the other platforms' builds

## Conventions

- Comment only when it helps contributors understand non-obvious behavior
- Use scoped Conventional Commits, e.g. `fix(tabs): ...`, `feat(plugins): ...`, `chore(site): ...`
- Release commits are `chore(release): vX.Y.Z`
- Keep commit messages to the subject line, avoid commit bodies unless absolutely necessary, and keep them very short when used
- Never add co-author trailers, "Generated with" lines or any other AI or agent attribution to commits, PRs, issues or files. Commits and PRs carry no sign of an agent

## Branching

- Every feature or fix goes on its own branch, never straight onto `main`
- Before the first edit, branch from an up-to-date `main`: `git switch main && git pull && git switch -c feature/<short-slug>` (`fix/<short-slug>` for bug fixes)
- If you're already on a branch for the same work, keep using it. If it's for different work, ask before switching
- Commit to the branch and push it with `git push -u origin <branch>`. Open a PR against `main` only when asked, and don't merge it yourself
- Release commits and tags are the one exception: they're made on `main` after the feature branch has been merged
- After a merge or release, run `npm run prune -- --yes` to remove worktrees and local branches already on `main`. See `docs/DEVELOPMENT.md`

## Text Conventions

- Do not put periods at the end of comments
- Do not put periods at the end of user-facing strings, unless the string is more than one sentence long

## Headless Nine-Slice (`nine_slice`)

Pigma bundles the single-source `@myfigma/nine-slice` core into `src-tauri/bundled-image-tools/nine-slice-core.js` (staged via `build.rs` with `PIGMA_IMAGE_TOOLS_DIR` override) and executes it windowlessly on `window.figma` through `src-tauri/src/pigma_nine_slice.js` and `pigma_image_tools::run_nine_slice`. It writes `myfigma.nineSlice.v1` geometry to `sharedPluginData` (`myfigma_nine_slice` / `record`) so Power-Slice GUI and official Figma desktop recognize generated or upgraded components.

- **Pi Panel**: `nine_slice` is registered directly in `src-tauri/src/pi_canvas_extension.js` (leaving `src-tauri/vendor/figwright/tools.json` pure) and routed by `pi_canvas.rs`
- **External agents**: `src-tauri/src/nine_slice_bridge.rs` runs a `127.0.0.1:0` loopback HTTP/JSON bridge authenticated by a per-launch random bearer token written to `nine-slice-bridge.json` in Pigma's app local data dir (removed on clean shutdown). Configure `scripts/pigma-tools-mcp.mjs` as a zero-dependency stdio MCP server:

```json
{
  "mcpServers": {
    "pigma-tools": {
      "command": "node",
      "args": ["<repo>/scripts/pigma-tools-mcp.mjs"]
    }
  }
}
```

### `nine_slice` parameters

- `action`: `"create" | "upgrade" | "update"` (required)
- `nodeId`: target layer or main component ID, supports `123:456` or `123-456` (required)
- `margins`: `{ left, top, right, bottom }` non-negative pixel margins whose opposite sums stay below width/height (required). Leave a small safe buffer (+4 to +8 px beyond the tightest corner arc, border stroke, bevel, or outer glow) rather than cutting right on the razor edge, while still keeping `left + right < width` and `top + bottom < height`
- `mode`: `"compact" | "direct"` (optional, `create` only, defaults to `"compact"`). `"compact"` shrinks stretchable regions into a compact reusable base component; use `"direct"` only when preserving exact original pixel dimensions is explicitly required
- `overlap`: `boolean` (optional, forced `false` in `compact` mode)
- `name`: `string` (optional, `create` only)
- `sessionId` / `fileName`: optional target file selector on the external MCP bridge (use `list_files` to inspect connected files)

### Examples

```json
{ "action": "create", "nodeId": "10:2", "margins": { "left": 20, "top": 16, "right": 20, "bottom": 16 }, "name": "Button Slice" }
{ "action": "create", "nodeId": "10:1", "margins": { "left": 20, "top": 16, "right": 20, "bottom": 16 }, "mode": "direct", "name": "Exact-Size Card" }
{ "action": "upgrade", "nodeId": "20:1", "margins": { "left": 14, "top": 14, "right": 14, "bottom": 14 } }
{ "action": "update", "nodeId": "20:1", "margins": { "left": 18, "top": 16, "right": 18, "bottom": 16 } }
```
