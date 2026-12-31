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
