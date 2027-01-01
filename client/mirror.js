import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
import { TUNING } from "./tuning.js";
import { launchApp, pagesSummary, minimize, restore, switchPage, isPageOpen, currentWidgetPanel, pageShownAt } from "./pages.js";
import { buildWalkie3D } from "./walkie3d.js";
import { initTuner } from "./tuner.js";
import { OneEuro } from "./oneeuro.js";
import { stepCursor, drawCursor, cancelCursor, cursorBlocksFolds, cursorSummary } from "./cursor.js";
window.TUNING = TUNING;   // so you can change values live from the DevTools console

const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const statusEl = document.getElementById("status");
const ctx = overlay.getContext("2d");
const debugEl = document.getElementById("debug");


// ---------- canvas size: only change it when the window actually changes ----------
function fitCanvas() {
    if (overlay.width !== innerWidth || overlay.height !== innerHeight) {
        overlay.width = innerWidth;
        overlay.height = innerHeight;
    }
}
addEventListener("resize", fitCanvas);
fitCanvas();

// ---------- camera ----------
async function startCamera() {
    try {
        // 640x480 is plenty for MediaPipe and easy on integrated graphics
        video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
        await video.play();
        statusEl.textContent = "";
    } catch (e) {
        statusEl.textContent = "Camera error: " + e.name;
        console.error(e);
    }
}
startCamera();

// hand the webcam back right away when the page closes or reloads
addEventListener("beforeunload", () => video.srcObject?.getTracks().forEach(t => t.stop()));

// ---------- hand tracking ----------
let landmarker = null;
async function loadHandTracking() {
    const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm");
    landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
            delegate: "GPU",
        },
        runningMode: "VIDEO",
        numHands: 1,
    });
}
loadHandTracking().catch(e => {
    statusEl.textContent = "Hand tracking failed to load";
    console.error(e);
});

// ---------- camera point -> screen pixel ----------
// The camera is 4:3 but the screen is wider. object-fit: cover zooms the video until it
// fills the screen and crops the top and bottom. This does the same math, so a point
// MediaPipe gives us (0 to 1 across the camera image) lands on the right screen pixel.
function toScreen(q) {
    const W = overlay.width, H = overlay.height;
    const vw = video.videoWidth, vh = video.videoHeight;
    const scale = Math.max(W / vw, H / vh);     // same zoom as object-fit: cover
    const offX = (W - vw * scale) / 2;          // negative = that much got cropped off
    const offY = (H - vh * scale) / 2;
    return {
        x: (1 - q.x) * vw * scale + offX,       // 1 - x: flipped like a mirror
        y: q.y * vh * scale + offY,
        z: q.z,
    };
}

// One Euro smoothing lives in oneeuro.js (shared with the cursor)
const palmFX = new OneEuro('HUB');
const palmFY = new OneEuro('HUB');

// ---------- drawing ----------
const SEA = "63,224,184", HOT = "200,255,240";
const HAND_LINES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
                    [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

function drawHand(p) {
    ctx.beginPath();
    for (const [a, b] of HAND_LINES) { ctx.moveTo(p[a].x, p[a].y); ctx.lineTo(p[b].x, p[b].y); }
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = `rgba(${SEA},0.6)`;
    ctx.stroke();
    ctx.fillStyle = `rgba(${HOT},0.9)`;
    for (const q of p) { ctx.beginPath(); ctx.arc(q.x, q.y, 3, 0, Math.PI * 2); ctx.fill(); }
}

function drawPalmRing(pt) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 12, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#3fe0b8";
    ctx.stroke();
}

// =====================================================================
// ---------- palm hub ----------
// =====================================================================

// ---------- buttons: 8 per page, each with a Tabler icon (https://tabler.io/icons) ----------
const PAGES = [
    [['Claude', 0xf6d7], ['Browser', 0xf38f], ['Weather', 0xea76], ['Buses', 0xebe4],
     ['Spotify', 0xed03], ['Lights', 0xea51], ['Notes', 0xeb6e], ['Timer', 0xef93]],
    [['Flights', 0xeb6f], ['Calendar', 0xea53], ['Milo', 0xeaf0], ['Camera', 0xea54],
     ['Study', 0xea39], ['Focus', 0xeb35], ['News', 0xeafd], ['Clock', 0xea70]],
    [['Robot arm', 0xf00b], ['Car sim', 0xec7b], ['LED screen', 0xeaba], ['Phone', 0xea8a],
     ['Stocks', 0xea5c], ['Music', 0xeabd], ['Todo', 0xf074], ['Settings', 0xeb20]],
].map(p => p.map(([name, icon]) => ({ name, icon: String.fromCodePoint(icon) })));

// ---------- hand measurements ----------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const clamp01 = v => Math.max(0, Math.min(1, v));
const FINGERS = [[5, 8], [9, 12], [13, 16], [17, 20]];   // [knuckle, tip] for index..pinky
const TIPS = [4, 8, 12, 16, 20];

