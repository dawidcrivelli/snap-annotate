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
| Popup or editor → 🖥 Screen / window | Any app window or screen via Chrome's share picker |

The popup delay (none … 10 s) counts down on the toolbar badge before capturing; for screen/window it runs after you pick, so you can switch to the target app. Keyboard shortcuts capture immediately.

Every capture is appended to the open editor tab. Paste (`⌘V`) and drop files there too.

## Edit
`V` select/move · `C` crop · `T` text with background · `R` box · `A` arrow · `H` highlighter (straight only) · `N` numbered step
`Del` delete · `⌘Z` / `⌘⇧Z` undo/redo · `⌘C` copy · `⌘S` download

Annotations belong to the image they start on and follow it through reorder, rotate, crop and resize. Layout is linear (vertical/horizontal); a grid is only suggested when the strip gets long.

## Files
- `background.js`: capture, delay badge, region picker, hand-off to the editor
- `popup.*`: delay and capture mode
- `editor.*`: stacking, annotation, export
- `png8.js`: palette PNG encoder (runs in a Worker)
