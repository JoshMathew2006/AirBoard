// ---------- Timer widget ----------
// The timer itself lives here at module level (like a static field in Java), not inside the
// page, so it keeps counting and still beeps when the page is minimized or even closed.
// Opening Timer again builds a fresh page that shows the same running timer.

const MIN = 60000;
const PRESETS = [1, 5, 10, 15, 25, 45];          // minutes
const MAX_MS = 99 * MIN + 59000;                 // 99:59
const BEEP_MAX_S = 30;                           // the alarm gives up after this long

// status: 'idle' (set, not started) | 'running' | 'paused' | 'ringing'
const T = { status: 'idle', total: 5 * MIN, left: 5 * MIN, endsAt: 0 };
let render = null;        // redraws the Timer page, if one exists
let ticker = null;

const remaining = () => T.status === 'running' ? Math.max(0, T.endsAt - performance.now()) : T.left;

function tick() {
    if (T.status === 'running' && remaining() <= 0) finish();
    render?.();
}
function startTicker() { if (!ticker) ticker = setInterval(tick, 200); }
function stopTicker() { clearInterval(ticker); ticker = null; }

// ---------- actions (each button calls one) ----------
function setPreset(min) {
    stopBeep();
    stopTicker();
    T.status = 'idle';
    T.total = T.left = min * MIN;
}

function adjust(min) {
    if (T.status === 'ringing') return;
    const left = Math.max(0, Math.min(MAX_MS, remaining() + min * MIN));
    if (T.status === 'running') T.endsAt = performance.now() + left;
    else T.left = left;
    // the ring shows time left out of the total, so the total moves with it
    T.total = T.status === 'idle' ? left : Math.max(left, T.total + min * MIN);
    if (T.status === 'running' && left <= 0) finish();
}

function startPause() {
    if (T.status === 'running') {
        T.left = remaining();
        T.status = 'paused';
        stopTicker();
    } else if ((T.status === 'idle' || T.status === 'paused') && T.left > 0) {
        T.endsAt = performance.now() + T.left;
        T.status = 'running';
        startTicker();
        unlockAudio();       // get the sound ready now, so the alarm can't fail later
    }
}

function reset() {
    stopBeep();
    stopTicker();
    T.status = 'idle';
    T.left = T.total;
}

function finish() {
    stopTicker();
    T.left = 0;
    T.status = 'ringing';
    startBeep();
}

// ---------- alarm sound (WebAudio: no sound file needed) ----------
let audio = null, beep = null;

function unlockAudio() {
    try {
        audio ??= new AudioContext();
        if (audio.state === 'suspended') audio.resume();
    } catch (e) { console.warn('timer: no audio', e); }
}

// three short beeps, a pause, repeat, for up to BEEP_MAX_S seconds
function startBeep() {
    stopBeep();
    unlockAudio();
    if (!audio) return;
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    const t0 = audio.currentTime + 0.05, g = gain.gain;
    g.setValueAtTime(0, t0);
    for (let s = 0; s < BEEP_MAX_S; s += 1.2) {
        for (let b = 0; b < 3; b++) {
            const at = t0 + s + b * 0.18;
            g.setValueAtTime(0, at);
            g.linearRampToValueAtTime(0.25, at + 0.01);
            g.setValueAtTime(0.25, at + 0.10);
            g.linearRampToValueAtTime(0, at + 0.12);
        }
    }
    osc.connect(gain).connect(audio.destination);
    osc.start(t0);
    osc.stop(t0 + BEEP_MAX_S);
    beep = { osc, gain };
}

function stopBeep() {
    if (!beep) return;
    try { beep.osc.stop(); } catch { /* already stopped */ }
    beep.gain.disconnect();
    beep = null;
}

