# CVAT Taka Note Checker (Chrome extension)

Shows a floating panel on CVAT job pages for the frame you are on:
- File-name amount vs. sum of `note_*` labels (✓ / ✗)
- `num_` (max 3 per note) and `text_num_` (max 1 per note) checks
- Attribute counts (visibility, side, series, truncated, uncertain) and a per-note table
- Count of frames with issues in the job, with ◀ prev / next ▶ buttons to jump between them

## Install (once, about a minute)
1. Unzip `cvat-note-checker.zip` into a folder you'll keep (for example `Documents\cvat-note-checker`).
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder (the one that contains `manifest.json`).
5. Open or reload a CVAT job page. The panel appears near the top right.

## Use
- The panel follows the frame number automatically.
- It reads **saved** annotations. After you edit, press **Ctrl+S**; the panel reloads about 2 s later. **↻** reloads it manually.
- Drag the dark header to move the panel. **–** minimises it, and **Alt+Shift+Q** hides or shows it.

## Different CVAT address?
Edit `manifest.json` → `matches`, add your URL (for example `"https://app.cvat.ai/*"`), then click the reload icon on the extension in `chrome://extensions`.

## Change the rules
They're at the top of `content.js` (`MAX_NUM_PER_NOTE`, `MAX_TEXT_PER_NOTE`, label patterns). Reload the extension after editing.
