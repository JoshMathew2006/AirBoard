import { createBusMap } from "./busmap.js";

// ---------- Rutgers Buses widget ----------
// Live arrivals from TripShot, the system behind the Rutgers bus app (rutgers.tripshot.com).
// It's the same public feed the Rutgers TripShot website reads; no key, no login.
//   /v1/p/route                       every route (name, short name, color)
//   /v2/p/shared/route/<id>/live      that route's buses today: where each one is, and when it
//                                     is expected at each stop still ahead of it
//   /v1/navigation/<id>               the roads a route drives (fetched once per path, for the map)
// TripShot doesn't mark its feed readable by other websites (no CORS header), but Electron lets
// a local file:// page like the mirror read it anyway, so no server or proxy is needed. The CSP
// in mirror.html lists the host.
//
// How it's used: pick a route on the left, then a stop on that route. The right side shows the
// next buses at that stop, from every route that stops there, as a list or as a holographic map
// of every running bus (busmap.js) with your route and stop lit up. Your last few stops stay as
// quick buttons. Like Weather, the data lives at module level (a static field in Java), so it keeps
// updating while the page is minimized.

const API = "https://rutgers.tripshot.com";
const POLL_MS = 20 * 1000;            // live arrivals: every 20 s
const SCAN_MS = 3 * 60 * 1000;        // which routes run today: re-checked every 3 min
// the stop list and arrival list show as many rows as fit on screen (measured), at most these
const MAX_STOPS_PER_PAGE = 6;
const MAX_ARRIVALS = 6;
const MAX_RECENT = 4;
const SOON_MIN = 3;                   // arrivals this close glow amber: "go now"

// ---------- state (module level) ----------
const B = {
    routes: [],          // [{id, name, short, color}] every route TripShot knows
    active: new Set(),   // ids of routes that have buses today
    live: new Map(),     // route id -> its parsed live data (see parseLive)
    fetchedAt: 0, loading: false, error: null,
    route: null,         // the route picked on the left (whose stops are listed)
    stop: localStorage.getItem('buses.stop'),                        // the stop shown on the right (its name)
    recent: (() => { try { return JSON.parse(localStorage.getItem('buses.recent')) || []; } catch { return []; } })(),
    page: 0,             // which page of the stop list
    view: localStorage.getItem('buses.view') === 'map' ? 'map' : 'list',   // the right side: list or map
    fitAll: false,       // map: frame every route (true) or just the selected one
    paths: new Map(),    // navigation id -> the road path [[lat, lon], ...] (never changes, so fetched once)
};
const pathLoading = new Set();
let render = null;       // redraws the Buses page, if one exists
let timer = null, lastScan = 0;

