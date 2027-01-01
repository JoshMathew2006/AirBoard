// ---------- Hand cursor (widget pages only) ----------
// Point with one finger (index out, middle/ring/pinky curled) and the cursor appears.
// It's steered by the middle of your palm, not a fingertip: the palm doesn't move when you
// pinch, so pressing can't knock the cursor off a button. Stretched out from the screen
// center by CURSOR_GAIN so you don't have to reach as far.
// Pinch thumb tip to index tip = press: a button fires right away. Open up = release.
// Things marked data-drag wait for the release instead: barely moved = click, else drag.
// It snaps to the nearest [data-hit] element within CURSOR_SNAP px, which gets a .hot class
// (.pressed while you hold the pinch), and sends real pointer events like a mouse.
import { TUNING } from "./tuning.js";

// ---------- tremor-proof smoothing ----------
// Like the One Euro filter (heavy smoothing when slow, light when fast), with two changes so a
// shaky hand still gets a smooth cursor:
//  1. Speed = how far the AVERAGE position moved between the last CURSOR_SPEED_MS and the one
//     before. A shake goes back and forth and averages out; a real move doesn't. (Frame to frame,
//     a shaky hand looks "fast", which would open the filter and let the shake through.)
//  2. It smooths twice in a row, which cuts shaking far more than once, while a real move still
//     opens both up and stays quick.
// In a test with a 40 px, 5-8 Hz shake: the old filter wobbled 23-40 px, this one under 1 px.
const steady = {
    hist: [], s: null, t: 0, speed: 0,
    reset() { this.hist.length = 0; this.s = null; this.speed = 0; },
    filter(x, y, t) {
        const W = TUNING.CURSOR_SPEED_MS;
        this.hist.push({ x, y, t });
        while (this.hist.length && t - this.hist[0].t > 2 * W) this.hist.shift();
        if (!this.s) { this.s = [{ x, y }, { x, y }]; this.t = t; return { x, y }; }
        // average spot in the newer half of the history vs. the older half
        let nx = 0, ny = 0, nn = 0, ox = 0, oy = 0, on = 0;
        for (const h of this.hist) {
            if (t - h.t < W) { nx += h.x; ny += h.y; nn++; } else { ox += h.x; oy += h.y; on++; }
        }
        const speed = on ? Math.hypot(nx / nn - ox / on, ny / nn - oy / on) / (W / 1000) : 0;   // px/s
        this.speed = speed;
        const cutoff = TUNING.CURSOR_MIN_CUTOFF + TUNING.CURSOR_BETA * speed;
        const dt = Math.max(1e-3, (t - this.t) / 1000);
        this.t = t;
        const a = 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));           // how far to move toward the new reading
        let vx = x, vy = y;
        for (const st of this.s) { st.x += a * (vx - st.x); st.y += a * (vy - st.y); vx = st.x; vy = st.y; }
        return { x: vx, y: vy };
    },
};

const SNAP_SEL = '[data-hit]:not([disabled])';
// widget pages are a dim white, so the cursor is dark teal with a white halo and a bright glow
const SEA = "12,150,128", HOT = "4,84,72", AMBER = "214,120,0";
// ...except on dark pages (class "w-dark", like Spotify): bright green with a dark halo
const DARK_SEA = "30,215,96", DARK_HOT = "150,255,185";
let darkPage = false;
const SWITCH_PX = 8;         // another button must be this much closer before the snap moves to it
const PALM = [0, 5, 9, 13, 17];   // wrist + knuckles: the cursor follows their average
let drawPos = null;          // what's on screen, updated every screen frame (60/s; the camera is 30/s)
let posVel = { x: 0, y: 0 }, posT = 0;   // how fast pos is moving, and when it was last updated

