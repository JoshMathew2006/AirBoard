// ---------- Spotify widget ----------
// Left: what's playing (album disc, seek, controls, volume). Right: your library, search, queue.
// The mirror never talks to Spotify itself: it asks the Python server on this laptop
// (server/spotify.py, routes under /spotify/api), which holds the login. The music comes out of
// a real Spotify app (this laptop's, your phone's...), and this page is its remote control.
//
// The right side is a stack of views, like pages in an app: opening a playlist pushes a view,
// Back pops it. Every view is the same kind of object (see makeView): a list of songs ("tracks",
// drawn as rows) or of playlists/albums/artists/devices ("tiles", drawn as covers).
// Like the other widgets, the state lives at module level (static fields, in Java terms).

const SERVER = "http://127.0.0.1:8000";
const POLL_MS = 3000;                 // how often to ask what's playing, while the page is on screen
const TICK_MS = 250;                  // how often the progress bar moves
const SEARCH_WAIT_MS = 450;           // search this long after the last key
const STALE_MS = 60 * 1000;           // reopening a tab reloads its list if it's older than this
const ROW_H = 66, ROW_GAP = 8, TILE_GAP = 14, TILE_TEXT = 62;   // must match widgets.css (.sp-row / .sp-tile)

// ---------- talking to the server ----------
async function ask(path, body) {
    let r;
    try {
        r = await fetch(`${SERVER}/spotify/api${path}`, {
            method: body ? 'POST' : 'GET', cache: 'no-store',
            headers: { 'X-Airboard': '1', ...(body && { 'Content-Type': 'application/json' }) },
            body: body && JSON.stringify(body),
        });
    } catch { throw Object.assign(new Error("The Airboard server isn't running"), { offline: true }); }
    const d = await r.json().catch(() => null);
    if (!r.ok) {
        const msg = typeof d?.detail === 'string' ? d.detail : `Server error ${r.status}`;
        throw new Error(msg === 'Not Found' ? 'An old Airboard server is running. Close it and restart Airboard' : msg);
    }
    return d;
}

// ---------- state ----------
const makeView = v => ({ items: [], next: null, total: null, page: 0, kind: 'tracks', loadedAt: 0,
                         loading: false, error: null, hidden: false, saved: null, req: 0, ...v });
// segs = the choices along the top of a view: [what to load (or search type), label, icon]
const TABS = {
    home:      makeView({ what: 'recent', segs: [['recent', 'RECENT', 'history'], ['top', 'TOP SONGS', 'flame'], ['topartists', 'TOP ARTISTS', 'user']] }),
    playlists: makeView({ what: 'playlists' }),
    liked:     makeView({ what: 'liked', title: 'Liked Songs' }),
    albums:    makeView({ what: 'albums' }),
    search:    makeView({ what: 'search', type: 'track', q: '', typing: true,
                          segs: [['track', 'SONGS', 'music'], ['artist', 'ARTISTS', 'user'], ['album', 'ALBUMS', 'disc'], ['playlist', 'PLAYLISTS', 'playlist']] }),
    queue:     makeView({ what: 'queue' }),
};
const TAB_LOOK = [['home', 'home', 'HOME'], ['search', 'search', 'SEARCH'], ['playlists', 'playlist', 'PLAYLISTS'],
                  ['liked', 'heart', 'LIKED'], ['albums', 'disc', 'ALBUMS'], ['queue', 'list-details', 'QUEUE']];

const S = {
    player: null,                     // the server's last answer (see /player)
    at: 0,                            // when it arrived, to work out the progress in between
    error: null, offline: false,
    tab: 'home', stack: [TABS.home],
    symbols: false,                   // on-screen keyboard: letters or numbers
    toast: '', toastUntil: 0,
    seekTo: null, volTo: null,        // where you're dragging the bars to (0..1), null = not dragging
};
let page = null;                      // the page on screen: { el, render, paint }
let ticker = null, nextPoll = 0, polling = false, changes = 0, followUp = 0, searchTimer = null;

const view = () => S.stack[S.stack.length - 1];
const track = () => S.player?.track ?? null;
const render = () => page?.render();
function toast(msg) { S.toast = msg; S.toastUntil = performance.now() + 3000; render(); }

