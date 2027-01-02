---
status: accepted
---

# Single-File Session Tree Branching in Pi Panel

Users editing or regenerating turns in the Pi Panel expect inline `< 1/2 >` branch switching inside the current conversation without losing prior alternatives or reverting work on the Figma canvas. We build conversation branching on Pi's single-file append-only session tree (`get_tree` plus extension-bridged `navigateTree`) rather than spawning a new session file via RPC `fork`, and we scope branch navigation strictly to conversation context so switching branches never rolls back Figma canvas mutations. Explicit file-level `fork` remains available only as a secondary action when a user intentionally wants a separate session file.

## Considered Options

- **Multi-file RPC `fork` per edit or regeneration**: Uses Pi's existing `fork` RPC directly, but splits every branch into a separate session file, clutters session history, and prevents seamless in-place `< 1/2 >` sibling navigation within one conversation.
- **Couple branch navigation to Figma canvas rollback**: Attempts to undo or snapshot-restore canvas edits when switching branches, but Figma's live document can be edited concurrently by the user or collaborators, making automatic canvas rollback unreliable and potentially destructive.

## Consequences

- Edits and regenerations append sibling branches inside a single Session Tree, keeping history unified while enabling instant `< 1/2 >` branch switching.
- Switching branches changes only the conversation context sent to Pi; existing Figma canvas edits stay intact, avoiding accidental loss of design work.
- Explicit file-level `fork` stays decoupled as a secondary workflow for starting an independent session.