const getJSON = async path => {
    const r = await fetch(API + path, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
};
const safeColor = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : '#0c9680';

// one route's live data -> {
//   stops: [names in route order], stopPos: {name: {lat, lon}},
//   arrivals: [{stop, at, live, bus, occ, late}], vehicles: [{id, name, lat, lon, bearing, when, occ}],
//   navIds: [ids of the road paths its trips drive] }
function parseLive(json) {
    const d = json?.InternalRouteLiveData;
    if (!d) return null;
    const stops = [], stopPos = {}, arrivals = [], vehicles = [], navIds = [];
    const addRide = (ride, vehicle, status) => {
        const names = {};
        for (const v of ride.vias || []) {
            const s = v.ViaStop?.stop;
            if (!s) continue;
            names[s.stopId] = s.name;
            if (!stops.includes(s.name)) stops.push(s.name);
            if (s.location) stopPos[s.name] ??= { lat: s.location.lt, lon: s.location.lg };
        }
        const nav = ride.effectiveNavigationId || ride.navigationId;
        if (nav && !navIds.includes(nav)) navIds.push(nav);
        if (vehicle && status?.location) vehicles.push({
            id: vehicle.vehicleId, name: vehicle.name || '', lat: status.location.lt, lon: status.location.lg,
            bearing: status.bearing ?? 0, when: Date.parse(status.when) || 0, occ: status.occupancyPercentage ?? null,
        });
        const scheduled = !vehicle;
        if (scheduled && !('Scheduled' in (ride.state || {}))) return;   // finished or cancelled: skip
        for (const st of ride.stopStatus || []) {
            const a = st.Awaiting;                    // stops still ahead (not Departed, not Skipped)
            if (!a || !names[a.stopId]) continue;
            arrivals.push({
                stop: names[a.stopId], at: Date.parse(a.expectedArrivalTime), live: !scheduled,
                bus: vehicle?.name || '', occ: status?.occupancyPercentage ?? null,
                late: a.riderStatus === 'Late' || (ride.lateBySec ?? 0) > 300,
            });
        }
    };
    for (const g of [...(d.exactLiveData || []), ...(d.inexactLiveData || [])]) {
        for (const lr of g.liveRides || []) addRide(lr.ride, lr.vehicle, lr.vehicleStatus);
        for (const r of g.nonliveRides || []) addRide(r, null, null);
    }
    return { stops, stopPos, arrivals, vehicles, navIds: navIds.slice(0, 4), buses: vehicles.length };
}

// Google's "encoded polyline" (how TripShot stores road paths) -> [[lat, lon], ...]
function decodePolyline(str) {
    const out = [];
    let i = 0, lat = 0, lon = 0;
    const next = () => {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32 && i < str.length);
        return res & 1 ? ~(res >> 1) : res >> 1;
    };
    while (i < str.length) { lat += next(); lon += next(); out.push([lat / 1e5, lon / 1e5]); }
    return out;
}
// fetch the road paths the map doesn't have yet (each is fetched once, then kept)
function loadPaths() {
    for (const p of B.live.values()) for (const id of p.navIds) {
        if (B.paths.has(id) || pathLoading.has(id)) continue;
        pathLoading.add(id);
        getJSON(`/v1/navigation/${id}`).then(n => {
            const pts = [];
            for (const leg of n.legs || []) for (const step of leg.steps || []) {
                if (step.polyline) pts.push(...decodePolyline(step.polyline));
            }
            B.paths.set(id, pts);
            render?.();
        }).catch(e => console.warn("buses: path", e)).finally(() => pathLoading.delete(id));
    }
}

async function poll() {
    if (B.loading) return;
    B.loading = true; render?.();
    try {
        if (!B.routes.length) {
            B.routes = (await getJSON('/v1/p/route')).map(r => ({
                id: r.routeId, name: r.publicName || r.name, short: r.shortName || r.publicName, color: safeColor(r.color),
            }));
        }
        // every few minutes ask every route (an empty answer is tiny); in between, only the ones running today
        const full = Date.now() - lastScan > SCAN_MS;
        const ids = full ? B.routes.map(r => r.id) : [...B.active];
        const results = await Promise.allSettled(ids.map(id => getJSON(`/v2/p/shared/route/${id}/live`)));
        let ok = 0;
        results.forEach((res, i) => {
            if (res.status !== 'fulfilled') return;
            ok++;
            const p = parseLive(res.value);
            if (p && p.stops.length) { B.live.set(ids[i], p); B.active.add(ids[i]); }
            else { B.live.delete(ids[i]); B.active.delete(ids[i]); }
        });
        if (ids.length && !ok) throw new Error("no answer from TripShot");
        if (full) lastScan = Date.now();
        B.fetchedAt = Date.now();
        B.error = null;
        if (!B.route || !B.active.has(B.route)) B.route = pickRoute();
        loadPaths();
    } catch (e) {
        B.error = e.message || "failed";
        console.warn("buses:", e);
    }
    B.loading = false;
    render?.();
}

// polls only while a Buses page exists (open or minimized); stops when it's closed
function startPolling() {
    if (!timer) timer = setInterval(() => { if (render) poll(); else { clearInterval(timer); timer = null; } }, POLL_MS);
    if (Date.now() - B.fetchedAt > POLL_MS / 2) poll();
}