function progress() {
    const p = S.player, t = track();
    if (!t) return 0;
    return Math.min(t.dur, p.progress + (p.playing ? performance.now() - S.at : 0));
}

// ---------- what's playing ----------
async function poll() {
    if (polling) return;
    polling = true;
    const before = changes;
    try {
        const p = await ask('/player');
        S.error = null; S.offline = false;
        if (before === changes) {     // you pressed something while this was on its way: it's out of date, skip it
            const was = track()?.uri;
            S.player = p; S.at = performance.now();
            if (was !== track()?.uri && view() === TABS.queue) load(TABS.queue);
        }
    } catch (e) {
        S.error = e.message; S.offline = !!e.offline;
    }
    polling = false;
    // right at the end of a song, look again as soon as the next one starts
    const t = track(), left = t && S.player.playing ? t.dur - progress() + 600 : Infinity;
    nextPoll = performance.now() + Math.max(600, Math.min(POLL_MS, left, followUp || Infinity));
    followUp = 0;
    render();
}

// Any command: show the result right away (optimistic), send it, then check what Spotify really did.
// Spotify takes a moment to catch up, so it checks twice
async function send(path, body, { now, done } = {}) {
    changes++;
    if (now && S.player) {
        S.player.progress = progress(); S.at = performance.now();     // freeze the clock before changing it
        now(S.player);
    }
    render();
    let ok = true;
    try {
        await ask(path, body);
        if (done) toast(done);
    } catch (e) { ok = false; toast(e.message); }
    changes++;
    nextPoll = performance.now() + 500;
    followUp = 1500;
    return ok;
}
const control = (action, value, now) => send('/control', { action, value }, { now });

function togglePlay() {
    if (!S.player) return;
    control(S.player.playing ? 'pause' : 'play', null, p => { if (p.track) p.playing = !p.playing; });
}
function toggleLike(t, liked) {
    const same = track()?.uri === t.uri;
    return send('/library', { uri: t.uri, on: !liked },
                { now: p => { if (same) p.liked = !liked; }, done: liked ? 'Removed from Liked Songs' : 'Added to Liked Songs' });
}
const startsWith = t => p => { p.track = t; p.playing = true; p.progress = 0; p.liked = null; };

// play song i of a view, and keep going down that list
function playFrom(v, i) {
    const t = v.items[i];
    if (!t || t.local) return;
    const body = v.uri && v.what !== 'artist' ? { context: v.uri, uri: t.uri }
        : v.what === 'liked' ? { liked: i }
        : { uris: v.items.slice(i, i + 100).filter(x => !x.local).map(x => x.uri) };
    send('/play', body, { now: startsWith(t) });
}
// the big PLAY / SHUFFLE buttons of a playlist, album, artist or Liked Songs
async function playAll(v, shuffle) {
    if (S.player?.shuffle !== shuffle && !(await control('shuffle', shuffle, p => { p.shuffle = shuffle; }))) return;
    const n = v.total ?? v.count ?? 0;
    const at = shuffle && n ? Math.floor(Math.random() * n) : 0;
    send('/play', v.what === 'liked' ? { liked: at } : { context: v.uri, position: at });
}

// ---------- loading lists ----------
async function load(v, more = false) {
    if (v.what === 'actions') return;
    if (v.what === 'search' && !v.q.trim()) { v.req++; Object.assign(v, { items: [], next: null, loading: false, error: null }); render(); return; }
    const req = ++v.req;              // if you ask for something newer meanwhile, this answer is dropped
    v.loading = true; v.error = null;
    render();
    try {
        const q = new URLSearchParams({ offset: more ? v.next : 0 });
        if (v.id) q.set('id', v.id);
        if (v.what === 'search') { q.set('q', v.q); q.set('type', v.type); }
        const d = await ask(`/list/${v.what}?${q}`);
        if (req !== v.req) return;
        v.items = more ? v.items.concat(d.items) : d.items;
        if (!more) v.page = 0;
        Object.assign(v, { kind: d.kind, next: d.next, total: d.total, hidden: !!d.hidden });
        if (d.head) { v.title = d.head.name; v.sub = d.head.sub; v.art = d.head.art; }
        v.loadedAt = performance.now();
    } catch (e) {
        if (req !== v.req) return;
        v.error = e.message;
    }
    v.loading = false;
    render();
}
function reset(v) { Object.assign(v, { items: [], next: null, total: null, page: 0, loadedAt: 0, error: null, hidden: false }); }

