// ---------- Tuning panel ----------
// Press ` (the key under Esc) to open/close. Every slider changes TUNING live, so you can
// tune while you gesture. "Export" writes a complete tuning.js with your current values.

// [key, min, max, step, description, live reading to show under it]
// or [key, 'bool', description] for on/off settings
const SPEC = [
    ['Hub: open', [
        ['BUNCH_AT', 0.1, 0.6, 0.01, 'fingertips count as "together" below this. Higher = easier to arm', 'tips'],
        ['FULL_AT', 0.3, 1.2, 0.01, 'fingers count as fully spread at this. Lower = opens with a smaller spread', 'tips'],
        ['HOLD_MS', 200, 2000, 50, 'how long to hold the fingertips together to arm (ms)'],
        ['BUNCH_GRACE_MS', 0, 800, 25, 'while arming, fingertips can slip apart this long without starting over (ms)'],
        ['BUNCH_SMOOTH', 0, 0.9, 0.05, 'smooths the fingertip reading: 0 = off, 0.8 = heavy. Higher = steadier, slightly slower'],
        ['DISARM_MS', 500, 4000, 100, 'armed but not spreading for this long = give up (ms)'],
        ['STRAIGHT_RATIO', 1.2, 2.0, 0.02, 'a finger counts as straight past this tip/knuckle ratio. Lower = counts as straight more easily', 'bends'],
    ]],
    ['Hub: select', [
        ['FAN_CLOSE', 1, 30, 0.5, 'fingers squeezed together below this angle (degrees) = select', 'spread'],
        ['FAN_FRAMES', 1, 10, 1, 'the squeeze must last this many camera frames (stops misfires)'],
        ['DEAD_ZONE', 0.1, 1.0, 0.01, 'how far you slide your palm (palm widths) before a button highlights'],
    ]],
    ['Hub: page flick', [
        ['FLICK_SPEED', 50, 1200, 10, 'wrist twist faster than this (degrees/second) = next page. Higher = harder', 'twist'],
        ['FLICK_COOLDOWN', 100, 1500, 50, 'ignore twists for this long after a flick (ms)'],
    ]],
    ['Two-finger fold (minimize / restore)', [
        ['FOLD_UP', 0.4, 2.0, 0.02, 'index + middle count as "pointing up" above this (palm widths)', 'twoUp'],
        ['FOLD_DOWN', 0, 1.0, 0.02, '...and as "folded down" below this. Higher = a looser curl counts', 'twoUp'],
        ['FOLD_MS', 200, 1500, 50, 'the fold must happen within this long (ms). Higher = can fold slower'],
        ['FOLD_COOLDOWN', 0, 2500, 50, 'after a fold, ignore folds for this long (ms)'],
        ['FOLD_PAIR_DIFF', 0.05, 1.0, 0.01, 'peace sign = index + middle both up and within this much of each other (3D). It starts fold mode. Higher = easier', 'point'],
        ['FOLD_OPEN_GRACE_MS', 0, 3000, 50, 'no folds for this long after a page opens, so reaching for the cursor cannot minimize it (ms)'],
        ['FOLD_GRACE_MS', 0, 600, 25, 'ring + pinky can loosen this long without cancelling (shaky hands)', 'curledRP'],
    ]],
    ['Palm turn (next page)', [
        ['TURN_DROP', 0.05, 0.6, 0.01, 'the "turn" reading must fall by this much... Lower = a smaller turn counts', 'drop'],
        ['TURN_MS', 50, 800, 10, '...within this long (ms). Higher = can turn slower'],
        ['TURN_COOLDOWN', 200, 2000, 50, 'after a turn, ignore turns for this long (ms)'],
    ]],
    ['Walkie', [
        ['BEND_MAX', 1.1, 2.0, 0.01, 'a finger counts as curled below this. Higher = counts as curled more easily', 'bends'],
        ['WALKIE_ARM_MS', 100, 1500, 50, 'how long to hold the thumbs up before the walkie appears (ms)'],
        ['PRESS_AT', 0.1, 1.0, 0.01, 'thumb closer than this to your index finger = pressed', 'thumbGap'],
        ['RELEASE_AT', 0.15, 1.2, 0.01, 'thumb farther than this = released. Keep it above PRESS_AT', 'thumbGap'],
    ]],
    ['Hand lost', [
        ['HUB_LOST_MS', 100, 2000, 50, 'hand out of view this long = hub closes (ms)'],
        ['WALKIE_LOST_MS', 100, 1500, 50, 'grip lost this long = walkie goes away (ms)'],
    ]],
    ['Smoothing (One Euro filter): MIN_CUTOFF lower = steadier but laggier; BETA higher = catches fast moves', [
        ['HUB_MIN_CUTOFF', 0.1, 5, 0.1, 'hub + palm smoothing: steadiness'],
        ['HUB_BETA', 0, 0.2, 0.005, 'hub + palm smoothing: speed'],
        ['WALKIE_MIN_CUTOFF', 0.1, 5, 0.1, 'walkie smoothing: steadiness'],
        ['WALKIE_BETA', 0, 0.2, 0.005, 'walkie smoothing: speed'],
    ]],
    ['Hand cursor (widget pages)', [
        ['POINT_STRAIGHT', 1.2, 2.2, 0.01, 'index counts as pointing above this (3D). Lower = easier', 'point'],
        ['POINT_LEAD', 0.05, 0.8, 0.01, '...and must stick out this much farther than the middle finger. Lower = easier (too low and a peace sign counts)', 'point'],
        ['POINT_CURL', 1.0, 2.0, 0.01, 'ring + pinky (on average) count as curled below this. Higher = a looser curl counts', 'point'],
        ['CURSOR_SHOW_MS', 0, 800, 25, 'point this long before the cursor appears (ms)'],
        ['CURSOR_LOST_MS', 50, 1500, 25, 'stop pointing this long and the cursor goes away (ms)'],
        ['CURSOR_GAIN', 1, 5, 0.05, 'how far the cursor moves per hand move, left/right. Higher = less reach needed'],
        ['CURSOR_GAIN_Y', 1, 6, 0.05, '...and up/down (raising your arm tires you most, so this one is bigger)'],
        ['CURSOR_CENTER_Y', 0.3, 0.9, 0.01, 'hand height that puts the cursor in the middle (fraction down the screen). Higher = rest your hand lower', 'handY'],
        ['CURSOR_MIN_CUTOFF', 0.1, 5, 0.1, 'cursor steadiness: lower = steadier when still or shaking, more lag on slow moves'],
        ['CURSOR_BETA', 0, 0.1, 0.001, 'cursor speed: higher = catches up faster on real moves, lets more shake through'],
        ['CURSOR_SPEED_MS', 40, 400, 10, 'speed is judged over this long, so a shaky hand does not count as moving. Higher = ignores bigger shakes (ms)'],
        ['CURSOR_DEADBAND', 0, 20, 0.5, 'while your hand is still, shakes smaller than this (px) do not move the cursor. Higher = steadier'],
        ['CURSOR_STILL_SPEED', 10, 400, 5, '...the deadband fades out as your hand moves faster than this (px/s), so moves stay smooth'],
        ['PINCH_AT', 0.05, 0.8, 0.01, 'thumb tip to index tip closer than this (palm widths, 3D) = press', 'pinch'],
        ['PINCH_RELEASE', 0.1, 1.0, 0.01, '...release at most this far apart. It adapts lower if your open hand keeps thumb and index closer', 'pinch'],
        ['PINCH_GAP_MIN', 0.02, 0.3, 0.01, 'the release point never gets closer than this above PINCH_AT (stops flicker)'],
        ['PINCH_SMOOTH', 0, 0.9, 0.05, 'smooths the pinch reading: 0 = off, 0.8 = heavy. Higher = steadier, slightly slower'],
        ['PINCH_DEBOUNCE_MS', 0, 200, 10, 'the pinch must stay closed (or open) this long to count (ms). Stops flicker'],
        ['PINCH_STEADY', 0, 1, 0.05, 'slows the cursor as your fingers close, so it stays on the button. 0 = off, 1 = freeze'],
        ['CLICK_SLOP', 5, 120, 1, 'moved less than this (px) between press and release = click, more = drag'],
        ['CURSOR_SNAP', 0, 200, 5, 'the cursor grabs the nearest button within this many px'],
    ]],
    ['Hub look', [
        ['HUD_LINE', 0.5, 5, 0.1, 'line thickness. Higher = bolder'],
        ['HUD_BACKING', 0, 1, 0.05, 'dark outline under lines and text, for daylight. 0 = off'],
        ['HUD_PANEL', 0, 1, 0.05, 'how dark the button and panel boxes are. 0 = see-through'],
        ['HUD_GLOW', 0, 0.5, 0.01, 'soft glow around lines (shows most at night)'],
    ]],
    ['Distance frame', [
        ['RANGE_FAR', 0.02, 0.5, 0.005, 'hand smaller than this = too far (red). Raise it so a hand resting on your face reads red', 'size'],
        ['RANGE_CLOSE', 0.1, 0.9, 0.005, 'hand bigger than this = too close (yellow)', 'size'],
    ]],
    ['Debug', [
        ['SHOW_HAND', 'bool', 'dots on your hand joints, to check things line up'],
        ['SHOW_STATE', 'bool', 'hub state + live gesture numbers in the top-left corner'],
    ]],
];

