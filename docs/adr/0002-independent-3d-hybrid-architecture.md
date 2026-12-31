---
status: accepted
---

# Independent Pigma 3D Module with Rust Asset Core and Figma-Styled WebGL Layer

We will replace upstream Ligma's monolithic `three_d.js` with an independent Pigma 3D module whose interaction logic follows `ui-studio` (draft camera session, orbit/pan/zoom gestures, auto-framing, camera controls) inside a Figma UI3-styled interface, compatible with upstream Ligma's original 3D layer data. Heavy asset work (model file parsing, validation, companion texture packing, caching) moves into a dedicated Rust module, while real-time viewport preview and live canvas animation stay in a modular WebGL frontend layer.

## Considered Options

- **Full Rust rendering (wgpu / software rasterizer)**: Keeps all 3D code in Rust, but significantly increases binary size, adds cross-platform GPU driver risk, and still requires streaming rendered frames back into the WebView for interactive canvas playback.
- **Keep patching Ligma's monolithic `three_d.js`**: Fast short-term, but couples every interaction improvement to an 8,000-line upstream script.

## Consequences

- Binary size stays lean and interactive orbit/playback remains 60fps directly inside the WebView canvas.
- Asset parsing, validation, and storage boundaries are cleanly testable in Rust without a browser harness.