function openTab(name) {
    S.tab = name;
    const v = TABS[name];
    S.stack = [v];
    if (name === 'search') { v.typing = true; document.activeElement?.blur(); }   // take the real keyboard back from a website
    else if (name === 'queue' || performance.now() - v.loadedAt > STALE_MS) load(v);
    render();
}
function push(v) { S.stack.push(v); load(v); render(); }
function back() { if (S.stack.length > 1) S.stack.pop(); render(); }

function openItem(it) {               // a playlist, album or artist
    const v = makeView({ what: it.kind, id: it.id, uri: it.uri, title: it.name, sub: it.sub, art: it.art, count: it.count,
                         segs: it.kind === 'artist' ? [['artist', 'SONGS', 'music'], ['artistalbums', 'ALBUMS', 'disc']] : null });
    push(v);
    ask(`/liked?uri=${encodeURIComponent(it.uri)}`).then(d => { v.saved = d.liked; render(); }, () => {});
}
function openActions(t) {             // the "..." menu of a song
    const v = makeView({ what: 'actions', track: t, title: t.name, sub: t.sub, art: t.artBig || t.art });
    push(v);
    ask(`/liked?uri=${encodeURIComponent(t.uri)}`).then(d => { v.saved = d.liked; render(); }, () => {});
}
const openAddTo = t => push(makeView({ what: 'editable', pick: t, title: 'Add to playlist', sub: t.name, art: t.art }));

// ---------- search ----------
function setQuery(q) {
    const v = TABS.search;
    v.q = q.slice(0, 100);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { reset(v); load(v); }, SEARCH_WAIT_MS);
    render();
}
function typeKey(k) {
    const v = TABS.search;
    if (k === 'back') setQuery(v.q.slice(0, -1));
    else if (k === 'clear') setQuery('');
    else if (k === '123') S.symbols = !S.symbols;
    else if (k === 'go') { v.typing = false; if (!v.items.length && !v.loading) { clearTimeout(searchTimer); load(v); } }
    else setQuery(v.q + k);
    render();
}
// a real keyboard works too, while the search box is open and this page is on screen
addEventListener('keydown', e => {
    if (!page || !onScreen() || view() !== TABS.search || !TABS.search.typing) return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.key === '`' || e.target.matches?.('input, textarea')) return;
    const k = e.key === 'Backspace' ? 'back' : e.key === 'Enter' ? 'go' : e.key.length === 1 ? e.key : null;
    if (!k) return;
    e.preventDefault();
    if (k.length === 1) setQuery(TABS.search.q + k); else typeKey(k);
});

// ---------- drawing helpers ----------
const icon = name => `<i class="ti ti-${name}"></i>`;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const time = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const btn = (cls, act, ic, label = '', { hit = label || act, off = false, data = '' } = {}) =>
    `<button class="w-btn ${cls}" data-hit="${esc(hit.toLowerCase())}" data-act="${act}" ${data}${off ? ' disabled' : ''}>${icon(ic)}${label ? `<span>${label}</span>` : ''}</button>`;
const cover = (url, ic) => url ? `<img src="${esc(url)}" alt="" draggable="false">` : `<span class="sp-noart">${icon(ic)}</span>`;
const KIND_ICON = { playlist: 'playlist', album: 'disc', artist: 'user', device: 'device-speaker', track: 'music' };
const DEVICE_ICON = { Computer: 'device-laptop', Smartphone: 'device-mobile' };
const EQ = '<span class="sp-eq"><i></i><i></i><i></i></span>';

const KEYS = ['qwertyuiop', "asdfghjkl'", 'zxcvbnm'];
const SYMBOLS = ['1234567890', '-&().,!?$#', '/:+*"@%'];
function keyboardHTML() {
    const key = (k, label = esc(k), cls = '') => `<button class="w-btn sp-key ${cls}" data-hit="key ${esc(k)}" data-key="${esc(k)}">${label}</button>`;
    const rows = (S.symbols ? SYMBOLS : KEYS).map(r => [...r].map(k => key(k, esc(k.toUpperCase()))));
    rows[2].unshift(key('123', S.symbols ? 'ABC' : '123', 'wide'));
    rows[2].push(key('back', icon('backspace'), 'wide'));
    rows.push([key('clear', 'CLEAR', 'wide'), key(' ', 'SPACE', 'space'), key('go', `${icon('search')}<span>RESULTS</span>`, 'go w-primary')]);
    return rows.map(r => `<div class="sp-keyrow">${r.join('')}</div>`).join('');
}