const CSS = `
#tuner { position: fixed; top: 0; right: 0; bottom: 0; width: 380px; overflow-y: auto; z-index: 10;
         background: rgba(4,14,16,0.88); border-left: 1px solid #14b8a6; color: #c8fff0;
         font: 13px system-ui, sans-serif; padding: 12px 14px 40px; box-sizing: border-box; }
#tuner[hidden] { display: none; }
#tuner h2 { font-size: 15px; margin: 0 0 8px; color: #3fe0b8; }
#tuner h3 { font-size: 12px; margin: 16px 0 6px; color: #3fe0b8; text-transform: uppercase; letter-spacing: 1px; }
#tuner .row { margin: 8px 0 12px; }
#tuner .head { display: flex; justify-content: space-between; font-weight: 600; }
#tuner .row.changed .head { color: #ffd479; }
#tuner .desc { font-size: 11px; opacity: 0.65; margin-top: 2px; }
#tuner .track { position: relative; height: 0; }
#tuner .dot { position: absolute; top: -13px; width: 4px; height: 10px; margin-left: -2px;
              background: #ff7a5a; border-radius: 2px; pointer-events: none; }
#tuner .now { font-size: 11px; color: #ff9d85; margin-top: 2px; font-variant-numeric: tabular-nums; }
#tuner input[type=range] { width: 100%; accent-color: #3fe0b8; }
#tuner .buttons { display: flex; gap: 8px; margin: 10px 0; }
#tuner button { flex: 1; font: inherit; padding: 6px; border-radius: 6px; cursor: pointer;
                border: 1px solid #3fe0b8; background: rgba(63,224,184,0.12); color: #c8fff0; }
#tuner textarea { width: 100%; height: 220px; font: 11px Consolas, monospace; background: #020809;
                  color: #c8fff0; border: 1px solid #14b8a6; box-sizing: border-box; }
`;