// ---------- reading the data ----------
const routeOf = id => B.routes.find(r => r.id === id);
const activeRoutes = () => B.routes.filter(r => B.active.has(r.id));
// the route to show first: one that stops at your stop, else the one with the most buses out
function pickRoute() {
    const act = activeRoutes();
    return (act.find(r => B.live.get(r.id).stops.includes(B.stop))
         || act.sort((a, b) => B.live.get(b.id).buses - B.live.get(a.id).buses)[0])?.id ?? null;
}
// the next buses at a stop, from every route, soonest first
function arrivalsAt(stop, now, max) {
    const out = [];
    for (const [id, p] of B.live) {
        const r = routeOf(id);
        for (const a of p.arrivals) if (a.stop === stop && a.at > now - 60000) out.push({ ...a, route: r });
    }
    out.sort((a, b) => a.at - b.at);
    return out.slice(0, max);
}
const routesAt = stop => activeRoutes().filter(r => B.live.get(r.id).stops.includes(stop));

function chooseStop(name) {
    B.stop = name;
    B.recent = [name, ...B.recent.filter(s => s !== name)].slice(0, MAX_RECENT);
    localStorage.setItem('buses.stop', name);
    localStorage.setItem('buses.recent', JSON.stringify(B.recent));
}

// ---------- formatting ----------
const icon = name => `<i class="ti ti-${name}"></i>`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// a route's colored tag: its short name (LX, EE...), or a bus icon when the "short" name is long
const chip = r => `<span class="bs-route" style="--rc:${r.color}">${r.short.length > 6 ? icon('bus') : esc(r.short)}</span>`;
// how many rows of rowPx (plus gap) fit in a box, leaving reserve px for other things in it
const fit = (node, rowPx, gap, reserve, max) =>
    node.clientHeight ? Math.max(1, Math.min(max, Math.floor((node.clientHeight - reserve + gap) / (rowPx + gap)))) : max;

function arrivalHTML(a, now) {
    const min = Math.max(0, Math.round((a.at - now) / 60000));
    const when = min < 1 ? `<b>NOW</b>` : `<b>${min}</b><small>MIN</small>`;
    const detail = a.live
        ? [icon('broadcast') + 'LIVE', a.bus && `BUS ${esc(a.bus)}`, a.occ != null && `${a.occ}% FULL`, a.late && 'LATE']
        : [icon('clock') + 'SCHEDULED'];
    return `<div class="bs-arr${a.live ? ' live' : ''}${min <= SOON_MIN ? ' soon' : ''}${a.late ? ' late' : ''}">
        ${chip(a.route)}
        <div class="bs-arr-main"><div class="bs-arr-name">${esc(a.route.name)}</div>
            <div class="bs-arr-sub">${detail.filter(Boolean).map(t => `<span>${t}</span>`).join('<i class="bs-dot"></i>')}</div></div>
        <div class="bs-arr-when">${when}<span>${clock(a.at)}</span></div>
    </div>`;
}