let shown = false, shownAt = 0, poseSince = 0, lostSince = 0;
let pos = null;              // where the cursor is drawn, screen px
let pinchSm = null;          // smoothed thumb-to-index gap, palm widths
let closedSince = 0, openSince = 0;   // debounce: how long the pinch has been closed / open
let armed = false;           // fingers seen open since the cursor appeared (no press carried in)
let openRef = 0;             // how far apart YOUR thumb and index usually are when open (recent max, fades)
let release = 0;             // where the pinch lets go right now (adapts to openRef, see stepCursor)
let rangeOk = true;          // distance frame green? (the cursor turns amber when it isn't)
let tiltRoot = null, tiltX = 0, tiltY = 0;   // widgets can tilt toward the cursor (CSS --cx / --cy)
let pinchVar = -1;           // last --pinch written to the hovered button
let pressed = false, dragging = false, pressAt = null, pressRaw = null, moved = 0;
let target = null;           // element under the cursor / the one being pressed
let releasedAt = -Infinity;
let clickedOnPress = false;   // this press already clicked its button
let burst = null;            // the flash when a press lands

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// how far a point is from a box (0 = inside it)
function rectDist(r, x, y) {
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    return Math.hypot(dx, dy);
}

// the closest clickable thing within CURSOR_SNAP px. Sticks with the current one unless
// another is clearly closer, so it can't flick back and forth between two buttons
function findTarget(root, x, y) {
    let best = null, bestD = Infinity, curD = Infinity;
    for (const el of root.querySelectorAll(SNAP_SEL)) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;            // hidden
        const d = rectDist(r, x, y);
        if (el === target) curD = d;
        if (d < bestD) { best = el; bestD = d; }
    }
    if (curD <= TUNING.CURSOR_SNAP && curD - bestD < SWITCH_PX) return target;
    return bestD <= TUNING.CURSOR_SNAP ? best : null;
}

function setTarget(el) {
    if (el === target) return;
    target?.classList.remove('hot', 'pressed');
    target?.style.removeProperty('--pinch');
    pinchVar = -1;
    target = el;
    target?.classList.add('hot');
}

// replay the tap animation (removing and re-adding the class restarts it)
function tap(el) {
    el.classList.remove('tapped');
    void el.offsetWidth;                       // makes the browser notice the class was removed
    el.classList.add('tapped');
    clearTimeout(el._tapTimer);
    el._tapTimer = setTimeout(() => el.classList.remove('tapped'), 220);
}

function fire(type, el, x, y) {
    if (!el) return;
    const down = type === 'pointerdown' || type === 'pointermove';
    el.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true,
        clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        button: type === 'pointermove' ? -1 : 0, buttons: down ? 1 : 0,
    }));
}

// turn the cursor off (stopped pointing, left the widget page, hub or walkie came up, hand lost)
export function cancelCursor() {
    if (pressed) fire('pointercancel', target, pos.x, pos.y);
    pressed = false; dragging = false; armed = false; clickedOnPress = false; burst = null;
    shown = false; poseSince = 0; lostSince = 0;
    setTarget(null);
    pos = null; drawPos = null; posVel = { x: 0, y: 0 }; posT = 0; pinchSm = null; closedSince = 0; openSince = 0;
    steady.reset();
    openRef = 0;
    setTilt(null, 0, 0);
}

// tell the page where the cursor is (-1..1 from center). Written at camera rate and only when it
// changes enough to see, on the widget page alone: restyling the whole document 60 times a second
// was a big part of the low frame rate
function setTilt(root, x, y) {
    if (root !== tiltRoot) { tiltRoot?.style.removeProperty('--cx'); tiltRoot?.style.removeProperty('--cy'); tiltRoot = root; tiltX = tiltY = 0; }
    if (!root || (Math.abs(x - tiltX) < 0.02 && Math.abs(y - tiltY) < 0.02)) return;
    tiltX = x; tiltY = y;
    root.style.setProperty('--cx', x.toFixed(2));
    root.style.setProperty('--cy', y.toFixed(2));
}

