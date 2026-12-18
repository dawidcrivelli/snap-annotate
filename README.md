# Snap & Annotate

Personal Chrome extension: capture, stack, annotate, export. Runs fully offline.

## Install
1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → pick this folder
3. Pin the toolbar icon. Shortcuts: `chrome://extensions/shortcuts`

## Capture
| How | What |
|---|---|
| Popup → Visible tab / `⌥⇧V` | What's on screen in the current tab |
| Popup → Select region / `⌥⇧R` | Freezes the tab, drag a rectangle (click = whole view, Esc = cancel) |
| Popup → 🖥 Screen / window, editor → 🖥 Window | Any app window or screen via Chrome's share picker |
| Popup or editor → ⏺ Record | MP4 video of a window or screen |

The popup delay (none … 10 s) counts down on the toolbar badge before capturing; for screen/window it runs after you pick, so you can switch to the target app. Keyboard shortcuts capture immediately.

Every capture is appended to the open editor tab and copied to the clipboard (turn off: Export format → Copy on capture). Paste (`⌘V`) and drop files there too.

Captures open in focus (edit) mode; opening the editor, pasting, dropping or adding files shows the panels (tiling).

Closing the editor with changes not yet copied or downloaded asks first.

## Video
The editor has two modes (header: 📷 Image / 🎬 Video), each showing only its own controls. Recording switches to Video; a new image switches back.

Quality preset (Video mode sidebar) caps resolution, frame rate and bitrate: 720p 15 fps 1 Mbit/s, 1080p 30 fps 2.5 Mbit/s, native 30 fps 6 Mbit/s. Audio: system audio when shared in the picker, plus the microphone if ticked, mixed into one AAC track.

Stop with the editor's ⏹ button, the popup (⏹ Stop recording; the toolbar badge shows REC) or Chrome's "Stop sharing". The editor then shows the clip: scrub, **Start here** / **End here** to trim, **Save MP4**. A trimmed clip is re-encoded in real time (as long as the kept span).

On macOS, if the Window tab only offers "Choose a window" (system picker), set `chrome://flags` → ScreenCaptureKit picker to Disabled.

## Edit
`V` select/move · `C` crop · `T` text with background · `R` box · `A` arrow · `P` freehand · `H` highlighter (straight only) · `N` numbered step
`[` `]` size · `F` focus (hide settings + image tray) · `Del` delete · `⌘Z` / `⌘⇧Z` undo/redo · `⌘C` copy · `⌘S` download

Sizes are free (slider/number, S/M/L presets), per kind: line width, font, marker, step.

Text has two modes (box toggle next to the colors). **On a box** (default): the colors pick the box; the text is **A** (white or black, whichever reads best), or another color from the **A** popover. **Bare**: the colors pick the text; **A** reads against the image.

Any tool grabs an existing element under the pointer (move cursor): click to select and restyle, drag to move. A just-drawn element stays selected too. The selection has handles: box sides/corners, arrow and highlight ends, text corner (font size), step edge (radius), freehand corners (scale). Boxes also get a rotation knob (snaps to right angles; Shift = 15° steps).

Annotations belong to the image they start on and follow it through reorder, rotate, crop and resize. Layout is linear (vertical/horizontal); a grid is only suggested when the strip gets long.

## Files
- `background.js`: capture, delay badge, region picker, hand-off to the editor
- `popup.*`: delay and capture mode
- `editor.*`: stacking, annotation, export
- `video.js`: screen recording, trim, MP4 export
- `png8.js`: palette PNG encoder (runs in a Worker)
- `tests/e2e_ext.mjs`: loads the extension in headless Chrome, drives captures and tools (`cd tests && node e2e_ext.mjs`)