// ---------- the page ----------
const fmt = ms => {
    const s = Math.ceil(ms / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const R = 170, C = 2 * Math.PI * R;               // progress ring radius and length (SVG units)
const STATUS_TEXT = { idle: 'READY', running: 'RUNNING', paused: 'PAUSED', ringing: 'TIME UP' };
const START_LABEL = {
    running: '<i class="ti ti-player-pause"></i><span>PAUSE</span>',
    paused:  '<i class="ti ti-player-play"></i><span>RESUME</span>',
    idle:    '<i class="ti ti-player-play"></i><span>START</span>',
};
// each digit in its own fixed-width box, so the time doesn't wiggle as the numbers change
const digits = str => [...str].map(c => `<span class="${c === ':' ? 'colon' : 'dg'}">${c}</span>`).join('');
const clockAt = ms => new Date(Date.now() + ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function timerPage() {
    const el = document.createElement('div');
    el.className = 'widget timer';
    el.innerHTML = `
        <div class="w-head">
            <div class="w-title"><i class="ti ti-hourglass"></i>Timer</div>
            <div class="w-chip timer-chip"></div>
        </div>
        <div class="timer-body">
            <div class="w-col w-card">
                <div class="w-label"><b>01</b>Presets</div>
                <div class="w-grid">
                    ${PRESETS.map(m => `<button class="w-btn w-num" data-hit="${m} min" data-preset="${m}">
                        <span class="big">${m}</span><span class="unit">MIN</span></button>`).join('')}
                </div>
            </div>
            <div class="timer-dial">
                <svg viewBox="0 0 400 400">
                    <circle class="ring-minor" cx="200" cy="200" r="192"/>
                    <circle class="ring-major" cx="200" cy="200" r="192"/>
                    <circle class="ring-track" cx="200" cy="200" r="${R}"/>
                    <!-- the glow is two wider, faint copies of the arc underneath it: far cheaper
                         to draw than a blur filter, which was redrawn on every tick -->
                    <circle class="ring-glow outer" cx="200" cy="200" r="${R}"
                            stroke-dasharray="${C}" transform="rotate(-90 200 200)"/>
                    <circle class="ring-glow" cx="200" cy="200" r="${R}"
                            stroke-dasharray="${C}" transform="rotate(-90 200 200)"/>
                    <circle class="ring-fill" cx="200" cy="200" r="${R}"
                            stroke-dasharray="${C}" transform="rotate(-90 200 200)"/>
                    <g class="ring-head"><circle class="halo" cx="200" cy="${200 - R}" r="20"/>
                        <circle class="dot" cx="200" cy="${200 - R}" r="9"/></g>
                    <circle class="ring-inner" cx="200" cy="200" r="148"/>
                </svg>
                <div class="timer-read">
                    <div class="timer-status"></div>
                    <div class="timer-time"></div>
                    <div class="timer-sub"></div>
                </div>
            </div>
            <div class="w-col w-card">
                <div class="w-label"><b>02</b>Adjust</div>
                <div class="w-row">
                    <button class="w-btn w-num" data-hit="-1 min" data-adjust="-1"><span class="big">−1</span><span class="unit">MIN</span></button>
                    <button class="w-btn w-num" data-hit="+1 min" data-adjust="1"><span class="big">+1</span><span class="unit">MIN</span></button>
                    <button class="w-btn w-num" data-hit="+5 min" data-adjust="5"><span class="big">+5</span><span class="unit">MIN</span></button>
                </div>
                <div class="w-label"><b>03</b>Control</div>
                <div class="w-stack">
                    <button class="w-btn w-primary" data-hit="start" data-act="start"></button>
                    <button class="w-btn w-alert" data-hit="dismiss" data-act="dismiss" hidden>
                        <i class="ti ti-bell-off"></i><span>DISMISS</span></button>
                    <button class="w-btn" data-hit="reset" data-act="reset"><i class="ti ti-refresh"></i><span>RESET</span></button>
                </div>
            </div>
        </div>`;

    const $ = sel => el.querySelector(sel);
    const time = $('.timer-time'), status = $('.timer-status'), sub = $('.timer-sub'), chip = $('.timer-chip');
    const arcs = el.querySelectorAll('.ring-fill, .ring-glow'), head = $('.ring-head');
    const startBtn = $('[data-act=start]'), dismissBtn = $('[data-act=dismiss]');
    const adjustBtns = el.querySelectorAll('[data-adjust]'), presetBtns = el.querySelectorAll('[data-preset]');

    // one click listener for every button (the hand cursor calls .click(), so this covers it too)
    el.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        if (b.dataset.preset) setPreset(+b.dataset.preset);
        else if (b.dataset.adjust) adjust(+b.dataset.adjust);
        else if (b.dataset.act === 'start') startPause();
        else if (b.dataset.act === 'dismiss' || b.dataset.act === 'reset') reset();
        render?.();
    });

    // only touch the page where something changed (rewriting a button mid-press would break its look)
    const set = (node, key, html) => { if (node[key] !== html) node[key] = html; };
    let lastTime = '';
    render = () => {
        const left = remaining(), st = T.status, ringing = st === 'ringing';
        const frac = T.total > 0 ? left / T.total : 0;
        const t = fmt(left);
        if (t !== lastTime) { time.innerHTML = digits(t); lastTime = t; }
        set(status, 'textContent', STATUS_TEXT[st]);
        set(sub, 'textContent', st === 'running' ? `ENDS ${clockAt(left)}` : ringing ? 'TIMER DONE' : `OF ${fmt(T.total)}`);
        set(chip, 'textContent', `${STATUS_TEXT[st]} · ${fmt(T.total)}`);
        const off = String(C * (1 - frac));
        arcs.forEach(a => { a.style.strokeDashoffset = off; });
        head.style.transform = `rotate(${frac * 360}deg)`;
        head.style.opacity = frac > 0.002 ? '1' : '0';
        el.dataset.state = st;
        set(startBtn, 'innerHTML', START_LABEL[st] ?? START_LABEL.idle);
        startBtn.disabled = ringing || (st !== 'running' && T.left <= 0);
        startBtn.hidden = ringing;
        dismissBtn.hidden = !ringing;
        adjustBtns.forEach(b => { b.disabled = ringing; });
        presetBtns.forEach(b => b.classList.toggle('on', T.total === +b.dataset.preset * MIN));
    };
    render();
    return el;
}
