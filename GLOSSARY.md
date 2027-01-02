# Pigma

A customized Figma desktop client for personal UI design workflows, combining an embedded Pi assistant, built-in image and nine-slice tools, a manual-pin left Plugin Dock, and an independent 3D model module.

## Language

### Workspace & Panels

**Pi Panel**:
The embedded AI assistant side panel attached to a Figma Design tab on the right side of the canvas.
_Avoid_: Agents panel, chat drawer

**Properties Panel**:
Figma's native right-hand inspector showing design, prototype, and export properties for the current selection.
_Avoid_: Inspector bar, right sidebar

**Plugin Dock**:
Pigma's built-in left-sidebar launcher where the user manually pins frequently used development and saved Figma plugins.
_Avoid_: Plugin rail, ExBar

### Pi Panel

**Selection Chip**:
The context widget in the Pi Panel composer holding the target Figma layers for the next prompt—mirroring the foreground canvas selection live by default, or holding a locked set of layers captured via Canvas Pick Mode—along with component target scope and reference snapshot actions.
_Avoid_: Selection badge, active layer tag

**Canvas Pick Mode**:
An explicit layer-picking session initiated from the Pi Panel that hands focus to the Figma canvas for native multi-selection and locks the chosen layers into the Selection Chip upon exit.
_Avoid_: Eyedropper mode, canvas overlay selector

**Component Scope**:
The edit target policy on the Selection Chip when the selection includes a local component instance or a layer inside one, specifying whether edits apply only as overrides on the selected instance or propagate to its main component.
_Avoid_: Instance mode, master toggle

**Node Pill**:
An inline clickable reference to a specific Figma layer in a Pi message or tool summary that selects and zooms to that layer on the canvas.
_Avoid_: Layer link, node chip

**Session Tree**:
The single-session branching message graph formed by editing or regenerating turns, allowing in-place switching between sibling branches without rolling back Figma canvas edits.
_Avoid_: Fork chain, version history

**Steps Bar**:
The live checklist in the Pi Panel tracking pending, active, and completed milestones during a multi-step task.
_Avoid_: Todo widget, progress banner

**Question Card**:
An inline interactive prompt where Pi pauses a turn to collect structured single-choice, multi-choice, or free-text clarification from the user.
_Avoid_: Clarify modal, survey box

### Image & Nine-Slice Tools

**Image Toolbox**:
The horizontal bar of Pigma's built-in image processing actions shown in Figma's image action bar or as a bottom fallback bar on multi-image selection.
_Avoid_: Image bar, toolbelt

**Headless Nine-Slice**:
Programmatic, windowless execution of the nine-slice component generator (`create`, `upgrade`, `update`) shared by both the embedded Pi Panel and external AI agents.
_Avoid_: Auto-slice, silent Power-Slice

**Nine-Slice Record**:
The metadata stored on a nine-slice main component describing its source image size, pixel margins, and overlap flag so both Power-Slice GUI and Headless Nine-Slice recognize and update it consistently.
_Avoid_: Slice state, component tag

### 3D Models

**Model Layer**:
A Figma canvas layer backed by a 3D model asset and camera/lighting/animation state, rendered as a static baked frame for standard viewers and animated locally when live canvas playback is enabled.
_Avoid_: 3D node, mesh frame