// ---------- the page ----------
export function busesPage() {
    const el = document.createElement('div');
    el.className = 'widget buses';
    el.innerHTML = `
        <div class="w-head">
            <div class="w-title">${icon('bus')}Rutgers Buses</div>
            <div class="bs-head-right">
                <div class="bs-views">
                    <button class="w-btn" data-hit="list view" data-view="list">${icon('list')}<span>LIST</span></button>
                    <button class="w-btn" data-hit="map view" data-view="map">${icon('radar-2')}<span>MAP</span></button>
                </div>
                <div class="w-chip bs-chip"></div>
            </div>
        </div>
        <div class="bs-body">
            <div class="w-card bs-pick">
                <div class="w-label"><b>01</b>Route</div>
                <div class="bs-routes"></div>
                <div class="w-label"><b>02</b>Stop</div>
                <div class="bs-stops"></div>
            </div>
            <div class="w-card bs-next">
                <div class="bs-next-head"></div>
                <div class="bs-recent"></div>
                <div class="bs-list"></div>
            </div>
            <div class="bs-mapcard">
                <div class="bs-map"></div>
                <div class="bs-map-next"></div>
            </div>
        </div>`;

    const $ = s => el.querySelector(s);
    const chipEl = $('.bs-chip'), routesEl = $('.bs-routes'), stopsEl = $('.bs-stops');
    const headEl = $('.bs-next-head'), recentEl = $('.bs-recent'), listEl = $('.bs-list');
    const mapNextEl = $('.bs-map-next');
    let map = null;                 // the holographic map, made the first time you switch to it

    // one click listener for every button (the hand cursor calls .click(), so this covers it too)
    el.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        const d = b.dataset;
        if (d.view) { B.view = d.view; localStorage.setItem('buses.view', d.view); }
        else if (d.fit) B.fitAll = d.fit === 'all';
        else if (d.route) { B.route = d.route; B.page = 0; B.fitAll = false; }
        else if (d.stop != null) chooseStop(d.stop);
        else if (d.act === 'up') B.page--;
        else if (d.act === 'down') B.page++;
        else if (d.act === 'refresh') { lastScan = 0; poll(); return; }
        render?.();
    });

    // only rewrite a section when its content changed (rewriting a button mid-press breaks its look)
    const set = (node, html) => { if (node._html !== html) { node.innerHTML = html; node._html = html; } };
    const empty = (ic, msg) => `<div class="wx-empty">${icon(ic)}<span>${msg}</span></div>`;
    render = () => {
        if (!el.isConnected && el._shown) { render = null; return; }   // page was closed: stop
        if (el.isConnected) el._shown = true;
        const now = Date.now();
        const at = B.fetchedAt ? clock(B.fetchedAt) : '';
        const act = activeRoutes();
        const buses = act.reduce((n, r) => n + B.live.get(r.id).buses, 0);
        chipEl.textContent = B.loading && !B.fetchedAt ? 'LOADING…'
            : B.error ? (B.fetchedAt ? `OFFLINE · LAST ${at}` : 'NO CONNECTION')
            : `${buses} BUS${buses === 1 ? '' : 'ES'} LIVE · ${B.loading ? 'UPDATING…' : `UPDATED ${at}`}`;
        el.classList.toggle('offline', !!B.error);
        el.dataset.view = B.view;
        el.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === B.view));
        const mapMode = B.view === 'map';
        if (mapMode && !map) map = createBusMap($('.bs-map'));
        if (map) {
            map.update(mapModel());
            set(map.fitEl, ['route', 'all'].map(f => `<button class="w-btn${(f === 'all') === B.fitAll ? ' on' : ''}"
                data-hit="map ${f}" data-fit="${f}">${icon(f === 'all' ? 'arrows-maximize' : 'focus-2')}<span>${f.toUpperCase()}</span></button>`).join(''));
        }

        const notice = (ic, msg) => {
            set(routesEl, ''); set(stopsEl, ''); set(recentEl, ''); set(headEl, '');
            set(listEl, empty(ic, msg));
            set(mapNextEl, `<div class="hm-note">${icon(ic)}<span>${msg}</span></div>`);
        };
        if (!B.fetchedAt) return notice(B.error ? 'wifi-off' : 'loader-2',
                                        B.error ? `Couldn't reach TripShot (${esc(B.error)}).` : 'Finding buses…');
        if (!act.length) return notice('moon', 'No buses are running right now.');

        // left: routes running today, then the picked route's stops, a page at a time
        set(routesEl, act.map(r => `<button class="w-btn bs-route-btn${r.id === B.route ? ' on' : ''}" style="--rc:${r.color}"
            data-hit="${esc(r.name)}" data-route="${r.id}"><i class="bs-swatch"></i>${esc(r.short)}</button>`).join(''));
        const stops = B.live.get(B.route)?.stops || [];
        const per = fit(stopsEl, 66, 10, 80, MAX_STOPS_PER_PAGE);       // 80 px for the page buttons
        const pages = Math.max(1, Math.ceil(stops.length / per));
        B.page = Math.min(Math.max(0, B.page), pages - 1);
        const shown = stops.slice(B.page * per, (B.page + 1) * per);
        set(stopsEl, `<div class="bs-stop-list">${shown.map(s => `<button class="w-btn bs-stop${s === B.stop ? ' on' : ''}"
                data-hit="${esc(s)}" data-stop="${esc(s)}"><span>${esc(s)}</span></button>`).join('')}</div>
            <div class="bs-pager">
                <button class="w-btn" data-hit="stops up" data-act="up"${B.page ? '' : ' disabled'}>${icon('chevron-up')}</button>
                <span>${B.page + 1} / ${pages}</span>
                <button class="w-btn" data-hit="stops down" data-act="down"${B.page < pages - 1 ? '' : ' disabled'}>${icon('chevron-down')}</button>
            </div>`);

        // right: the next buses at your stop
        set(recentEl, B.recent.length > 1 ? B.recent.map(s => `<button class="w-btn bs-quick${s === B.stop ? ' on' : ''}"
            data-hit="${esc(s)}" data-stop="${esc(s)}">${esc(s)}</button>`).join('') : '');
        if (!B.stop) {
            set(headEl, '');
            set(listEl, empty('map-pin', 'Pick a route, then your stop.'));
            set(mapNextEl, `<div class="hm-note">${icon('map-pin')}<span>Pick a stop to see its next buses.</span></div>`);
            return;
        }
        const here = routesAt(B.stop);
        set(headEl, `<div class="w-label"><b>03</b>Next buses</div>
            <div class="bs-stop-name">${icon('map-pin')}<span>${esc(B.stop)}</span>
                <button class="w-btn" data-hit="refresh" data-act="refresh">${icon('refresh')}</button></div>
            <div class="bs-stop-routes">${here.length ? here.map(chip).join('') : '<small>NO ROUTES STOPPING HERE TODAY</small>'}</div>`);
        const list = arrivalsAt(B.stop, now, fit(listEl, 76, 10, 0, MAX_ARRIVALS));
        set(listEl, list.length ? list.map(a => arrivalHTML(a, now)).join('') : empty('clock-off', 'No more buses at this stop today.'));

        // map: a small holo panel with the next 3 buses at your stop
        const next = arrivalsAt(B.stop, now, 3);
        set(mapNextEl, `<div class="hm-next">
            <div class="hm-next-head">${icon('map-pin')}<span>${esc(B.stop)}</span></div>
            ${next.length ? next.map(a => {
                const min = Math.max(0, Math.round((a.at - now) / 60000));
                return `<div class="hm-next-row${min <= SOON_MIN ? ' soon' : ''}">${chip(a.route)}
                    <span class="hm-next-kind">${a.live ? 'LIVE' : 'SCHED'}</span>
                    <b>${min < 1 ? 'NOW' : `${min}<small>MIN</small>`}</b></div>`;
            }).join('') : '<div class="hm-next-none">NO MORE BUSES TODAY</div>'}
        </div>`);
    };
    // everything the map draws, from the live data
    function mapModel() {
        const act = activeRoutes(), seen = new Set();
        return {
            routes: act.map(r => {
                const p = B.live.get(r.id);
                return { id: r.id, name: r.name, short: r.short, color: r.color,
                         paths: p.navIds.map(id => B.paths.get(id)).filter(x => x?.length),
                         stops: p.stops.filter(n => p.stopPos[n]).map(n => ({ name: n, ...p.stopPos[n] })) };
            }),
            vehicles: act.flatMap(r => B.live.get(r.id).vehicles.map(v => ({ ...v, routeId: r.id })))
                         .filter(v => !seen.has(v.id) && seen.add(v.id)),
            selRoute: B.route, selStop: B.stop, fitAll: B.fitAll,
        };
    }
    render();
    startPolling();
    // how many rows fit depends on the page's size, known once it's on screen: redraw when it changes
    const ro = new ResizeObserver(() => { if (render) render(); });
    ro.observe(listEl); ro.observe(stopsEl);
    return el;
}

// the minutes count down between updates
setInterval(() => render?.(), 15 * 1000);