// everything the gestures need, measured from one hand
// p = its 21 screen points, w = the same 21 points in real 3D (meters, from MediaPipe), if we have them
function measure(p, w) {
    const palmWidth = dist(p[5], p[17]);
    // a finger is straight if its tip is well beyond its knuckle, measured from the wrist
    const out = FINGERS.map(([k, t]) => dist(p[0], p[t]) > TUNING.STRAIGHT_RATIO * dist(p[0], p[k]));
    const straight = out.filter(Boolean).length;
    // hand shape for swipes: all four fingers out, or just index + middle (a peace sign)
    const shape = straight === 4 ? 'four' : (out[0] && out[1] && !out[2] && !out[3]) ? 'two' : null;
    // two-finger fold: how far index + middle tips sit ABOVE their knuckles, in palm widths
    // (about +1.5 pointing straight up, near 0 or below when folded toward the screen)
    const twoUp = ((p[5].y - p[8].y) + (p[9].y - p[12].y)) / 2 / palmWidth;
    const ringPinkyCurled = !out[2] && !out[3];
    // palm turn: knuckle row width vs. hand length. About 0.8 facing the screen, 0.2-0.3 turned edge-on
    const facing = palmWidth / dist(p[0], p[9]);
    // four-finger fold: how far all four tips sit above their knuckles (like twoUp, for the whole hand)
    const fourUp = FINGERS.reduce((s, [k, t]) => s + (p[k].y - p[t].y), 0) / 4 / palmWidth;
    // spread: average angle between neighboring fingers, in degrees (0 = squeezed together)
    const dirs = FINGERS.map(([k, t]) => Math.atan2(p[t].y - p[k].y, p[t].x - p[k].x));
    const gap = (a, b) => { let d = Math.abs(a - b) * 180 / Math.PI; return d > 180 ? 360 - d : d; };
    const spread = (gap(dirs[0], dirs[1]) + gap(dirs[1], dirs[2]) + gap(dirs[2], dirs[3])) / 3;
    // wrist angle (wrist to middle knuckle), for flicks
    const angle = Math.atan2(p[9].y - p[0].y, p[9].x - p[0].x) * 180 / Math.PI;
    // fingertip bunch: how far the five tips sit from their average spot, in palm widths
    const tipCenter = TIPS.reduce((s, i) => ({ x: s.x + p[i].x / 5, y: s.y + p[i].y / 5 }), { x: 0, y: 0 });
    const tipSpread = TIPS.reduce((s, i) => s + dist(p[i], tipCenter), 0) / 5 / palmWidth;
    // in a bunch the tips reach out past the knuckles; in a fist they curl back in
    const tipsReachOut = dist(tipCenter, p[0]) > 1.15 * dist(p[9], p[0]);
    // ---- walkie ----
    // upright grip: knuckle row running up and down, index finger on top
    const kx = p[5].x - p[17].x, ky = p[5].y - p[17].y;
    const upright = Math.abs(ky) > Math.abs(kx) * 1.1 && ky < 0;
    // how bent each finger is (about 1.9 = straight, 1.0 = fully curled)
    const bends = FINGERS.map(([k, t]) => dist(p[0], p[t]) / dist(p[0], p[k]));
    const curledN = bends.filter(b => b <= TUNING.BEND_MAX).length;
    const gripping = curledN >= 3;
    // thumbs up: thumb nearly straight, pointing up, tip well above the index knuckle
    const thumbLen = dist(p[2], p[3]) + dist(p[3], p[4]);
    const thumbUp = dist(p[2], p[4]) > 0.85 * thumbLen
        && p[4].y < p[3].y && p[3].y < p[2].y
        && p[4].y < p[5].y - 0.3 * palmWidth;
    // push-to-talk: thumb tip to the side of the index finger, in palm widths
    const thumbGap = Math.min(dist(p[4], p[6]), dist(p[4], p[7])) / palmWidth;
    // where the radio sits: between the top of your grip and the bottom
    const gripTop = mid(p[5], p[6]), gripBottom = mid(p[17], p[18]);
    const turnZ = p[5].z - p[17].z;   // rough hand turn, from MediaPipe's depth guess
    // ---- cursor ----
    // Measured in 3D, so it doesn't matter which way your hand faces: pointing at the camera
    // makes the finger look short on screen, and the thumb can look like it touches the
    // fingertip when it's really behind it. In 3D neither happens.
    const W = w ?? p;
    const d3 = w ? (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : dist;
    const palm3 = d3(W[5], W[17]);
    const pinch = d3(W[4], W[8]) / palm3;          // thumb tip to index tip, in palm widths
    const bends3 = FINGERS.map(([k, t]) => d3(W[0], W[t]) / d3(W[0], W[k]));   // ~1.9 straight, ~1.1 curled
    const indexStraight = bends3[0] > TUNING.POINT_STRAIGHT;
    // relaxed point: the index sticks out clearly past the middle finger (that's what tells it
    // apart from a peace sign), and ring + pinky are curled on average (one can be a bit loose)
    const pointLead = bends3[0] - bends3[1];
    const othersCurled = pointLead > TUNING.POINT_LEAD && (bends3[2] + bends3[3]) / 2 < TUNING.POINT_CURL;
    const pointing = indexStraight && othersCurled;   // one finger pointing
    return { p, palmWidth, straight, shape, twoUp, ringPinkyCurled, fourUp, facing, spread, angle, tipCenter, tipSpread, tipsReachOut,
             upright, curledN, gripping, thumbUp, thumbGap, gripTop, gripBottom, turnZ, bends, pinch,
             bends3, indexStraight, pointLead, othersCurled, pointing };
}

// ---------- hub state ----------
// idle -> charging (fingertips together) -> armed -> opening (spreading) -> open
let state = 'idle';
let chargeStart = 0, lastBunchedT = 0, openness = 0, fanCount = 0;
let glow = null;                        // smoothed spot where your fingertips meet
let anchor = null, page = 0, highlight = -1;
let lastAngle = null, lastAngleT = 0, lastFlick = 0, twistSpeed = 0;
let turn = null, openedAt = 0, closing = null, launchFlash = null;
let lastM = null;                       // the latest hand measurements
let tipSpreadSm = null, unbunchedSince = 0;   // smoothed fingertip reading + when they slipped apart
const TURN_MS = 650, OPEN_MS = 450;

const tipFX = new OneEuro('HUB');
const tipFY = new OneEuro('HUB');

function closeHub(reason) {
    if (anchor) closing = { cx: anchor.x, cy: anchor.y, palmWidth: lastM?.palmWidth ?? 110, t: performance.now() };
    anchor = null; highlight = -1; fanCount = 0; turn = null; openness = 0;
    tipFX.reset(); tipFY.reset(); glow = null;
    state = 'idle';
    if (reason) console.log('hub:', reason);
}

// which button your palm points at, from where the hub opened (-1 = none, still in the dead zone)
function pickHighlight(m) {
    const dx = (m.smooth.x - anchor.x) / m.palmWidth;
    const dy = (m.smooth.y - anchor.y) / m.palmWidth;
    if (Math.hypot(dx, dy) < TUNING.DEAD_ZONE) return -1;
    let a = Math.atan2(dy, dx) * 180 / Math.PI + 90;   // 0 = straight up, going clockwise
    a = ((a % 360) + 360) % 360;
    return Math.round(a / 45) % 8;
}

function launch(item) {
    launchApp(item.name);
}

function stepHub(m, now) {
    const isFist = m.straight <= 1;
    const isOpen = m.straight >= 3;

    // how fast your wrist is twisting (for page flicks)
    if (lastAngle !== null) {
        let d = m.angle - lastAngle;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        const dt = Math.max(1, now - lastAngleT) / 1000;
        twistSpeed = twistSpeed * 0.5 + (d / dt) * 0.5;
    }
    lastAngle = m.angle;
    lastAngleT = now;

    // average out shaky readings: each frame moves the smoothed value only part of the way
    tipSpreadSm = tipSpreadSm === null ? m.tipSpread
        : tipSpreadSm * TUNING.BUNCH_SMOOTH + m.tipSpread * (1 - TUNING.BUNCH_SMOOTH);
    const bunched = tipSpreadSm < TUNING.BUNCH_AT && m.tipsReachOut;
    if (state !== 'open') glow = { x: tipFX.filter(m.tipCenter.x, now), y: tipFY.filter(m.tipCenter.y, now) };

    if (state === 'idle') {
        if (bunched && inRange && !isPageOpen()) { chargeStart = now; unbunchedSince = 0; state = 'charging'; }   // no hub over a page
        return;
    }
    if (state === 'charging') {
        if (!bunched) {
            if (!unbunchedSince) unbunchedSince = now;
            if (now - unbunchedSince > TUNING.BUNCH_GRACE_MS) { state = 'idle'; return; }   // really let go: start over
        } else {
            unbunchedSince = 0;                                     // back together: the slip is forgiven
        }
        if (now - chargeStart >= TUNING.HOLD_MS) { lastBunchedT = now; state = 'armed'; }
        return;
    }
    if (state === 'armed' || state === 'opening') {
        if (bunched) { openness = 0; lastBunchedT = now; state = 'armed'; return; }
        if (isFist && !m.tipsReachOut) { closeHub('fist: disarmed'); return; }
        // how far your fingers have spread, from bunched (0) to fully open (1)
        openness = clamp01((m.tipSpread - TUNING.BUNCH_AT) / (TUNING.FULL_AT - TUNING.BUNCH_AT));
        if (openness < 0.05) {
            if (now - lastBunchedT > TUNING.DISARM_MS) closeHub('disarmed');
            return;
        }
        lastBunchedT = now;
        state = 'opening';
        if (openness >= 0.9 && m.straight >= 2) {                   // spread enough: lock it open
            anchor = { ...m.smooth };
            openedAt = now - OPEN_MS;                               // already full size, no second burst
            closing = null;
            page = 0; highlight = -1; fanCount = 0;
            state = 'open';
        }
        return;
    }

    // ---- state === 'open' ----
    if (isFist) { closeHub('fist: cancelled'); return; }

    // flick: a fast wrist twist turns to the next page
    if (Math.abs(twistSpeed) > TUNING.FLICK_SPEED && now - lastFlick > TUNING.FLICK_COOLDOWN) {
        lastFlick = now;
        turn = { from: page, dir: twistSpeed > 0 ? 1 : -1, t: now };   // spins the way you twisted
        page = (page + 1) % PAGES.length;                               // always the next page, looping
        highlight = -1;
        return;
    }
    if (now - lastFlick < Math.max(TUNING.FLICK_COOLDOWN, TURN_MS)) return;   // let the page land

    // fan close: fingers straight but squeezed together = select
    if (isOpen && m.spread < TUNING.FAN_CLOSE) {
        if (++fanCount >= TUNING.FAN_FRAMES) {
            if (highlight >= 0) { launch(PAGES[page][highlight]); closeHub(); }
            else fanCount = 0;                                      // nothing highlighted: ignore
        }
        return;                                                     // freeze the highlight while closing
    }
    fanCount = 0;
    highlight = pickHighlight(m);
}

// =====================================================================
// ---------- page gestures ----------
// Hand-shape changes only (no swiping across the screen), so there's no wind-up to misread:
//   two-finger fold down / up = minimize / bring back
//   palm turn                 = next page
// =====================================================================
let lastGestureTxt = '';
let foldHighT = 0, foldLowT = 0, lastFold = 0, looseSince = 0;
let lastTurn = 0, bestDrop = 0, bestDropT = 0;   // bestDrop: debug, biggest recent turn
const turnHist = [];                      // recent palm-turn readings

// ---- two-finger fold: peace sign folding down = minimize, coming back up = restore ----
// ---- fold mode: a clear peace sign says "I'm about to fold" ----
// Index + middle both up and level with each other, ring + pinky curled (measured in 3D, so it
// works whichever way your hand faces). For FOLD_MS after one, the point guards stand aside
// and the cursor can't come up, so an uneven fold (middle dropping first, which looks like a
// point for a moment) still counts.
let peaceAt = 0;
function isPeace(m) {
    const b = m.bends3;
    return b[0] > TUNING.POINT_STRAIGHT && b[1] > TUNING.POINT_STRAIGHT &&
           Math.abs(b[0] - b[1]) < TUNING.FOLD_PAIR_DIFF && (b[2] + b[3]) / 2 < TUNING.POINT_CURL;
}

function detectFold(m, now, foldMode) {
    // ring + pinky must stay curled, but a short slip (shaky hands) is forgiven
    if (!m.ringPinkyCurled) {
        if (!looseSince) looseSince = now;
        if (now - looseSince > TUNING.FOLD_GRACE_MS) { foldHighT = 0; foldLowT = 0; }
        return null;
    }
    looseSince = 0;
    if (now - lastFold < TUNING.FOLD_COOLDOWN) return null;
    const onPage = isPageOpen();                          // a page on screen: only fold DOWN counts. On the mirror: only fold UP
    if (m.twoUp > TUNING.FOLD_UP) {                       // fingers pointing up right now
        const cameFromLow = foldLowT && now - foldLowT < TUNING.FOLD_MS;
        foldHighT = now;
        if (cameFromLow && !onPage) { foldLowT = 0; lastFold = now; return 'up'; }     // bring a page back
    } else if (m.twoUp < TUNING.FOLD_DOWN) {              // fingers folded down right now
        const cameFromHigh = foldHighT && now - foldHighT < TUNING.FOLD_MS;
        foldLowT = now;
        // only a fold that started from a peace sign minimizes, never a point that dipped
        if (cameFromHigh && onPage && foldMode) { foldHighT = 0; lastFold = now; return 'down'; }  // minimize the page
    }
    return null;
}


// ---- palm turn: a quick turn from facing the screen toward edge-on (either way) = next page ----
// Like the hub flick: it looks at how FAST the reading drops, not where it starts or ends.
function detectTurn(m, now) {
    turnHist.push({ t: now, facing: m.facing, open: m.straight >= 3 });
    while (turnHist.length && now - turnHist[0].t > TUNING.TURN_MS) turnHist.shift();
    // highest reading in the last TURN_MS, counting only moments your hand was open
    const peak = Math.max(...turnHist.filter(s => s.open).map(s => s.facing));
    const drop = peak - m.facing;
    if (drop > bestDrop || now - bestDropT > 2000) { bestDrop = drop; bestDropT = now; }   // debug
    if (now - lastTurn < TUNING.TURN_COOLDOWN) return false;
    if (drop >= TUNING.TURN_DROP) {
        lastTurn = now;
        turnHist.length = 0;
        return true;
    }
    return false;
}

// =====================================================================
// ---------- walkie-talkie ----------
// thumbs up (held WALKIE_ARM_MS) = it appears; thumb pressed into your index finger = talk
// =====================================================================
const addV = (a, b, k = 1) => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const W_BUILD_MS = 450;                    // how long it takes to build in
let wState = 'idle', wArmStart = 0, wShownAt = 0, wLostAt = 0;   // idle -> arming -> shown
let talking = false, talkStart = 0, sentFlash = null, wSide = 0;
const wFilters = Array.from({ length: 4 }, () => new OneEuro('WALKIE'));
const wSmooth = (pt, i, t) => ({ x: wFilters[i * 2].filter(pt.x, t), y: wFilters[i * 2 + 1].filter(pt.y, t) });
const wReset = () => wFilters.forEach(f => f.reset());
const fakeWave = (f, tt) => Math.sin(f * 18 + tt / 90) * 0.5 * Math.sin(tt / 300);   // pretend audio for the screen

// the 3D radio loads in the background; until it's ready (or if it fails) only the 2D parts show
let w3d = null;
import("https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js")
    .then(THREE => { w3d = buildWalkie3D(THREE, document.getElementById("gl")); })
    .catch(e => console.warn("3D walkie off:", e));

// ---- Milo hooks: tell the real Milo (milo.py bridge on 127.0.0.1:8767) ----
const MILO = "http://127.0.0.1:8767";
let miloStartTimer = null, miloStopTimer = null, miloOn = false, miloOnAt = 0;
const miloPost = path => fetch(MILO + path, { method: "POST" })
    .then(r => { if (!r.ok) console.warn("walkie: Milo said", r.status); })
    .catch(() => console.warn("walkie: can't reach Milo, is milo.py running?"));

function startTalking(now) {
    talking = true; talkStart = now;
    console.log("walkie: talk start");
    if (miloStopTimer) { clearTimeout(miloStopTimer); miloStopTimer = null; return; }   // just a flicker: keep listening
    if (miloOn) return;
    clearTimeout(miloStartTimer);
    miloStartTimer = setTimeout(() => {          // only presses held 150 ms+ reach Milo
        miloStartTimer = null; miloOn = true; miloOnAt = performance.now();
        miloPost("/talk/start");
    }, 150);
}
function stopTalking(now) {
    talking = false;
    sentFlash = { t: now, secs: ((now - talkStart) / 1000).toFixed(1) };
    console.log("walkie: talk stop after", sentFlash.secs, "s");
    if (miloStartTimer) { clearTimeout(miloStartTimer); miloStartTimer = null; return; }   // too short: Milo never heard it
    if (!miloOn) return;
    // wait a moment in case it's a flicker, and never send a quick tap (tap-tap quits Milo)
    const wait = Math.max(250, 400 - (performance.now() - miloOnAt));
    miloStopTimer = setTimeout(() => { miloStopTimer = null; miloOn = false; miloPost("/talk/stop"); }, wait);
}

function hideWalkie(now) {
    if (talking) stopTalking(now);
    wState = 'idle';
    wReset();
}

function stepWalkie(m, now) {
    const showPose = m.upright && m.thumbUp && m.gripping;            // a thumbs up
    const grip = m.upright && m.gripping && !m.tipsReachOut;          // keeps it up while your thumb presses
    if (wState === 'idle') {
        if (showPose && inRange) { wArmStart = now; wState = 'arming'; }
    } else if (wState === 'arming') {
        if (!showPose) wState = 'idle';
        else if (now - wArmStart >= TUNING.WALKIE_ARM_MS) { wShownAt = now; wLostAt = 0; wState = 'shown'; }
    } else {                                                          // shown
        if (!grip) {
            if (!wLostAt) wLostAt = now;
            if (now - wLostAt > TUNING.WALKIE_LOST_MS) { hideWalkie(now); return; }
        } else {
            wLostAt = 0;
        }
        // push-to-talk, with two thresholds so it can't flicker on and off
        if (!talking && m.thumbGap < TUNING.PRESS_AT) startTalking(now);
        else if (talking && m.thumbGap > TUNING.RELEASE_AT) stopTalking(now);
    }
}

function drawWalkie(m, t) {
    const build = wState === 'shown' ? clamp01((t - wShownAt) / W_BUILD_MS)
                                     : clamp01((t - wArmStart) / TUNING.WALKIE_ARM_MS) * 0.35;
    if (build <= 0) return;
    const top = wSmooth(m.gripTop, 0, t), bottom = wSmooth(m.gripBottom, 1, t);
    const len = Math.max(1, dist(top, bottom));
    const up = { x: (top.x - bottom.x) / len, y: (top.y - bottom.y) / len };
    const right = { x: -up.y, y: up.x };
    // which side of your grip the thumb is on. Works for either hand, no left/right labels needed
    const flip = (m.p[2].x - m.p[5].x) * right.x + (m.p[2].y - m.p[5].y) * right.y >= 0 ? 1 : -1;
    const pw = m.palmWidth, halfW = 0.3 * pw;
    wSide = wSide * 0.85 + Math.max(-1, Math.min(1, m.turnZ * 25 * flip)) * 0.15;

    w3d?.draw({ W: overlay.width, H: overlay.height, top, bottom, pw, side: wSide, build, pressed: talking,
                t, flip, waveAt: fakeWave, txSecs: ((t - talkStart) / 1000).toFixed(1) });

    ctx.save();
    ctx.globalAlpha = build;
    // talk button on the side of your index finger, where your thumb presses
    const btn = addV(mid(m.p[6], m.p[7]), right, halfW * 0.4 * flip);
    ctx.beginPath(); ctx.arc(btn.x, btn.y, 0.09 * pw, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${talking ? HOT : SEA},${talking ? 0.55 : 0.12})`; ctx.fill();
    glowStroke(talking ? 1.8 : 0.9, talking ? 1 : 0.8, talking ? HOT : SEA);
    // label on the side away from your thumb
    const at = addV(addV(top, up, 0.8 * pw), right, -(halfW + 0.25 * pw) * flip);
    const align = flip > 0 ? 'right' : 'left';
    ctx.textBaseline = 'middle';
    text(talking ? 'TRANSMITTING' : 'MILO // STANDBY', at.x, at.y, Math.max(9, 0.1 * pw),
         talking ? (Math.sin(t / 120) > -0.3 ? 1 : 0.5) : 0.7, align, 600, 1.5);
    if (sentFlash && t - sentFlash.t < 1600) {
        ctx.globalAlpha = build * (1 - (t - sentFlash.t) / 1600);
        text(`SENT ${sentFlash.secs}s`, at.x, at.y + 0.16 * pw, Math.max(8, 0.08 * pw), 0.8, align, 400, 1.2);
    }
    ctx.restore();
}



// =====================================================================
// ---------- hub drawing ----------
// =====================================================================
document.fonts.load('16px tabler-icons');   // make sure the fonts are ready before the canvas uses them
document.fonts.load('12px Orbitron');

const CLOSE_MS = 200;              // how long the hub takes to shrink away
const BUBBLE_W = 118, BUBBLE_H = 26;   // button label size at normal scale
const rad = d => d * Math.PI / 180;
const easeOut = t => 1 - Math.pow(1 - t, 3);
const easeIn = t => t * t * t;
const easeOutBack = t => { const c = 1.56; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const typed = (str, g) => str.slice(0, Math.ceil(str.length * clamp01(g)));   // type-on effect

// three layers: a dark outline (daylight), a soft glow (night), and a solid core on top
function glowStroke(width, alpha, color = SEA) {
    const w = width * TUNING.HUD_LINE;
    if (TUNING.HUD_BACKING > 0) {
        ctx.lineWidth = w + 3;
        ctx.strokeStyle = `rgba(0,18,22,${TUNING.HUD_BACKING * alpha})`;
        ctx.stroke();
    }
    ctx.lineWidth = w * 4;
    ctx.strokeStyle = `rgba(${SEA},${alpha * TUNING.HUD_GLOW})`;
    ctx.stroke();
    ctx.lineWidth = w;
    ctx.strokeStyle = `rgba(${color},${Math.min(1, alpha * 1.3)})`;
    ctx.stroke();
}

function arc(cx, cy, r, fromDeg, toDeg) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, rad(fromDeg), rad(toDeg));
}

// tick marks around part of a ring
function ticks(cx, cy, r, fromDeg, toDeg, stepDeg, len, longEvery, alpha) {
    ctx.beginPath();
    let n = 0;
    for (let d = fromDeg; d <= toDeg; d += stepDeg, n++) {
        const l = n % longEvery === 0 ? len * 2 : len;
        const a = rad(d);
        ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        ctx.lineTo(cx + Math.cos(a) * (r - l), cy + Math.sin(a) * (r - l));
    }
    glowStroke(0.6, alpha);
}

// a box with two opposite corners cut off
function chamfer(x, y, w, h, c) {
    ctx.beginPath();
    ctx.moveTo(x + c, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h - c);
    ctx.lineTo(x + w - c, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + c);
    ctx.closePath();
}

function text(str, x, y, size, alpha, align = 'left', weight = 400, spacing = 1.2) {
    ctx.font = `${weight} ${size}px Orbitron, system-ui`;
    ctx.letterSpacing = spacing + 'px';
    ctx.textAlign = align;
    if (TUNING.HUD_BACKING > 0) {      // dark outline around the letters, for daylight
        ctx.lineWidth = 3;
        ctx.strokeStyle = `rgba(0,18,22,${TUNING.HUD_BACKING * alpha})`;
        ctx.strokeText(str, x, y);
    }
    ctx.fillStyle = `rgba(${HOT},${alpha})`;
    ctx.fillText(str, x, y);
    ctx.letterSpacing = '0px';
}

// one button: a chamfered label joined to the inner ring by a leader line
function drawOption(item, i, L, spinDeg, alpha, on, build) {
    const a = rad(i * 45 - 90 + spinDeg);
    const x = L.cx + Math.cos(a) * L.rx, y = L.cy + Math.sin(a) * L.ry;
    const w = BUBBLE_W * L.k, h = BUBBLE_H * L.k;
    ctx.globalAlpha = clamp01(alpha);

    // leader line: from the ring out to the nearest edge of the label
    const rx0 = L.cx + Math.cos(a) * (L.ringR + 3 * L.k), ry0 = L.cy + Math.sin(a) * (L.ringR + 3 * L.k);
    const dx = rx0 - x, dy = ry0 - y;
    const t = Math.min(dx ? (w / 2) / Math.abs(dx) : Infinity, dy ? (h / 2) / Math.abs(dy) : Infinity);
    ctx.beginPath();
    ctx.moveTo(rx0, ry0);
    ctx.lineTo(x + dx * t, y + dy * t);
    glowStroke(on ? 1.2 : 0.7, on ? 0.9 : 0.6, on ? HOT : SEA);

    // label box
    const c = 6 * L.k;
    chamfer(x - w / 2, y - h / 2, w, h, c);
    ctx.fillStyle = `rgba(0,18,22,${TUNING.HUD_PANEL})`;   // dark glass behind the label
    ctx.fill();
    ctx.fillStyle = `rgba(${SEA},${on ? 0.25 : 0.08})`;     // teal tint on top
    ctx.fill();
    glowStroke(on ? 1.6 : 0.9, on ? 1 : 0.7, on ? HOT : SEA);
    if (on) {   // a second, offset outline on the highlighted one
        chamfer(x - w / 2 - 3 * L.k, y - h / 2 - 3 * L.k, w + 6 * L.k, h + 6 * L.k, c + 2 * L.k);
        glowStroke(0.6, 0.6);
    }

    // icon + name (types on while the hub builds in)
    const size = 10 * L.k, iconSize = 12 * L.k;
    const label = typed(item.name.toUpperCase(), build);
    ctx.font = `${on ? 600 : 400} ${size}px Orbitron, system-ui`;
    ctx.letterSpacing = 1.2 * L.k + 'px';
    const tw = ctx.measureText(item.name.toUpperCase()).width;
    ctx.letterSpacing = '0px';
    const left = x - (iconSize + 6 * L.k + tw) / 2;
    ctx.font = `${iconSize}px tabler-icons`;
    ctx.textAlign = 'left';
    ctx.fillStyle = `rgba(${HOT},${on ? 1 : 0.85})`;
    ctx.fillText(item.icon, left, y + 1);
    if (on) { ctx.shadowColor = '#3fe0b8'; ctx.shadowBlur = 10; }
    text(label, left + iconSize + 6 * L.k, y + 1, size, on ? 1 : 0.85, 'left', on ? 600 : 400, 1.2 * L.k);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
}

// closest any button gets to the center, checked all the way around (buttons spin during page turns)
function closestBubble(rx, ry, w, h) {
    let best = Infinity;
    for (let deg = 0; deg < 360; deg += 5) {
        const a = deg * Math.PI / 180;
        const dx = Math.max(Math.abs(Math.cos(a) * rx) - w / 2, 0);
        const dy = Math.max(Math.abs(Math.sin(a) * ry) - h / 2, 0);
        best = Math.min(best, Math.hypot(dx, dy));
    }
    return best;
}

// sizes for everything, based on how big your hand looks
function layout(palmWidth) {
    const k = Math.max(0.75, Math.min(1.4, palmWidth / 110));   // shrink/grow buttons with your hand
    const w = BUBBLE_W * k, h = BUBBLE_H * k;
    const deadR = TUNING.DEAD_ZONE * palmWidth;
    const ringMin = deadR + 12 * k;             // middle ring stays outside the dead zone
    const GAP = 8 * k;                          // space between the middle ring and the buttons
    let rx = Math.max(palmWidth * 1.3, 150 * k);
    let ry = rx * 0.78;
    // push the buttons out until none of them can cross the middle ring
    while (closestBubble(rx, ry, w, h) - GAP < ringMin) { rx *= 1.04; ry = rx * 0.78; }
    const ringR = closestBubble(rx, ry, w, h) - GAP;
    return { k, rx, ry, deadR, ringR };
}

// the glowing dot + filling ring where your fingertips meet while you arm it
function drawGlow(pos, palmWidth, progress, armed, t, fade = 1) {
    const core = 0.16 * palmWidth, ring = 0.27 * palmWidth;
    ctx.globalAlpha = fade;
    ctx.shadowColor = '#3fe0b8';
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, core, 0, Math.PI * 2);
    ctx.fillStyle = armed ? 'rgba(63,224,184,0.6)' : `rgba(63,224,184,${0.15 + 0.35 * progress})`;
    ctx.shadowBlur = armed ? 26 + 10 * Math.sin(t / 180) : 10 + 16 * progress;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, ring, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(160,255,230,0.95)';
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
}

function drawHub(m) {
    const t = performance.now();
    const palmWidth = m ? m.palmWidth : 110;
    if (m && glow && (state === 'charging' || state === 'armed')) {
        const progress = state === 'armed' ? 1 : Math.min(1, (t - chargeStart) / TUNING.HOLD_MS);
        drawGlow(glow, palmWidth, progress, state === 'armed', t);
    }
    if (m && glow && state === 'opening') {
        // the hub blooms with your fingers, gliding from your fingertips to your palm
        const cx = glow.x + (m.smooth.x - glow.x) * openness;
        const cy = glow.y + (m.smooth.y - glow.y) * openness;
        renderHub(cx, cy, palmWidth, easeOut(openness), t);
        drawGlow(glow, palmWidth, 1, true, t, 1 - openness);
        return;
    }
    if (anchor) {
        // bursting out: everything grows from your palm with a slight overshoot
        const s = easeOutBack(Math.min(1, (t - openedAt) / OPEN_MS));
        renderHub(anchor.x, anchor.y, palmWidth, s, t);
    } else if (closing) {
        // closing: everything shrinks back into your palm
        const p = Math.min(1, (t - closing.t) / CLOSE_MS);
        if (p >= 1) { closing = null; return; }
        renderHub(closing.cx, closing.cy, closing.palmWidth, 1 - easeIn(p), t);
    }
}

// random-looking code that changes a few times a second
let codeText = '', codeT = 0;
function flickerCode(t) {
    if (t - codeT > 140) {
        codeT = t;
        codeText = Array.from({ length: 3 }, () => Math.floor(Math.random() * 256).toString(16).toUpperCase().padStart(2, '0')).join(' ');
    }
    return codeText;
}

function renderHub(cx, cy, palmWidth, s, t) {
    if (s <= 0.01) return;
    // the whole hub scales together, so buttons never cross the rings while it grows
    const base = layout(palmWidth);
    const k = base.k * s;
    const L = { cx, cy, k, rx: base.rx * s, ry: base.ry * s, deadR: base.deadR * s, ringR: base.ringR * s };
    const build = clamp01((s - 0.15) / 0.85);   // 0..1: how far the "draw-on" has gotten
    const spin = t / 1000;                       // seconds, for things that rotate
    const m = lastM;

    ctx.save();
    ctx.textBaseline = 'middle';

    // ---- core ----
    // radar sweep inside the dead zone
    const sweep = ctx.createConicGradient(spin * 1.6, cx, cy);
    sweep.addColorStop(0, `rgba(${SEA},0.22)`);
    sweep.addColorStop(0.12, `rgba(${SEA},0)`);
    sweep.addColorStop(1, `rgba(${SEA},0)`);
    ctx.beginPath(); ctx.arc(cx, cy, L.deadR, 0, Math.PI * 2);
    ctx.fillStyle = sweep; ctx.fill();

    // dead zone ring: dashed hairline, slowly turning
    ctx.setLineDash([3 * k, 4 * k]);
    ctx.lineDashOffset = t * 0.01;
    arc(cx, cy, L.deadR, 0, 360 * build);
    glowStroke(0.8, 0.8);
    ctx.setLineDash([]);

    // short thick arc that swings back and forth just outside the dead zone
    const swing = Math.sin(spin * 1.3) * 50;
    arc(cx, cy, L.deadR + 5 * k, 150 + swing, 150 + swing + 38 * build);
    glowStroke(2.2, 0.75);

    // partial tick ring in the gap, turning slowly (only 230° of it, on purpose)
    const midR = (L.deadR + L.ringR) / 2 + 4 * k;
    const tickTurn = spin * 8;
    ticks(cx, cy, midR, -200 + tickTurn, -200 + tickTurn + 230 * build, 6, 2.5 * k, 5, 0.55);

    // medium arc turning the other way, closer to the barrier ring
    arc(cx, cy, L.ringR - 5 * k, -spin * 20, -spin * 20 + 110 * build);
    glowStroke(0.8, 0.6);

    // ---- barrier ring: 8 segments, one per button; the highlighted one lights up ----
    for (let i = 0; i < 8; i++) {
        const c = i * 45 - 90;
        arc(cx, cy, L.ringR, c - 19, c - 19 + 38 * build);
        const lit = anchor && i === highlight;
        glowStroke(lit ? 2.6 : 1.1, lit ? 1 : 0.55, lit ? HOT : SEA);
    }
    // a thin dashed ring just outside it, drifting the other way
    ctx.setLineDash([1.5 * k, 6 * k]);
    ctx.lineDashOffset = -t * 0.02;
    arc(cx, cy, L.ringR + 4 * k, 0, 360 * build);
    glowStroke(0.6, 0.6);
    ctx.setLineDash([]);

    // ---- buttons ----
    const p = turn ? Math.min(1, (t - turn.t) / TURN_MS) : 1;
    if (turn && p >= 1) turn = null;
    if (turn && anchor) {
        const out = Math.min(1, p / 0.55);
        PAGES[turn.from].forEach((item, i) => drawOption(item, i, L, turn.dir * 120 * easeOut(out), 1 - out, false, 1));
        const inn = Math.max(0, (p - 0.2) / 0.8);
        PAGES[page].forEach((item, i) => drawOption(item, i, L, -turn.dir * 120 * (1 - easeOut(inn)), inn * 1.5, false, inn));
    } else {
        PAGES[page].forEach((item, i) => drawOption(item, i, L, 0, Math.min(1, s * 1.5), anchor && i === highlight, build));
    }

    // ---- outer partial arcs, deliberately lopsided ----
    const outer = Math.max(L.rx, L.ry) + BUBBLE_W * k * 0.62;
    arc(cx, cy, outer, 196, 196 + 52 * build);
    glowStroke(0.7, 0.55);
    ticks(cx, cy, outer - 2 * k, 198, 198 + 48 * build, 4, 3 * k, 3, 0.5);
    arc(cx, cy, outer * 0.97, 18, 18 + 26 * build);
    glowStroke(1.6, 0.5);

    // ---- side panels with real numbers (appear once the hub is mostly built) ----
    const panel = clamp01((s - 0.6) / 0.4);
    if (panel > 0) {
        ctx.globalAlpha = panel;
        // left panel: clock, page, tracking confidence
        const lx = cx - outer - 8 * k, ly = cy - L.ry * 0.95;
        const pw = 104 * k, ph = 58 * k;
        const la = rad(214);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(la) * (L.ringR + 6 * k), cy + Math.sin(la) * (L.ringR + 6 * k));
        ctx.lineTo(lx, ly + ph);
        glowStroke(0.6, 0.5);
        chamfer(lx - pw, ly, pw, ph, 8 * k);
        ctx.fillStyle = `rgba(0,18,22,${TUNING.HUD_PANEL})`; ctx.fill();
        glowStroke(0.7, 0.6);
        const clock = new Date().toTimeString().slice(0, 8);
        text(clock, lx - pw + 8 * k, ly + 15 * k, 13 * k, 0.95, 'left', 600, 1.5 * k);
        text(`PAGE ${String(page + 1).padStart(2, '0')}/${String(PAGES.length).padStart(2, '0')}`, lx - pw + 8 * k, ly + 32 * k, 7.5 * k, 0.7, 'left', 400, 1.2 * k);
        const conf = Math.round((m?.conf ?? 0) * 100);
        text(`LOCK ${conf}%`, lx - pw + 8 * k, ly + 45 * k, 7.5 * k, 0.7, 'left', 400, 1.2 * k);
        ctx.fillStyle = `rgba(${SEA},0.15)`; ctx.fillRect(lx - pw + 58 * k, ly + 42 * k, 38 * k, 4 * k);
        ctx.fillStyle = `rgba(${HOT},0.8)`; ctx.fillRect(lx - pw + 58 * k, ly + 42 * k, 38 * k * conf / 100, 4 * k);

        // right panel: page dots, twist meter, flickering code
        const rx = cx + outer + 6 * k, ry = cy - L.ry * 0.3;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(rad(-12)) * (L.ringR + 6 * k), cy + Math.sin(rad(-12)) * (L.ringR + 6 * k));
        ctx.lineTo(rx, ry + 6 * k);
        glowStroke(0.6, 0.5);
        for (let i = 0; i < PAGES.length; i++) {
            ctx.beginPath();
            ctx.arc(rx + 4 * k, ry + 6 * k + i * 11 * k, (i === page ? 3 : 1.8) * k, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(${i === page ? HOT : SEA},${i === page ? 1 : 0.6})`;
            ctx.fill();
            text(`P${i + 1}`, rx + 12 * k, ry + 6 * k + i * 11 * k, 7 * k, i === page ? 0.95 : 0.5, 'left', 400, 1 * k);
        }
        const twist = clamp01(Math.abs(twistSpeed) / Math.max(1, TUNING.FLICK_SPEED));
        const by = ry + 6 * k + PAGES.length * 11 * k + 4 * k;
        text('TWIST', rx, by, 6.5 * k, 0.6, 'left', 400, 1 * k);
        ctx.fillStyle = `rgba(${SEA},0.15)`; ctx.fillRect(rx + 34 * k, by - 2 * k, 40 * k, 4 * k);
        ctx.fillStyle = `rgba(${HOT},0.85)`; ctx.fillRect(rx + 34 * k, by - 2 * k, 40 * k * twist, 4 * k);
        text(flickerCode(t), rx, by + 12 * k, 6.5 * k, 0.45, 'left', 400, 1.5 * k);
        ctx.globalAlpha = 1;
    }

    // ---- white-hot center ----
    ctx.beginPath(); ctx.arc(cx, cy, 6 * k, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${SEA},0.25)`; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, 2.5 * k, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${HOT},1)`; ctx.fill();

    ctx.restore();
}