// once per camera frame. root = the widget page on screen (or null)
export function stepCursor(m, now, { enabled, inRange, root, blockShow }) {
    if (!enabled || !root) { if (shown || poseSince || pinchSm !== null) cancelCursor(); return; }
    // a peace sign just put you in fold mode (mirror.js): the cursor gets out of the way,
    // unless you're in the middle of a press
    if (blockShow && !pressed) { if (shown || poseSince || pinchSm !== null) cancelCursor(); return; }

    pinchSm = pinchSm === null ? m.pinch : pinchSm * TUNING.PINCH_SMOOTH + m.pinch * (1 - TUNING.PINCH_SMOOTH);
    rangeOk = inRange;
    darkPage = !!root.firstElementChild?.classList.contains('w-dark');

    // ---- show / hide: only a one-finger point brings it up ----
    if (!shown) {
        if (!(m.pointing && inRange)) { poseSince = 0; return; }   // appearing counts as starting a gesture: green only
        if (!poseSince) poseSince = now;
        if (now - poseSince < TUNING.CURSOR_SHOW_MS) return;
        shown = true; shownAt = now; lostSince = 0; armed = false; openRef = pinchSm; release = TUNING.PINCH_RELEASE;
    } else {
        // once it's up it's forgiving: a pinch bends the index, so it stays while pressed or
        // pinching; otherwise the (relaxed) point has to hold, with a CURSOR_LOST_MS grace
        const keep = pressed || pinchSm < release || m.pointing;
        if (!keep) {
            if (!lostSince) lostSince = now;
            if (now - lostSince > TUNING.CURSOR_LOST_MS) { cancelCursor(); return; }
        } else {
            lostSince = 0;
        }
    }

    // ---- where it points: the middle of your palm (wrist + 4 knuckles), stretched from the
    // screen center, kept on screen. Averaging 5 points cancels most of the camera's shake,
    // and none of them move when you pinch ----
    // Smoothing runs on your HAND's movement first, then the gain stretches it. (Smoothing after
    // the gain meant every gain increase also magnified the shake.) Up/down gets its own, bigger
    // gain, and your hand's "home" height is CURSOR_CENTER_Y down the screen, not the middle, so
    // a relaxed, lower hand puts the cursor in the center and high buttons need less reach
    const W = innerWidth, H = innerHeight;
    const ax = PALM.reduce((s, i) => s + m.p[i].x, 0) / PALM.length;
    const ay = PALM.reduce((s, i) => s + m.p[i].y, 0) / PALM.length;
    const hs = steady.filter(ax, ay, now);
    const raw = {
        x: clamp(W / 2 + (hs.x - W / 2) * TUNING.CURSOR_GAIN, 0, W),
        y: clamp(H / 2 + (hs.y - H * TUNING.CURSOR_CENTER_Y) * TUNING.CURSOR_GAIN_Y, 0, H),
    };
    setTilt(root, (raw.x / W) * 2 - 1, (raw.y / H) * 2 - 1);

    // ---- where the pinch lets go: adapts to your hand ----
    // A relaxed point often keeps the thumb fairly close to the index. If the release point were
    // fixed at PINCH_RELEASE and your open hand never got that far, a press could never let go
    // (and the next pinch would be ignored). So it releases halfway between PINCH_AT and how far
    // your fingers have recently been open, never closer than PINCH_GAP_MIN above PINCH_AT, never
    // farther than PINCH_RELEASE. openRef remembers your open distance and slowly forgets it (~3 s).
    if (!pressed) openRef = Math.max(openRef * Math.exp(-33 / 3000), pinchSm);
    release = Math.min(TUNING.PINCH_RELEASE,
                       TUNING.PINCH_AT + Math.max(TUNING.PINCH_GAP_MIN, (openRef - TUNING.PINCH_AT) / 2));
    // 0 = fingers open, 1 = at the press point
    const close = clamp((release - pinchSm) / Math.max(0.01, release - TUNING.PINCH_AT), 0, 1);

    if (!pos) pos = { ...raw };
    const prevPos = { ...pos };
    if (pressed) {
        // held still at the press spot until you've clearly moved (then it's a drag and follows you)
        moved = Math.max(moved, Math.hypot(raw.x - pressRaw.x, raw.y - pressRaw.y));
        if (moved >= TUNING.CLICK_SLOP) dragging = true;
        pos = dragging ? raw : pressAt;
    } else {
        // deadband: only the part of a move bigger than CURSOR_DEADBAND counts, so tiny shakes do nothing.
        // It also slows down as your fingers close, so the press lands where you aimed
        // The deadband only holds a still hand still: it fades out once you're really moving
        // (past CURSOR_STILL_SPEED), so slow glides don't come out start-stop
        const db = TUNING.CURSOR_DEADBAND * clamp(1 - steady.speed / Math.max(1, TUNING.CURSOR_STILL_SPEED), 0, 1);
        const dx = raw.x - pos.x, dy = raw.y - pos.y, d = Math.hypot(dx, dy);
        const k = (d > db ? (d - db) / Math.max(d, 1e-6) : 0) * (1 - TUNING.PINCH_STEADY * close);
        pos = { x: pos.x + dx * k, y: pos.y + dy * k };
    }

    // how fast the cursor is moving (for the in-between screen frames, see drawCursor)
    if (posT && prevPos) {
        const dt = Math.max(1, now - posT) / 1000;
        posVel = { x: (pos.x - prevPos.x) / dt * 0.7 + posVel.x * 0.3, y: (pos.y - prevPos.y) / dt * 0.7 + posVel.y * 0.3 };
    }
    posT = now;

    // ---- press / release, each held PINCH_DEBOUNCE_MS so one shaky frame can't flip it ----
    // both use whichever reading (raw or smoothed) gets there first, so smoothing never holds
    // anything back. The gap between PINCH_AT and the release point plus the debounce stop flicker
    closedSince = Math.min(m.pinch, pinchSm) < TUNING.PINCH_AT ? (closedSince || now) : 0;
    openSince = Math.max(m.pinch, pinchSm) > release ? (openSince || now) : 0;

    if (!pressed) {
        if (openSince) armed = true;
        // pick the button from where your hand already is (raw), a step ahead of the drawn cursor,
        // so it lights up the moment you reach it. Once you start closing a pinch, use the steadied
        // cursor instead, so the target can't slide away while you press
        const aim = close < 0.15 ? raw : pos;
        setTarget(findTarget(root, aim.x, aim.y));
        // lets the button fill as you close (only rewritten when it changes enough to see)
        const pv = Math.round(close * 20) / 20;
        if (target && pv !== pinchVar) { target.style.setProperty('--pinch', String(pv)); pinchVar = pv; }
        if (armed && inRange && closedSince && now - closedSince >= TUNING.PINCH_DEBOUNCE_MS) {
            pressed = true; dragging = false; moved = 0;
            pressAt = { ...pos }; pressRaw = { ...raw };
            if (!target) {                                     // nothing to snap to: whatever is right under it
                const under = document.elementFromPoint(pos.x, pos.y);
                setTarget(under && root.contains(under) && under.tagName !== 'WEBVIEW' ? under : null);   // never into a website
            }
            fire('pointerdown', target, pos.x, pos.y);
            burst = { x: pos.x, y: pos.y, t: now };
            // buttons fire the moment you pinch (no waiting for the release), with a quick tap
            // flash, then look normal again even if you keep pinching.
            // Things you drag (marked data-drag) still wait, and look held down while you hold
            clickedOnPress = !!target && !target.closest('[data-drag]');
            if (clickedOnPress) {
                target.style.setProperty('--pinch', '0'); pinchVar = 0;
                tap(target);
                target.click();
            } else {
                target?.classList.add('pressed');
            }
        }
        return;
    }

    if (dragging) fire('pointermove', target, pos.x, pos.y);
    if (openSince && now - openSince >= TUNING.PINCH_DEBOUNCE_MS) {
        pressed = false; releasedAt = now;
        const el = target;
        el?.classList.remove('pressed');
        fire('pointerup', el, pos.x, pos.y);
        if (el && !dragging && !clickedOnPress) el.click();
        dragging = false; clickedOnPress = false;
    }
}