const R = 180, C = 2 * Math.PI * R;   // the progress ring (SVG units)

// ---------- the page ----------
const onScreen = () => !!page?.el.closest('.panel')?.classList.contains('active');

export function spotifyPage() {
    const el = document.createElement('div');
    el.className = 'widget w-dark spotify';
    el.innerHTML = `
        <div class="sp-ambient"></div>
        <div class="w-head">
            <div class="w-title">${icon('brand-spotify')}Spotify</div>
            <div class="w-chip sp-chip"></div>
        </div>
        <div class="sp-body">
            <div class="w-card sp-now">
                <div class="sp-stage">
                    <div class="sp-beam"></div>
                    <div class="sp-disc">
                        <div class="sp-orbit"></div>
                        <div class="sp-art"></div>
                        <svg viewBox="0 0 400 400">
                            <circle class="ring-minor" cx="200" cy="200" r="194"/>
                            <circle class="ring-track" cx="200" cy="200" r="${R}"/>
                            <circle class="ring-glow" cx="200" cy="200" r="${R}" stroke-dasharray="${C}" transform="rotate(-90 200 200)"/>
                            <circle class="ring-fill" cx="200" cy="200" r="${R}" stroke-dasharray="${C}" transform="rotate(-90 200 200)"/>
                        </svg>
                    </div>
                </div>
                <div class="sp-title"></div>
                <div class="sp-artist"></div>
                <div class="sp-seek">
                    <span class="sp-t0"></span>
                    <div class="sp-bar" data-hit="seek" data-drag><i></i><b></b></div>
                    <span class="sp-t1"></span>
                </div>
                <div class="sp-controls"></div>
                <div class="sp-extra"></div>
                <div class="sp-vol">${icon('volume')}
                    <div class="sp-bar" data-hit="volume" data-drag><i></i><b></b></div>
                    <span class="sp-volnum"></span>
                </div>
            </div>
            <div class="w-card sp-lib">
                <div class="sp-tabs"></div>
                <div class="sp-head"></div>
                <div class="sp-list"></div>
                <div class="sp-keys"></div>
                <div class="sp-pager"></div>
            </div>
        </div>
        <div class="sp-toast"></div>`;

    const $ = s => el.querySelector(s);
    const chipEl = $('.sp-chip'), artEl = $('.sp-art'), ambientEl = $('.sp-ambient');
    const titleEl = $('.sp-title'), artistEl = $('.sp-artist'), t0 = $('.sp-t0'), t1 = $('.sp-t1');
    const controlsEl = $('.sp-controls'), extraEl = $('.sp-extra'), volRow = $('.sp-vol'), volNum = $('.sp-volnum');
    const seekBar = $('.sp-seek .sp-bar'), volBar = $('.sp-vol .sp-bar');
    const tabsEl = $('.sp-tabs'), headEl = $('.sp-head'), listEl = $('.sp-list'), keysEl = $('.sp-keys'), pagerEl = $('.sp-pager');
    const toastEl = $('.sp-toast'), arcs = el.querySelectorAll('.ring-fill, .ring-glow');

    // only touch the page where something changed (rewriting a button mid-press breaks its look)
    const set = (node, html) => { if (node._html !== html) { node.innerHTML = html; node._html = html; } };
    const text = (node, s) => { if (node.textContent !== s) node.textContent = s; };

    // ---- the two bars you can drag: press anywhere on them, slide, let go ----
    function slider(bar, key, commit) {
        const at = e => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
        bar.addEventListener('pointerdown', e => {
            if (bar.classList.contains('off')) return;
            try { bar.setPointerCapture(e.pointerId); } catch { /* the hand cursor isn't a real pointer: not needed */ }
            S[key] = at(e); paint();
        });
        bar.addEventListener('pointermove', e => { if (S[key] !== null) { S[key] = at(e); paint(); } });
        bar.addEventListener('pointerup', () => { if (S[key] === null) return; const v = S[key]; S[key] = null; commit(v); });
        bar.addEventListener('pointercancel', () => { S[key] = null; paint(); });
    }
    slider(seekBar, 'seekTo', f => {
        const t = track();
        if (t) { const ms = Math.round(f * t.dur); control('seek', ms, p => { p.progress = ms; }); }
    });
    slider(volBar, 'volTo', f => { const v = Math.round(f * 100); control('volume', v, p => { p.volume = v; }); });

    // ---- one click listener for every button (the hand cursor calls .click(), so this covers it too) ----
    const ACTS = {
        play: togglePlay,
        next: () => control('next'),
        prev: () => progress() > 3000 ? control('seek', 0, p => { p.progress = 0; }) : control('previous'),   // like the app: first back to the start
        shuffle: () => { const on = !S.player.shuffle; control('shuffle', on, p => { p.shuffle = on; }); },
        repeat: () => { const to = { off: 'context', context: 'track', track: 'off' }[S.player.repeat] ?? 'off'; control('repeat', to, p => { p.repeat = to; }); },
        like: () => toggleLike(track(), S.player.liked),
        more: () => openActions(track()),
        devices: () => push(makeView({ what: 'devices', title: 'Play on', sub: 'Pick a device' })),
        connect: () => window.open(`${SERVER}/spotify/login`),    // electron-main opens this in your browser
        back,
        edit: () => { TABS.search.typing = true; },
        up: () => { view().page--; },
        down: () => { view().page++; },
        retry: () => load(view()),
        playall: () => playAll(view(), false),
        shuffleall: () => playAll(view(), true),
        save: async () => {
            const v = view(), on = !v.saved;
            v.saved = on;
            if (!await send('/library', { uri: v.uri, on }, { done: on ? 'Saved to your library' : 'Removed from your library' })) v.saved = !on;
            TABS.playlists.loadedAt = TABS.albums.loadedAt = 0;    // reload those tabs next time
        },
        // the "..." menu
        'a-play': () => { const t = view().track; back(); send('/play', { uris: [t.uri] }, { now: startsWith(t) }); },
        'a-queue': () => { const t = view().track; back(); send('/queue', { uri: t.uri }, { done: 'Added to queue' }); },
        'a-like': async () => {
            const v = view(), was = v.saved;
            v.saved = !was;
            if (!await toggleLike(v.track, was)) v.saved = was;
            TABS.liked.loadedAt = 0;
        },
        'a-add': () => openAddTo(view().track),
        'a-artist': () => { const t = view().track; openItem({ kind: 'artist', id: t.artistId, uri: `spotify:artist:${t.artistId}`, name: t.sub.split(', ')[0], sub: 'Artist' }); },
        'a-album': () => { const t = view().track; openItem({ kind: 'album', id: t.albumId, uri: `spotify:album:${t.albumId}`, name: t.album, sub: t.sub, art: t.art }); },
    };
    async function pickTile(it) {
        const v = view();
        if (v.pick) { const t = v.pick; back(); send('/add', { playlist: it.id, uri: t.uri }, { done: `Added to ${it.name}` }); }
        else if (it.kind === 'device') { back(); send('/device', { id: it.id }, { done: `Playing on ${it.name}` }); }
        else openItem(it);
    }
    el.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        const d = b.dataset, v = view();
        if (d.tab) openTab(d.tab);
        else if (d.key) typeKey(d.key);
        else if (d.seg) {
            if (v.what === 'search') v.type = d.seg; else v.what = d.seg;
            reset(v); load(v);
        }
        else if (d.row) playFrom(v, +d.row);
        else if (d.menu) openActions(v.items[+d.menu]);
        else if (d.tile) pickTile(v.items[+d.tile]);
        else ACTS[d.act]?.();
        b.blur();                    // so Space/Enter on a real keyboard don't press it again
        page?.render();
    });
    // a real mouse wheel turns pages
    listEl.addEventListener('wheel', e => {
        const b = pagerEl.querySelector(`[data-act=${e.deltaY > 0 ? 'down' : 'up'}]`);
        if (b && !b.disabled && performance.now() - (listEl._wheel || 0) > 250) { listEl._wheel = performance.now(); b.click(); }
    }, { passive: true });

    // ---- the parts that move all the time: progress and volume ----
    function paint() {
        const t = track(), p = S.player;
        const ms = !t ? 0 : S.seekTo !== null ? S.seekTo * t.dur : progress();
        const f = t?.dur ? ms / t.dur : 0;
        text(t0, time(ms)); text(t1, time(t?.dur ?? 0));
        seekBar.style.setProperty('--f', f.toFixed(4));
        const off = String(C * (1 - f));
        arcs.forEach(a => { a.style.strokeDashoffset = off; });
        const vol = S.volTo !== null ? S.volTo : (p?.volume ?? 0) / 100;
        volBar.style.setProperty('--f', vol.toFixed(3));
        text(volNum, p?.canVolume ? `${Math.round(vol * 100)}%` : '–');
        toastEl.classList.toggle('show', performance.now() < S.toastUntil);
    }

    // ---- left: what's playing ----
    function renderNow() {
        const p = S.player, t = track(), on = !!p?.connected;
        el.dataset.playing = t && p.playing ? 'yes' : 'no';
        set(artEl, cover(t?.artBig || t?.art, 'music'));
        const amb = t?.art ? `url("${encodeURI(t.art)}")` : 'none';     // the tiny cover, stretched huge: a free blur
        if (ambientEl._bg !== amb) { ambientEl.style.backgroundImage = amb; ambientEl._bg = amb; }
        text(titleEl, t ? t.name : on ? 'Nothing playing' : 'Not connected');
        text(artistEl, t ? t.sub : on ? 'Pick something, or press play' : '');
        const o = { off: !on };
        set(controlsEl, btn(`sp-round${p?.shuffle ? ' on' : ''}`, 'shuffle', 'arrows-shuffle', '', o)
            + btn('sp-round', 'prev', 'player-skip-back-filled', '', { ...o, hit: 'previous' })
            + btn('sp-round sp-play w-primary', 'play', p?.playing ? 'player-pause-filled' : 'player-play-filled', '', o)
            + btn('sp-round', 'next', 'player-skip-forward-filled', '', o)
            + btn(`sp-round${p && p.repeat && p.repeat !== 'off' ? ' on' : ''}`, 'repeat', p?.repeat === 'track' ? 'repeat-once' : 'repeat', '', o));
        const noSong = !t || t.local || !p.full;
        set(extraEl, btn(p?.liked ? 'on' : '', 'like', p?.liked ? 'heart-filled' : 'heart', p?.liked ? 'LIKED' : 'LIKE', { off: noSong || p.liked === null })
            + btn('', 'devices', 'devices', 'DEVICE', { off: !p?.full })
            + btn('', 'more', 'dots', 'MORE', { off: noSong }));
        seekBar.classList.toggle('off', !t);
        volBar.classList.toggle('off', !p?.canVolume);
        // data-hit is what the hand cursor grabs: take it off while a bar does nothing
        seekBar.toggleAttribute('data-hit', !!t);
        volBar.toggleAttribute('data-hit', !!p?.canVolume);
        volRow.classList.toggle('off', !p?.canVolume);
        text(chipEl, S.error ? (S.offline ? 'SERVER OFFLINE' : 'PROBLEM') : !p ? 'CONNECTING…' : !on ? 'NOT CONNECTED'
            : p.device ? `${p.playing ? 'PLAYING ON' : 'PAUSED ON'} ${p.device.toUpperCase()}` : 'NO ACTIVE DEVICE');
        el.classList.toggle('offline', !!S.error);
        text(toastEl, S.toast);
    }

    // ---- right ----
    const empty = (ic, msg, extra = '') => `<div class="wx-empty">${icon(ic)}<span>${esc(msg)}</span>${extra}</div>`;
    const clearLib = html => { set(tabsEl, ''); set(headEl, ''); set(keysEl, ''); set(pagerEl, ''); set(listEl, html); };

    function headHTML(v) {
        if (v.what === 'search') {
            const caret = v.typing ? '<i class="sp-caret"></i>' : '';
            const box = `<button class="w-btn sp-query${v.typing ? ' on' : ''}" data-hit="search box" data-act="edit">${icon('search')}
                <span>${v.q ? esc(v.q) : '<em>Songs, artists, albums, playlists</em>'}${caret}</span></button>`;
            return box + (v.typing ? '' : segsHTML(v));
        }
        const canPlay = v.uri || v.what === 'liked';
        const title = v.title ? `<div class="sp-detail">
                ${S.stack.length > 1 ? btn('sp-back', 'back', 'arrow-left') : ''}
                ${v.art ? `<div class="sp-thumb">${cover(v.art, 'music')}</div>` : ''}
                <div class="sp-names"><b>${esc(v.title)}</b><span>${esc(v.what === 'liked' && v.total != null ? `${v.total} songs` : v.sub)}</span></div>
                ${canPlay ? btn('w-primary sp-small', 'playall', 'player-play-filled', 'PLAY')
                    + (v.what.startsWith('artist') ? '' : btn('sp-small', 'shuffleall', 'arrows-shuffle', '', { hit: 'shuffle all' })) : ''}
                ${v.uri && v.saved !== null ? btn(`sp-small${v.saved ? ' on' : ''}`, 'save', v.saved ? 'heart-filled' : 'heart') : ''}
            </div>` : '';
        return title + segsHTML(v);
    }
    const segsHTML = v => !v.segs ? '' : `<div class="sp-segs">${v.segs.map(([id, label, ic]) =>
        `<button class="w-btn${id === (v.what === 'search' ? v.type : v.what) ? ' on' : ''}" data-hit="${label.toLowerCase()}" data-seg="${id}">${icon(ic)}<span>${label}</span></button>`).join('')}</div>`;

    function actionsHTML(v) {
        const t = v.track, big = (act, ic, label, off, on) => btn(`sp-act${on ? ' on' : ''}`, act, ic, label, { off });
        return `<div class="sp-actions">
            ${big('a-play', 'player-play', 'PLAY NOW', t.local)}
            ${big('a-queue', 'list-details', 'ADD TO QUEUE', t.local)}
            ${big('a-like', v.saved ? 'heart-filled' : 'heart', v.saved ? 'LIKED' : 'LIKE', v.saved === null, v.saved)}
            ${big('a-add', 'playlist-add', 'ADD TO PLAYLIST', t.local)}
            ${big('a-artist', 'user', 'GO TO ARTIST', !t.artistId)}
            ${big('a-album', 'disc', 'GO TO ALBUM', !t.albumId)}</div>`;
    }

    const rowHTML = (t, i) => {
        const on = t.uri === track()?.uri;
        return `<div class="sp-row"><button class="w-btn sp-song${on ? ' on' : ''}" data-hit="${esc(t.name)}" data-row="${i}"${t.local ? ' disabled' : ''}>
                <span class="sp-num">${on ? EQ : i + 1}</span>${cover(t.art, 'music')}
                <span class="sp-names"><b>${esc(t.name)}</b><span>${esc(t.sub)}</span></span>
                <span class="sp-dur">${time(t.dur)}</span></button>
            <button class="w-btn sp-dots" data-hit="more: ${esc(t.name)}" data-menu="${i}"${t.local ? ' disabled' : ''}>${icon('dots')}</button></div>`;
    };
    const tileHTML = (it, i) => `<button class="w-btn sp-tile ${it.kind}${it.active ? ' on' : ''}" data-hit="${esc(it.name)}" data-tile="${i}">
            <span class="sp-cover">${cover(it.art, it.kind === 'device' ? DEVICE_ICON[it.sub] || 'device-speaker' : KIND_ICON[it.kind])}</span>
            <b>${esc(it.name)}</b><small>${esc(it.sub)}</small></button>`;

    // how many fit: rows are a fixed height; covers are sized so whole rows of them fill the space
    function measure(v) {
        const w = listEl.clientWidth, h = listEl.clientHeight;
        if (!h) return null;                              // not on screen yet
        if (v.kind === 'tracks') return { per: Math.max(1, Math.floor((h + ROW_GAP) / (ROW_H + ROW_GAP))) };
        const rows = Math.max(1, Math.floor((h + TILE_GAP) / 190));
        const tileH = Math.floor((h - TILE_GAP * (rows - 1)) / rows);
        const cols = Math.max(2, Math.floor((w + TILE_GAP) / (Math.max(90, tileH - TILE_TEXT) + TILE_GAP)));
        return { per: rows * cols, cols, tileH };
    }

    function renderLib() {
        const p = S.player;
        if (!p) return clearLib(S.error ? empty('plug-connected', S.offline ? 'Waiting for the Airboard server…' : S.error)
                                        : empty('loader-2', 'Connecting…'));
        if (!p.connected && !p.setup) return clearLib(empty('plug-connected', 'server/spotify_secrets.json is missing.'));
        if (!p.connected || !p.full) return clearLib(empty('brand-spotify',
            p.connected ? 'Connect again to unlock your playlists, liked songs and search.' : 'Connect your Spotify account.',
            btn('w-primary', 'connect', 'plug-connected', 'CONNECT') + '<small>Opens in your browser. Come back here when it says connected.</small>'));

        const v = view(), typing = v.what === 'search' && v.typing;
        set(tabsEl, TAB_LOOK.map(([id, ic, label]) => `<button class="w-btn${id === S.tab ? ' on' : ''}" data-hit="${label.toLowerCase()}"
            data-tab="${id}">${icon(ic)}<span>${label}</span></button>`).join(''));
        set(headEl, headHTML(v));
        set(keysEl, typing ? keyboardHTML() : '');
        if (v.what === 'actions') { set(pagerEl, ''); set(listEl, actionsHTML(v)); return; }

        // the first load of a view (also the first one after connecting)
        if (!v.loadedAt && !v.loading && !v.error && (v.what !== 'search' || (v.q.trim() && !typing))) { load(v); return; }

        // the pager is drawn first, because it changes how much room the list has
        const hasPager = !typing && (v.items.length > 0);
        pagerEl.hidden = !hasPager;
        const m = measure(v);
        if (!m) return;
        const got = v.items.length;
        v.page = Math.max(0, Math.min(v.page, Math.ceil(got / m.per) - 1 + (v.next !== null ? 1 : 0)));
        const from = v.page * m.per, shown = v.items.slice(from, from + m.per);
        // fetch more before you get there, so the next page is instant
        if (v.next !== null && !v.loading && !v.error && !typing && got < from + 2 * m.per) load(v, true);

        if (hasPager) set(pagerEl, btn('', 'up', 'chevron-left', '', { off: !v.page, hit: 'page back' })
            + `<span>${shown.length ? `${from + 1}–${from + shown.length}${v.total != null ? ` OF ${v.total}` : ''}` : 'LOADING…'}</span>`
            + btn('', 'down', 'chevron-right', '', { off: from + m.per >= got && v.next === null, hit: 'next page' }));

        if (v.error && !shown.length) return set(listEl, empty('x', v.error, btn('', 'retry', 'repeat', 'TRY AGAIN')));
        if (!shown.length) {
            if (v.loading) return set(listEl, empty('loader-2', 'Loading…'));
            if (v.hidden) return set(listEl, empty('playlist', "Spotify doesn't let apps see inside this playlist, but PLAY still works."));
            if (v.what === 'search' && !v.q.trim()) return set(listEl, empty('search', 'Type with the keys below, or a real keyboard.'));
            return set(listEl, empty(v.what === 'devices' ? 'devices' : 'music',
                { devices: 'No devices. Open Spotify on this laptop or your phone.', queue: 'The queue is empty.',
                  search: 'Nothing found.', editable: 'You have no playlists of your own to add to.' }[v.what] ?? 'Nothing here yet.'));
        }
        set(listEl, v.kind === 'tracks'
            ? `<div class="sp-rows">${shown.map((t, i) => rowHTML(t, from + i)).join('')}</div>`
            : `<div class="sp-tiles" style="grid-template-columns:repeat(${m.cols},minmax(0,1fr));grid-auto-rows:${m.tileH}px">${shown.map((t, i) => tileHTML(t, from + i)).join('')}</div>`);
    }

    page = { el, paint, render: () => { renderNow(); renderLib(); paint(); } };
    page.render();
    // how much fits depends on the page's size, known once it's on screen: redraw when it changes
    new ResizeObserver(() => { if (page?.el === el) page.render(); }).observe(listEl);

    nextPoll = 0;
    ticker ??= setInterval(tick, TICK_MS);
    return el;
}

// moves the progress bar and asks Spotify what's playing. Rests while the page is minimized,
// stops when it's closed
function tick() {
    if (!page?.el.isConnected) { clearInterval(ticker); ticker = null; page = null; return; }
    if (!onScreen()) return;
    page.paint();
    if (performance.now() >= nextPoll) poll();
}
