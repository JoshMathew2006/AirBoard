# Airboard

Gesture-controlled smart mirror: Electron shows a mirrored full-screen webcam feed with a holographic hand UI on top, driven by MediaPipe hand tracking. Formerly called Widget Hub. Works with either hand.

## Running
- `npm start` in this folder (physics-sandbox). Electron 45.x.
- Saving anything in `client/` auto-reloads the mirror. `electron-main.js` changes need a restart.
- Keys: Esc quits, F11 full screen, Ctrl+Shift+I DevTools, ` (backtick) opens the tuning panel.
- "Unable to create cache / Access is denied" = a second copy is running.

## Working on the code
- Every gesture or look number lives in `client/tuning.js`, and every one must also get a slider in `client/tuner.js` SPEC. A key missing from tuning.js fails silently, so check both whenever you add one.
- After each change, check the whole flow for bugs (missing returns, undefined fields, ordering) before saying it's done.

## Security rules (keep in force)
- Electron and webviews stay locked down: no Node in webviews, contextIsolation on, sandbox on, no preloads in webviews, mirror page can't navigate away. Keep Electron updated.
- Permissions: only the mirror page itself (file://) gets `media` and `clipboard-sanitized-write`. Webviews get nothing.
- Never log keystrokes. Keep secrets out of code and out of GitHub.
- The Milo bridge only accepts POSTs with Origin "null" (the file:// page). Never allow all origins.
- The Milo office key is read from `office_key.txt` in the Milo folder by the main process. Never hard-code it.
- Never commit: `server/spotify_secrets.json`, `server/spotify_token.json`, `node_modules/`, watcher log files, `office_key.txt`, `office/milo_glb.js`, Mixamo FBX/glb files. Run `git status` before every commit, and only commit when asked.

## Files
- `electron-main.js`: window on the built-in display (`--screen=N` override), single-instance lock, permission handlers, `will-attach-webview` hardening (partitions `persist:claude`, `persist:milo`; the Milo office URL http://127.0.0.1:8770/ gets `?key=` added here), file-watch reload.
- `client/mirror.html`: video, `#pages`, `#gl` (three.js walkie), `#overlay` canvas, `#status`, `#debug`, `#rangeFrame`. Has a CSP meta tag: any new host (fetch, frame, font) must be added there.
- `client/mirror.js`: MediaPipe 0.10.14 (pinned), numHands 1, one detection per camera frame, `toScreen` maps through the object-fit cover crop and mirrors. `measure(p)` computes every hand feature once per frame (normalized by palm width). Then: palm hub state machine, page gestures, walkie, distance frame, corner readout, `initTuner`.
- `client/pages.js`: full-screen pages (APPS map). Max 5 open, least recently used closes. Exports launchApp, showMirror, isPageOpen, minimize, restore, switchPage, closeCurrent, closePanel, pagesSummary.
- `client/tuning.js` / `client/tuner.js`: all numbers / live slider panel with Export (writes a full tuning.js).
- `client/walkie3d.js`: three.js r160 radio, pixel ratio 1.
- `client/spotify.js`: Spotify widget (now playing, playlists, liked, albums, search with on-screen keyboard, queue, devices). A stack of views, all made by `makeView`. Dark page: class `w-dark` also switches the hand cursor to green.
- `server/`: uvicorn (Python) on localhost:8000. `electron-main.js` starts it if port 8000 is free and stops it on quit. `server/spotify.py` holds the Spotify login; the mirror uses `/spotify/api/*`, which needs the `X-Airboard: 1` header and never sends CORS headers (that's what keeps websites out: don't add CORS). The old Edge page still uses the websocket.
- Spotify's API changed in 2026: playlist contents are at `/playlists/{id}/items` (field `item`), saving is `PUT /me/library?uris=`, search returns 10 at most, no artist top tracks.
- Old Edge page (`index.html`, `client.js`): kept until the mirror replaces it; Milo still opens it.

## Gestures now
- Hub (only when no page is on screen): fingertips together (smoothed, with a slip grace) → spread to open, slide palm to highlight, fan-close (squeeze straight fingers) to select, wrist flick = next hub page, fist = cancel.
- Two-finger fold down = minimize (only on a page). Two-finger raise = restore last minimized (only on the mirror).
- Palm turn (quick drop in `facing`) = next page.
- Walkie: thumbs up held → radio appears; thumb pressed into index finger = push-to-talk to Milo (POST /talk/start and /talk/stop on 127.0.0.1:8767; presses under 150 ms never reach Milo, stops wait so a press lasts ≥ 400 ms, because a quick tap-tap quits Milo).
- Distance frame: border is green (good), red (too far, `RANGE_FAR`), yellow (too close, `RANGE_CLOSE`). Size = max(wrist-to-middle-knuckle, palmWidth × 1.5) / screen height, so palm turns don't read as far. Gestures can only START while green; ones already running keep going.
- Removed after testing (don't bring back without asking): motion swipes, two-finger tilt, four-finger fold close.
- MediaPipe handedness labels are swapped (frames aren't mirrored), so left/right is worked out from geometry instead.

## In progress: real widgets + hand cursor
Order agreed: cursor → Timer → Weather → Notes → Spotify (done; Notes is still to do). "Same high-tech finish, but full usability first."
- Cursor (designed, not yet in the code): only on widget pages (not the mirror, not webviews, not while hub/walkie is up). Steered by the midpoint of thumb tip and index tip (stable while pinching), stretched from screen center by `CURSOR_GAIN`, One Euro smoothed (`CURSOR_MIN_CUTOFF` / `CURSOR_BETA`). Pinch = press (`PINCH_AT`), release with hysteresis (`PINCH_RELEASE`); moved less than `CLICK_SLOP` px = click, else drag. Dispatches pointerdown/move/up + `.click()`. Snaps to the nearest `[data-hit]` element within `CURSOR_SNAP` px and gives it a `.hot` class (`.pressed` while held). A pinch can only start while the distance frame is green; folds are ignored while pinched.
- Shared widget styling in `client/widgets.css` (chamfered teal HUD buttons, min ~72 px tall).
- Timer: presets 1/5/10/15/25/45 min, −1/+1/+5 min, Start/Pause/Dismiss, Reset, SVG progress ring. State lives at module level so it keeps counting and beeps (WebAudio, 30 s max) even when minimized or closed.
- Weather: real widget replacing the simple open-meteo page.
- Notes: cursor-driven, saved locally, with voice dictation through a new `/transcribe` route on the uvicorn server using faster-whisper (offline). The browser's own speech recognition doesn't work in Electron.

## Later / known issues
- Milo hears silence on some presses ("Didn't catch that"): likely the Windows default mic switching when the monitor is plugged in. Milo-side issue (handled in the Milo project).
- Reliability plan: strict pipeline (quality gate → features → one classifier → state machine), prompted test mode with accuracy logging, record/replay of landmarks.
- A close-page gesture; removing the debug readout and unused `shape`/`fourUp` later.
- `airboard_watcher.pyw` (launch on monitor plug-in): needs a monitor re-check after Yes and OSError handling.
