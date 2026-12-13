# Draftline

Lightweight, mobile-friendly canvas notepad built for fast capture and **one-click agent handoff**.
Static files only (no build step) — runs on GitHub Pages or any cPanel host.

## Features
- **Ink canvas:** pen, highlighter, partial eraser (splits strokes), undo/redo, pan (select tool, wheel, or two fingers).
- **Shapes & connectors:** rect, circle, diamond, line, arrow — drag, resize via end handles, add a label and role.
- **Structured blocks:** text notes (with a highlight toggle), editable tables, imported images with captions.
- **Voice:** `MediaRecorder` audio + Web Speech API live transcript, timestamped on the note's timeline. Playback/download in the transcript drawer.
- **Storage:** IndexedDB (notes + audio), works offline as a PWA. Multiple notes.
- **Handoff to Agent:** compiles the note into a deterministic Markdown + JSON payload, copies it to the clipboard, and offers `.md` / `.json` / snapshot downloads, Share, and optional server save.

## Run locally
```
python3 -m http.server 8000   # then open http://localhost:8000
```
Microphone access needs HTTPS (or localhost).

## Deploy
- **GitHub Pages:** Settings → Pages → deploy from branch `main`, root.
- **cPanel:** upload the repo files to `public_html/draftline/` over HTTPS.
  - Optional server save: copy `config.example.php` → `config.php` (set a long random token), upload `save.php`, and set `saveEndpoint: "save.php"` in `config.js`. Snapshots land in `snapshots/` (web access denied by `.htaccess`; read via File Manager/SFTP). The first save prompts for the token.

## Handoff format
Sections: header → objective → typed & highlighted notes → shapes/tables/images → voice transcript → raw JSON. Same note + same timestamp = identical output. Timestamps are seconds since the note was created.

## Notes
- Speech recognition is browser-dependent (best in Chrome/Safari). On some Android browsers the mic can't be shared between recording and recognition; the app falls back to transcript-only.
- Once a stylus is detected, finger touches pan instead of draw (palm rejection).
- Shortcuts: `V` select, `P` pen, `H` highlighter, `E` eraser, `Ctrl/Cmd+Z` undo.