// the two-finger fold ignores you while you're pointing (cursor up or about to appear) or
// just let go of a pinch: lowering a pointing finger looks just like the fold
export function cursorBlocksFolds(now) {
    return shown || poseSince > 0 || now - releasedAt < TUNING.FOLD_MS;
}

// for the corner readout
export function cursorSummary() {
    if (!shown) return poseSince ? 'pointing…' : 'off (point one finger)';
    const name = target ? (target.dataset.hit || target.textContent.trim().slice(0, 12)) : '-';
    return `${pressed ? (dragging ? `DRAGGING (${Math.round(moved)}px)` : 'PRESSED') : !rangeOk ? 'OUT OF RANGE (no clicks)' : armed ? 'ready' : 'open thumb to arm'}` +
           `   pinch ${pinchSm.toFixed(2)} (press <${TUNING.PINCH_AT}, release >${release.toFixed(2)}, your open ${openRef.toFixed(2)})   on: ${name}`;
}

// the cursor: a ring with an arc that fills as your fingers close, four ticks that close in
// like a camera aperture, and a flash when the press lands
export function drawCursor(ctx, now) {
    if (!shown || !pos) return;
    // glide toward the latest spot each screen frame, so it doesn't step at the camera's 30 fps
    // Between camera frames, keep moving at the current speed (for up to one frame), so the
    // cursor glides at the screen's 60 fps instead of stepping at the camera's 30. Then ease
    // toward that spot to round off the corners. Held presses don't drift
    const lead = pressed ? 0 : clamp(now - posT, 0, 40) / 1000;
    const tx = pos.x + posVel.x * lead, ty = pos.y + posVel.y * lead;
    drawPos = drawPos ? { x: drawPos.x + (tx - drawPos.x) * 0.55, y: drawPos.y + (ty - drawPos.y) * 0.55 } : { x: tx, y: ty };
    const { x, y } = drawPos;
    const holding = pressed && !clickedOnPress;          // a drag in progress (taps don't look held)
    const close = holding ? 1 : clamp((release - pinchSm) / Math.max(0.01, release - TUNING.PINCH_AT), 0, 1);
    // out of range: amber, and no pinch arc (a pinch won't click until the frame is green)
    const sea = darkPage ? DARK_SEA : SEA, press = darkPage ? DARK_HOT : HOT;
    const col = rangeOk ? sea : AMBER, hot = rangeOk ? press : AMBER;
    const r = 18 - 4 * close;
    const lit = holding || target;
    ctx.save();
    ctx.globalAlpha = clamp((now - shownAt) / 150, 0, 1);
    ctx.lineCap = 'round';

    // white halo so it stands out on the white widget pages
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.lineWidth = 8; ctx.strokeStyle = darkPage ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.75)'; ctx.stroke();
    // base ring
    ctx.lineWidth = 1.5; ctx.strokeStyle = `rgba(${col},${lit ? 0.9 : 0.6})`; ctx.stroke();
    // pinch arc: fills clockwise from the top as your fingers close. The glow is a wide faint
    // stroke underneath (canvas shadowBlur is slow)
    if (close > 0.02 && rangeOk) {
        ctx.beginPath(); ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * close);
        ctx.lineWidth = 11; ctx.strokeStyle = 'rgba(40,226,190,0.3)'; ctx.stroke();
        ctx.lineWidth = 3.5; ctx.strokeStyle = `rgba(${press},1)`; ctx.stroke();
    }
    // aperture ticks: sit outside the ring, slide in as you close
    const spin = now / 2400, out = r + 11 - 6 * close;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
        const a = spin + i * Math.PI / 2;
        ctx.moveTo(x + Math.cos(a) * (out - 5), y + Math.sin(a) * (out - 5));
        ctx.lineTo(x + Math.cos(a) * out, y + Math.sin(a) * out);
    }
    ctx.lineWidth = 2; ctx.strokeStyle = `rgba(${lit ? hot : col},0.85)`; ctx.stroke();
    // center dot
    ctx.beginPath(); ctx.arc(x, y, holding ? 6 : 2.5 + 2 * close, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${hot},${holding ? 1 : 0.7})`; ctx.fill();

    // press flash: a ring bursting outward
    if (burst) {
        const p = (now - burst.t) / 380;
        if (p >= 1) burst = null;
        else {
            ctx.beginPath(); ctx.arc(burst.x, burst.y, 14 + 34 * (1 - Math.pow(1 - p, 3)), 0, Math.PI * 2);
            ctx.lineWidth = 3 * (1 - p); ctx.strokeStyle = `rgba(${press},${1 - p})`; ctx.stroke();
        }
    }
    ctx.restore();
}