// while open: a line from where the hub opened to your palm, and a ring on your palm
function drawPalm(m) {
    if (state !== 'open') return;
    ctx.lineWidth = 2;
    if (anchor) {
        ctx.strokeStyle = 'rgba(20,184,166,0.8)';
        ctx.beginPath(); ctx.moveTo(anchor.x, anchor.y); ctx.lineTo(m.smooth.x, m.smooth.y); ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(m.smooth.x, m.smooth.y, 10, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3fe0b8';
    ctx.stroke();
}

// "Launched X" at the top of the screen for a moment
function drawFlash() {
    if (!launchFlash) return;
    const age = performance.now() - launchFlash.t;
    if (age > 1200) { launchFlash = null; return; }
    ctx.globalAlpha = 1 - age / 1200;
    ctx.font = '600 28px Orbitron, system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#3fe0b8';
    ctx.shadowColor = '#3fe0b8';
    ctx.shadowBlur = 16;
    ctx.fillText('LAUNCHED ' + launchFlash.name.toUpperCase(), overlay.width / 2, 60);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
}

// ---------- distance frame: green = good distance, red = too far, yellow = too close ----------
const rangeFrame = document.getElementById("rangeFrame");
let handSize = null;                        // smoothed palm width / screen height
let inRange = false;                        // true only while the frame is green
function updateRangeFrame(m) {
    let cls = "";                            // no hand = no outline
    if (m) {
        // hand length survives palm turns; palm width survives tilting toward the camera
        const size = Math.max(dist(m.p[0], m.p[9]), m.palmWidth * 1.5) / innerHeight;
        handSize = handSize === null ? size : handSize + 0.2 * (size - handSize);
        cls = handSize < TUNING.RANGE_FAR ? "far" : handSize > TUNING.RANGE_CLOSE ? "close" : "good";
    } else {
        handSize = null;
    }
    inRange = cls === "good";
    if (rangeFrame.className !== cls) rangeFrame.className = cls;
}

// ---------- the loop ----------
let lastVideoTime = -1, hand = null, palm = null, lastSeen = 0, handSince = 0;
// frame-rate readout (corner): screen frames/s, hand-tracking frames/s, and ms per tracking run.
// Screen should be ~60 and tracking ~30 (the camera's rate); if screen drops, drawing is too heavy
const perf = { frames: 0, tracks: 0, detectMs: 0, t0: performance.now(), fps: 0, tps: 0, ms: 0 };

function frame() {
    requestAnimationFrame(frame);
    const now = performance.now();
    perf.frames++;
    if (now - perf.t0 >= 1000) {
        const secs = (now - perf.t0) / 1000;
        perf.fps = Math.round(perf.frames / secs); perf.tps = Math.round(perf.tracks / secs);
        perf.ms = perf.tracks ? perf.detectMs / perf.tracks : 0;
        perf.frames = perf.tracks = perf.detectMs = 0; perf.t0 = now;
    }

    // only ask MediaPipe when the camera has a new picture (camera ~30fps, screen ~60fps)
    if (landmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const result = landmarker.detectForVideo(video, now);
        perf.tracks++; perf.detectMs += performance.now() - now;
        if (result.landmarks.length) {
            if (!hand) handSince = now;   // your hand just came into view
            hand = result.landmarks[0].map(toScreen);
            const c = [0, 5, 9, 13, 17].reduce((s, i) => ({ x: s.x + hand[i].x / 5, y: s.y + hand[i].y / 5 }), { x: 0, y: 0 });
            palm = { x: palmFX.filter(c.x, now), y: palmFY.filter(c.y, now) };
            lastSeen = now;
            lastM = measure(hand, result.worldLandmarks?.[0]);
            lastM.smooth = palm;
            lastM.conf = result.handednesses?.[0]?.[0]?.score ?? 0;   // how sure MediaPipe is (LOCK % on the hub)
            updateRangeFrame(lastM);
            // one thing at a time: the hub only when the walkie is down, the walkie only when the hub is closed,
            // and page gestures only when both are idle. Nothing in the first 0.3 s after your hand appears.
            if (wState === 'idle') stepHub(lastM, now);
            if (state === 'idle' && now - handSince > 300) stepWalkie(lastM, now);
            // hand cursor: only on Airboard's own widget pages, and only while the hub and walkie are down
            if (isPeace(lastM)) peaceAt = now;
            const foldMode = peaceAt > 0 && now - peaceAt < TUNING.FOLD_MS;
            const widgetPanel = currentWidgetPanel();
            stepCursor(lastM, now, { enabled: !!widgetPanel && state === 'idle' && wState === 'idle', inRange,
                                     root: widgetPanel, blockShow: foldMode });
            if (state === 'idle' && wState === 'idle' && inRange && now - handSince > 300) {
                // pointing (or a pinch) looks like the start of a fold, so the cursor blocks folds...
                // unless a peace sign just said you mean to fold. And none right after a page opens,
                // while your hand is still settling (it can pass through a peace sign on the way to a point)
                const justOpened = isPageOpen() && now - pageShownAt() < TUNING.FOLD_OPEN_GRACE_MS;
                if (justOpened || (!foldMode && cursorBlocksFolds(now))) { foldHighT = 0; foldLowT = 0; }
                else {
                    const fold = detectFold(lastM, now, foldMode);
                    if (fold === 'down') { minimize(); lastGestureTxt = 'fold down'; }
                    if (fold === 'up') { restore(); lastGestureTxt = 'fold up'; }
                }
                if (detectTurn(lastM, now)) { switchPage(1); lastGestureTxt = 'palm turn'; }
            }
        }
    }

    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (hand && now - lastSeen < TUNING.HUB_LOST_MS) {
        if (TUNING.SHOW_HAND) { drawHand(hand); drawPalmRing(palm); }
        drawHub(lastM);
        drawPalm(lastM);
        if (wState !== 'idle') drawWalkie(lastM, now);
        else w3d?.hide();
        drawCursor(ctx, now);
    } else {
        if (hand) {
            hand = null;                // hand left: forget it and restart the smoothing
            cancelCursor();
            palmFX.reset(); palmFY.reset();
            foldHighT = 0; foldLowT = 0; looseSince = 0; turnHist.length = 0;
            tipSpreadSm = null;
            updateRangeFrame(null);
            if (wState !== 'idle') hideWalkie(now);
            w3d?.hide();
            if (state !== 'idle') closeHub('hand left view');
        }
        drawHub(null);                  // lets the hub finish shrinking after your hand leaves
    }
    drawFlash();
    // corner readout: hub state + the live numbers you'd tune against
    let txt = '';
    if (TUNING.SHOW_STATE) {
        txt = `screen ${perf.fps} fps   tracking ${perf.tps} fps (${perf.ms.toFixed(0)} ms each)
` +
              `hub: ${state}   page ${page + 1}/${PAGES.length}   ` +
              `highlight: ${highlight >= 0 ? PAGES[page][highlight].name : '-'}`;
        txt += `\npages: ${pagesSummary()}   last gesture: ${lastGestureTxt || '-'}`;
        if (hand && lastM) {
            txt += `\ntips ${lastM.tipSpread.toFixed(2)} (bunched <${TUNING.BUNCH_AT}, open ${TUNING.FULL_AT})` +
                   `   spread ${lastM.spread.toFixed(1)}° (select <${TUNING.FAN_CLOSE})` +
                   `   straight ${lastM.straight}/4   twist ${Math.round(twistSpeed)}°/s (flick >${TUNING.FLICK_SPEED})` +
                   `\nfold ${lastM.twoUp.toFixed(2)} (up >${TUNING.FOLD_UP}, down <${TUNING.FOLD_DOWN})   four ${lastM.fourUp.toFixed(2)}` +
                   `   turn ${lastM.facing.toFixed(2)} (quick drop of ${TUNING.TURN_DROP} = next page)` +
                   `   ring+pinky curled: ${lastM.ringPinkyCurled ? 'yes' : 'no'}` +
                   `\nturn best drop ${bestDrop.toFixed(2)} (need ${TUNING.TURN_DROP})` +
                   `   fold saw up: ${foldHighT ? 'yes' : 'no'}  saw down: ${foldLowT ? 'yes' : 'no'}` +
                   `   fold mode (peace sign): ${peaceAt && now - peaceAt < TUNING.FOLD_MS ? 'ON' : 'off'}` +
                   `\nwalkie: ${wState}${talking ? ' (TALKING)' : ''}   thumbs up: ${lastM.thumbUp ? 'yes' : 'no'}` +
                   `   upright: ${lastM.upright ? 'yes' : 'no'}   curled ${lastM.curledN}/4` +
                   `   thumb gap ${lastM.thumbGap.toFixed(2)} (press <${TUNING.PRESS_AT}, release >${TUNING.RELEASE_AT})` +
                   `\ncursor: ${cursorSummary()}`;
        }
    }
    if (debugEl.textContent !== txt) debugEl.textContent = txt;   // only touch the page when it changed
}
// the tuning panel (press `): what it shows under each slider
initTuner(TUNING, () => (hand && lastM) ? {
    tips: tipSpreadSm ?? lastM.tipSpread,
    spread: lastM.spread,
    twist: Math.abs(twistSpeed),
    twoUp: lastM.twoUp,
    drop: bestDrop,
    thumbGap: lastM.thumbGap,
    pinch: lastM.pinch,
    handY: [0, 5, 9, 13, 17].reduce((s, i) => s + lastM.p[i].y, 0) / 5 / innerHeight,   // where your palm is, down the screen
    point: lastM.bends3.map(b => b.toFixed(2)).join('  ') + `  (index → pinky)   lead ${lastM.pointLead.toFixed(2)}  ${lastM.pointing ? 'POINTING' : ''}`,
    bends: lastM.bends.map(b => b.toFixed(2)).join('  ') + '  (index → pinky)',
    curledRP: lastM.ringPinkyCurled ? 'ring + pinky curled' : 'ring + pinky OPEN',
    size: handSize,
} : {});

frame();