const decimals = step => (String(step).split('.')[1] || '').length;
const fmt = (v, step) => typeof v === 'number' ? v.toFixed(decimals(step)) : String(v);

export function initTuner(TUNING, getLive) {
    const start = { ...TUNING };          // the values tuning.js loaded with (for Reset and "changed" marks)

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);

    const panel = document.createElement('div');
    panel.id = 'tuner';
    panel.hidden = true;
    panel.innerHTML = `<h2>Tuning (press \` to close)</h2>
        <div class="buttons"><button data-act="export">Export tuning.js</button><button data-act="reset">Reset to file</button></div>`;
    document.body.append(panel);

    const rows = [];
    for (const [section, items] of SPEC) {
        const h = document.createElement('h3');
        h.textContent = section.split(':')[0];          // short heading (the long smoothing note goes in the export)
        panel.append(h);
        for (const item of items) {
            const [key, min] = item;
            const row = document.createElement('div');
            row.className = 'row';
            const head = document.createElement('div');
            head.className = 'head';
            const name = document.createElement('span');
            name.textContent = key;
            const val = document.createElement('span');
            head.append(name, val);
            const input = document.createElement('input');
            const desc = document.createElement('div');
            desc.className = 'desc';

            if (min === 'bool') {
                input.type = 'checkbox';
                input.checked = !!TUNING[key];
                input.addEventListener('change', () => { TUNING[key] = input.checked; refresh(); });
                desc.textContent = item[2];
                row.append(head, input, desc);
                rows.push({ key, input, val, row, bool: true });
            } else {
                const [, lo, hi, step, text, live] = item;
                input.type = 'range';
                // if tuning.js holds a value outside the usual range, widen the slider to fit it
                input.min = Math.min(lo, TUNING[key]);
                input.max = Math.max(hi, TUNING[key]);
                input.step = step;
                input.value = TUNING[key];
                input.addEventListener('input', () => { TUNING[key] = +input.value; refresh(); });
                desc.textContent = text;
                const track = document.createElement('div');
                track.className = 'track';
                const dot = document.createElement('div');
                dot.className = 'dot';
                dot.hidden = true;
                track.append(dot);
                const now = document.createElement('div');
                now.className = 'now';
                row.append(head, input, track, desc, now);
                rows.push({ key, input, val, row, step, live, dot, now });
            }
            panel.append(row);
        }
    }

    const out = document.createElement('textarea');
    out.hidden = true;
    out.spellcheck = false;
    panel.append(out);

    // show each slider's value, and mark the ones that differ from tuning.js
    function refresh() {
        for (const r of rows) {
            r.val.textContent = r.bool ? (TUNING[r.key] ? 'on' : 'off') : fmt(TUNING[r.key], r.step);
            r.row.classList.toggle('changed', TUNING[r.key] !== start[r.key]);
        }
    }
    refresh();

    panel.addEventListener('click', e => {
        const act = e.target.dataset?.act;
        if (act === 'reset') {
            for (const r of rows) {
                TUNING[r.key] = start[r.key];
                if (r.bool) r.input.checked = !!start[r.key];
                else r.input.value = start[r.key];
            }
            refresh();
        }
        if (act === 'export') {
            out.value = exportText(TUNING);
            out.hidden = false;
            out.focus();
            out.select();                                    // ready for Ctrl+C if copying is blocked
            navigator.clipboard?.writeText(out.value).then(
                () => { e.target.textContent = 'Copied! Paste over tuning.js'; },
                () => { e.target.textContent = 'Selected: press Ctrl+C'; });
        }
    });

    // ` opens/closes the panel (not Esc: Esc quits Airboard)
    addEventListener('keydown', e => {
        if (e.target.matches?.('input, textarea')) return;   // typing (the Browser's address bar): leave ` alone
        if (e.key === '`') { panel.hidden = !panel.hidden; e.preventDefault(); }
    });

    // live readings under the sliders, only while the panel is open
    function tick() {
        requestAnimationFrame(tick);
        if (panel.hidden) return;
        const live = getLive();
        for (const r of rows) {
            if (!r.live) continue;
            const v = live[r.live];
            if (typeof v === 'number') {
                r.now.textContent = `you now: ${v.toFixed(Math.max(2, decimals(r.step)))}`;
                const lo = +r.input.min, hi = +r.input.max;
                r.dot.style.left = `${Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100))}%`;
                r.dot.hidden = false;
            } else {
                r.now.textContent = v ? `you now: ${v}` : 'you now: (no hand)';
                r.dot.hidden = true;
            }
        }
    }
    tick();
}

// a complete tuning.js, comments included, with whatever the sliders are set to now
function exportText(TUNING) {
    let s = `// Every gesture number in one place. Change a value, save, and the mirror reloads.
// Measurements are in "palm widths" (distance from the index knuckle to the pinky
// knuckle), so they work at any distance from the camera.
// (Exported from the tuning panel, ${new Date().toLocaleString()}.)

export const TUNING = {
`;
    for (const [section, items] of SPEC) {
        s += `\n    // ---------- ${section} ----------\n`;
        for (const item of items) {
            const key = item[0], bool = item[1] === 'bool';
            const value = bool ? String(!!TUNING[key]) : fmt(TUNING[key], item[3]);
            const desc = bool ? item[2] : item[4];
            s += `    ${(key + ': ' + value + ',').padEnd(24)} // ${desc}\n`;
        }
    }
    return s + '};\n';
}