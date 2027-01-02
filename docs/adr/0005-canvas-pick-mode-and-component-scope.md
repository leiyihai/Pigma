---
status: accepted
---

# Dual-State Canvas Pick Mode and Two-Tier Component Scope in Pi Panel

Designers referencing layers in complex Figma files need native multi-selection (canvas marquee, `Shift+Click`, deep `Ctrl+Click`, and left-sidebar layer tree selection) without losing targets when panning or switching pages, while keeping `@` mentions fast and focused on workspace files and disambiguating edits on component instances versus main components. We remove canvas nodes from the `@` mention menu, upgrade the `Selection Chip` to a dual-state model—live-mirroring the foreground selection by default and locking an additive target set (up to 30 layers, across pages) via explicit `Canvas Pick Mode` exited through HUD/tray confirmation controls or `Ctrl+Enter` without intercepting Figma's native `Escape` or `Enter` keys—and pair automatic instance lineage metadata with a lightweight `Component Scope` toggle (`instance-only` by default, switchable to `main-component`) backed by a `Question Card` confirmation gate whenever an `instance-only` prompt requires structural mutations forbidden on Figma instances.

## Considered Options

- **Populate `@` mention menu with canvas layers**: Queries `get_document` on `@` input, but shallow traversal misses nested UI controls while larger lists bury workspace files and add unnecessary Figma bridge polling.
- **Intercept `Escape` or `Enter` on the Figma canvas to exit `Canvas Pick Mode`**: Conflicts directly with Figma's native selection keys (`Escape` to clear mis-selections, `Enter` and `Shift+Enter` to traverse child and parent layers).
- **Pure manual picking or persistent cross-turn locks**: Requiring manual pick mode for every single-layer edit adds friction to quick tweaks, while keeping targets locked after sending causes stale layer context to leak into unrelated follow-up turns.
- **Mandatory upfront modal for every instance selection**: Interrupts routine text, color, and property overrides that accounts for most instance edits, whereas purely implicit AI guessing risks unintended global mutations on shared main components.

## Consequences

- Typing `@` in the composer searches only workspace files, eliminating Figma document polling during text entry.
- `Selection Chip` stays zero-friction for quick single-turn edits, locks multi-layer and cross-page selections reliably during `Canvas Pick Mode` (auto-collapsing the 640px panel only when remaining canvas width falls below 420px), exports 1–4 selected layers as individual crisp reference images on demand, and resets cleanly to live-mirroring once the prompt is sent.
- Selection metadata resolves owning instances for deeply nested sub-layers (`I...;...`) and counts same-page instances without cross-page main-thread stalls, allowing routine overrides to run uninterrupted while structural or global component changes are explicitly scoped or gated via `Question Card`.
