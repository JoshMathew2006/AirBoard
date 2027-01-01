// ---------- holographic bus map ----------
// Draws the Buses widget's map: a dark "projection bed" with faint wireframe streets and
// buildings (OpenStreetMap, from client/map/osm.js), every running route's real road path, and
// every live bus. The selected route lights up (glowing line with data flowing along it, its stops,
// labeled buses); the rest stay dim.
//
// Drawing is a 2D canvas in three layers, so each frame stays cheap:
//   bg      fixed to the screen: glow, dot grid, range rings (redrawn only on resize)
//   static  the map itself: streets, buildings, routes (redrawn only when the view or selection changes)
//   live    every frame: radar sweep, flowing dashes, stop pulse, buses (moving smoothly between updates)
// Glow comes from stacking strokes with "lighter" blending (adds light), never from shadowBlur,
// which is slow. It only animates while the map is on screen.

const K = Math.cos(40.5 * Math.PI / 180);         // squash longitude so the map isn't stretched east-west
const toX = lon => lon * K, toY = lat => -lat;
const GLOW = "40,226,190";
const FLY_MS = 900;                               // how long the camera takes to move to a new view
const MOVE_MS = 1600;                             // how long a bus takes to glide to its new position
const STALE_MS = 3 * 60 * 1000;                   // a bus not heard from for this long is drawn faded
const NEAR_KM = 12;                               // ALL view: routes this close to yours count as "around here"

let osm = null, osmLoading = null;                // the street data, loaded the first time a map opens
function loadOSM() {
    osmLoading ??= import("./map/osm.js").then(m => {
        // unpack each shape (first point, then changes) into flat world-coordinate arrays
        const unpack = shapes => shapes.map(s => {
            const out = new Float32Array(s.length);
            let lat = 0, lon = 0;
            for (let i = 0; i < s.length; i += 2) {
                lat += s[i]; lon += s[i + 1];
                out[i] = toX(lon / 1e5); out[i + 1] = toY(lat / 1e5);
            }
            return out;
        });
        osm = m.default.map(r => ({
            box: [toX(r.bbox[1]), toY(r.bbox[2]), toX(r.bbox[3]), toY(r.bbox[0])],   // x0, y0, x1, y1
            major: unpack(r.major), minor: unpack(r.minor), buildings: unpack(r.buildings),
        }));
    }).catch(e => console.warn("bus map: no street data", e));
    return osmLoading;
}

// route colors are picked for white paper; on the dark bed, lift dark ones (All Campus is black)
function holoRGB(hex) {
    let c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const L = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
    const mix = Math.max(0, (0.55 - L) / 0.55);
    c = c.map((v, i) => Math.round(v * (1 - mix) + [110, 230, 255][i] * mix));   // toward ice cyan
    return c.join(",");
}
const ease = t => t < 0 ? 0 : t > 1 ? 1 : 1 - Math.pow(1 - t, 3);

export function createBusMap(host) {
    host.innerHTML = `
        <div class="hm-stage"><canvas class="hm-canvas"></canvas></div>
        <div class="hm-scan"></div>
        <div class="hm-hud">
            <div class="hm-tl"><b>TRANSIT GRID</b><span class="hm-coord"></span></div>
            <div class="hm-tr"><span class="hm-units"></span></div>
            <div class="hm-bl"></div>
            <div class="hm-fit"></div>
            <div class="hm-br"><div class="hm-scale"><i></i><span></span></div><small>© OpenStreetMap contributors</small></div>
        </div>`;
    const canvas = host.querySelector('canvas'), ctx = canvas.getContext('2d');
    const bg = document.createElement('canvas'), bgx = bg.getContext('2d');
    const st = document.createElement('canvas'), stx = st.getContext('2d');
    const coordEl = host.querySelector('.hm-coord'), unitsEl = host.querySelector('.hm-units');
    const scaleEl = host.querySelector('.hm-scale'), blEl = host.querySelector('.hm-bl');
    let W = 0, H = 0;

    let model = null;                       // what buses.js last gave us
    let view = null, from = null, target = null, flyAt = 0;   // camera: {x, y, s} (s = pixels per world unit)
    let staticKey = '', staticView = null;  // what the static layer was drawn for
    const buses = new Map();                // vehicle id -> {x, y, fx, fy, tx, ty, movedAt, bearing, trail}
    let raf = 0, alive = true;

    // ---------- camera ----------
    const sx = (x, v = view) => (x - v.x) * v.s + W / 2;
    const sy = (y, v = view) => (y - v.y) * v.s + H / 2;
    function fitView() {
        // ROUTE: just the selected route. ALL: every route near it (within NEAR_KM), so the campus
        // fills the map; buses on far-away routes (Newark from New Brunswick) show as edge arrows
        const sel = model.routes.find(r => r.id === model.selRoute);
        const center = r => { const s = r.stops[0]; return s ? [s.lat, s.lon] : null; };
        const home = sel ? center(sel) : [40.5, -74.45];
        const near = r => { const c = center(r); return c && home && Math.hypot(c[0] - home[0], (c[1] - home[1]) * K) * 111.32 < NEAR_KM; };
        const shown = model.fitAll ? model.routes.filter(near) : sel ? [sel] : model.routes.filter(near);
        const ids = new Set(shown.map(r => r.id));
        const pts = [];
        const add = (lat, lon) => pts.push([toX(lon), toY(lat)]);
        for (const r of shown) {
            for (const p of r.paths) for (const [lat, lon] of p) add(lat, lon);
            for (const s of r.stops) add(s.lat, s.lon);
        }
        for (const v of model.vehicles) if (ids.has(v.routeId)) add(v.lat, v.lon);
        if (!pts.length) return view || { x: toX(-74.45), y: toY(40.5), s: 9000 };
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        const dx = Math.max(x1 - x0, 0.004), dy = Math.max(y1 - y0, 0.004);
        // frame it in the clear part of the map: below the faded horizon at the top (~18%) and the
        // HUD rows at the bottom, so its center sits a little below the middle
        const s = Math.min(W * 0.84 / dx, H * 0.66 / dy);
        return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - (H * 0.06) / s, s };
    }
    function flyTo(v) {
        if (!view) { view = v; return; }
        from = { ...view }; target = v; flyAt = performance.now();
    }

    // ---------- layers ----------
    function resize() {
        const stage = host.querySelector('.hm-stage');      // its own size, not the tilted on-screen size
        const w = stage.clientWidth, h = stage.clientHeight;
        if (!w || !h || (w === W && h === H)) return;
        W = canvas.width = bg.width = st.width = w;
        H = canvas.height = bg.height = st.height = h;
        drawBG();
        if (model) { view = fitView(); target = null; }
        staticKey = '';
    }
    function drawBG() {
        const g = bgx.createRadialGradient(W / 2, H * 0.55, 0, W / 2, H * 0.55, Math.max(W, H) * 0.75);
        g.addColorStop(0, '#0b3a3a'); g.addColorStop(0.55, '#062526'); g.addColorStop(1, '#021213');
        bgx.fillStyle = g; bgx.fillRect(0, 0, W, H);
        bgx.fillStyle = `rgba(${GLOW},.10)`;                       // dot grid
        for (let y = 16; y < H; y += 32) for (let x = 16; x < W; x += 32) bgx.fillRect(x, y, 1.5, 1.5);
        bgx.strokeStyle = `rgba(${GLOW},.07)`; bgx.lineWidth = 1;   // range rings + crosshair
        const cx = W / 2, cy = H / 2, R = Math.hypot(W, H) / 2;
        for (let r = 140; r < R; r += 140) { bgx.beginPath(); bgx.arc(cx, cy, r, 0, Math.PI * 2); bgx.stroke(); }
        bgx.beginPath(); bgx.moveTo(0, cy); bgx.lineTo(W, cy); bgx.moveTo(cx, 0); bgx.lineTo(cx, H); bgx.stroke();
        bgx.strokeStyle = `rgba(${GLOW},.22)`;                      // compass ticks on the inner ring
        for (let a = 0; a < 360; a += 10) {
            const t = a * Math.PI / 180, r0 = 140, r1 = a % 90 ? 146 : 154;
            bgx.beginPath(); bgx.moveTo(cx + Math.sin(t) * r0, cy - Math.cos(t) * r0);
            bgx.lineTo(cx + Math.sin(t) * r1, cy - Math.cos(t) * r1); bgx.stroke();
        }
    }
    // a list of world-coordinate shapes as one canvas path, skipping any far outside the screen
    function shapesPath(c, shapes, v, closed) {
        c.beginPath();
        const m = 40, x0 = v.x - (W / 2 + m) / v.s, x1 = v.x + (W / 2 + m) / v.s;
        const y0 = v.y - (H / 2 + m) / v.s, y1 = v.y + (H / 2 + m) / v.s;
        for (const s of shapes) {
            const fx = s[0], fy = s[1];
            if ((fx < x0 || fx > x1 || fy < y0 || fy > y1) && (s[s.length - 2] < x0 || s[s.length - 2] > x1 ||
                s[s.length - 1] < y0 || s[s.length - 1] > y1)) continue;   // both ends off screen: skip (roughly)
            c.moveTo(sx(fx, v), sy(fy, v));
            for (let i = 2; i < s.length; i += 2) c.lineTo(sx(s[i], v), sy(s[i + 1], v));
            if (closed) c.closePath();
        }
    }
    function routePath(c, r, v) {
        c.beginPath();
        for (const p of r.paths) p.forEach(([lat, lon], i) => {
            const x = sx(toX(lon), v), y = sy(toY(lat), v);
            i ? c.lineTo(x, y) : c.moveTo(x, y);
        });
    }
    function drawStatic(c, v, lite) {
        c.clearRect(0, 0, W, H);
        c.lineJoin = c.lineCap = 'round';
        const zoom = v.s / 9000;                        // ~1 at campus scale
        if (osm) for (const r of osm) {
            const vx0 = v.x - W / 2 / v.s, vx1 = v.x + W / 2 / v.s, vy0 = v.y - H / 2 / v.s, vy1 = v.y + H / 2 / v.s;
            if (r.box[2] < vx0 || r.box[0] > vx1 || r.box[3] < vy0 || r.box[1] > vy1) continue;   // region off screen
            if (!lite && zoom > 0.35) {
                shapesPath(c, r.buildings, v, true);
                c.fillStyle = `rgba(${GLOW},.05)`; c.fill();
                c.strokeStyle = `rgba(${GLOW},.16)`; c.lineWidth = 0.7; c.stroke();
            }
            if (!lite && zoom > 0.2) {
                shapesPath(c, r.minor, v, false);
                c.strokeStyle = `rgba(${GLOW},.13)`; c.lineWidth = 1; c.stroke();
            }
            shapesPath(c, r.major, v, false);
            c.strokeStyle = `rgba(${GLOW},.28)`; c.lineWidth = 1.6; c.stroke();
        }
        // routes: the others dim, the selected one bright (three strokes stacked = a glow)
        c.globalCompositeOperation = 'lighter';
        for (const r of model.routes) if (r.id !== model.selRoute) {
            routePath(c, r, v);
            c.strokeStyle = `rgba(${r.rgb},.30)`; c.lineWidth = 2; c.stroke();
        }
        const sel = model.routes.find(r => r.id === model.selRoute);
        if (sel) {
            routePath(c, sel, v);
            c.strokeStyle = `rgba(${sel.rgb},.10)`; c.lineWidth = 16; c.stroke();
            c.strokeStyle = `rgba(${sel.rgb},.28)`; c.lineWidth = 7; c.stroke();
            c.strokeStyle = `rgba(${sel.rgb},.95)`; c.lineWidth = 2.6; c.stroke();
            // its stops: small diamonds
            for (const s of sel.stops) {
                const x = sx(toX(s.lon), v), y = sy(toY(s.lat), v);
                c.beginPath(); c.moveTo(x, y - 6); c.lineTo(x + 6, y); c.lineTo(x, y + 6); c.lineTo(x - 6, y); c.closePath();
                c.fillStyle = 'rgba(2,18,19,.9)'; c.globalCompositeOperation = 'source-over'; c.fill();
                c.globalCompositeOperation = 'lighter';
                c.strokeStyle = `rgba(${sel.rgb},.9)`; c.lineWidth = 1.6; c.stroke();
            }
        }
        c.globalCompositeOperation = 'source-over';
    }

    // ---------- every frame ----------
    function frame(now) {
        raf = 0;
        if (!alive || !visible()) return;               // stops when hidden; the watcher below restarts it
        resize();
        if (!W || !model) { raf = requestAnimationFrame(frame); return; }
        // camera
        let flying = false;
        if (target) {
            const t = ease((now - flyAt) / FLY_MS);
            // zoom on a log scale, so zooming out and in feel the same speed
            view = { x: from.x + (target.x - from.x) * t, y: from.y + (target.y - from.y) * t,
                     s: Math.exp(Math.log(from.s) + (Math.log(target.s) - Math.log(from.s)) * t) };
            if (t >= 1) target = null; else flying = true;
        }
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(bg, 0, 0);
        if (flying) drawStatic(ctx, view, true);        // moving: draw a lighter map straight to the screen
        else {
            const key = `${staticKey}|${W}x${H}|${view.x},${view.y},${view.s}|${!!osm}`;
            if (key !== staticView) { drawStatic(stx, view, false); staticView = key; }
            ctx.drawImage(st, 0, 0);
        }
        const t = now / 1000;
        ctx.globalCompositeOperation = 'lighter';
        // radar sweep around the center
        const sweep = ctx.createConicGradient(t * 0.7, W / 2, H / 2);
        sweep.addColorStop(0, `rgba(${GLOW},.16)`); sweep.addColorStop(0.07, `rgba(${GLOW},0)`);
        sweep.addColorStop(1, `rgba(${GLOW},0)`);
        ctx.fillStyle = sweep; ctx.fillRect(0, 0, W, H);

        const sel = model.routes.find(r => r.id === model.selRoute);
        if (sel) {
            // data flowing along the selected route
            routePath(ctx, sel, view);
            ctx.setLineDash([3, 22]); ctx.lineDashOffset = -t * 60;
            ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.stroke();
            ctx.setLineDash([]);
        }
        // the selected stop: pulsing rings and a callout
        const stop = model.selStop && (sel?.stops.find(s => s.name === model.selStop)
                                       || model.routes.flatMap(r => r.stops).find(s => s.name === model.selStop));
        if (stop) {
            const x = sx(toX(stop.lon)), y = sy(toY(stop.lat));
            for (let k = 0; k < 2; k++) {
                const p = (t * 0.6 + k / 2) % 1;
                ctx.beginPath(); ctx.arc(x, y, 8 + p * 34, 0, Math.PI * 2);
                ctx.strokeStyle = `rgba(255,190,60,${(1 - p) * 0.8})`; ctx.lineWidth = 2; ctx.stroke();
            }
            ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,200,80,.95)'; ctx.fill();
            callout(x, y, 'STOP', model.selStop, '255,190,60', -1);
        }
        // buses
        for (const v of model.vehicles) {
            const b = buses.get(v.id);
            if (!b) continue;
            const m = ease((now - b.movedAt) / MOVE_MS);
            const x = sx(b.fx + (b.tx - b.fx) * m), y = sy(b.fy + (b.ty - b.fy) * m);
            const r = model.routes.find(q => q.id === v.routeId);
            const rgb = r?.rgb ?? GLOW, on = !sel || v.routeId === sel.id, stale = Date.now() - v.when > STALE_MS;
            const a = (on ? 1 : 0.5) * (stale ? 0.45 : 1);
            // trail: where it has been
            if (b.trail.length > 1) {
                ctx.beginPath();
                b.trail.forEach(([tx, ty], i) => i ? ctx.lineTo(sx(tx), sy(ty)) : ctx.moveTo(sx(tx), sy(ty)));
                ctx.lineTo(x, y);
                ctx.strokeStyle = `rgba(${rgb},${0.35 * a})`; ctx.lineWidth = on ? 3 : 2; ctx.stroke();
            }
            if (on && !stale) for (let k = 0; k < 2; k++) {     // sonar ping
                const p = (t * 0.5 + k / 2 + (v.id.charCodeAt(0) % 10) / 10) % 1;
                ctx.beginPath(); ctx.arc(x, y, 10 + p * 30, 0, Math.PI * 2);
                ctx.strokeStyle = `rgba(${rgb},${(1 - p) * 0.7})`; ctx.lineWidth = 1.6; ctx.stroke();
            }
            if (x < 0 || y < 0 || x > W || y > H) { edgeArrow(x, y, rgb, r?.short ?? 'BUS', stale ? 0.5 : 1); continue; }
            const size = on ? 13 : 8;
            ctx.save(); ctx.translate(x, y); ctx.rotate((v.bearing || 0) * Math.PI / 180);
            ctx.beginPath(); ctx.moveTo(0, -size * 1.25); ctx.lineTo(size * 0.85, size * 0.85);
            ctx.lineTo(0, size * 0.35); ctx.lineTo(-size * 0.85, size * 0.85); ctx.closePath();
            ctx.fillStyle = `rgba(${rgb},${0.35 * a})`; ctx.fill();
            ctx.strokeStyle = `rgba(${rgb},${a})`; ctx.lineWidth = 2; ctx.stroke();
            ctx.restore();
            ctx.beginPath(); ctx.arc(x, y, on ? 3.2 : 2, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.fill();
            if (on) callout(x, y, r?.short ?? 'BUS', `#${v.name}${v.occ != null ? `  ${v.occ}%` : ''}`, rgb, 1);
        }
        ctx.globalCompositeOperation = 'source-over';
        raf = requestAnimationFrame(frame);
    }
    // a bus off the edge of the map: an arrow on the border pointing at it, with its route
    function edgeArrow(x, y, rgb, tag, a) {
        // keep it in the clear part of the map: below the faded top, above the bottom HUD rows
        const l = 40, r = W - 40, t = H * 0.4, b = H - 120;     // (top: below the next-buses panel)
        const cx = (l + r) / 2, cy = (t + b) / 2, dx = x - cx, dy = y - cy;
        const k = Math.min((r - l) / 2 / Math.abs(dx || 1e-6), (b - t) / 2 / Math.abs(dy || 1e-6));
        const ex = cx + dx * k, ey = cy + dy * k, ang = Math.atan2(dy, dx);
        ctx.save(); ctx.translate(ex, ey); ctx.rotate(ang);
        ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-6, -9); ctx.lineTo(-2, 0); ctx.lineTo(-6, 9); ctx.closePath();
        ctx.fillStyle = `rgba(${rgb},${0.5 * a})`; ctx.fill();
        ctx.strokeStyle = `rgba(${rgb},${a})`; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.restore();
        const km = Math.hypot(dx, dy) / view.s * 111.32;
        ctx.font = '600 11px Orbitron, system-ui, sans-serif';
        ctx.fillStyle = `rgba(${rgb},${a})`;
        ctx.textAlign = ex > cx ? 'right' : 'left';
        ctx.fillText(`${tag} ${km.toFixed(km < 10 ? 1 : 0)}KM`, ex - Math.cos(ang) * 22, ey - Math.sin(ang) * 22 + 4);
        ctx.textAlign = 'left';
    }
    // a holo label: angled leader line out to a bracketed tag
    function callout(x, y, tag, text, rgb, dir) {
        ctx.font = '500 12px system-ui, sans-serif';
        const w = 16 + ctx.measureText(text).width;
        ctx.font = '600 12px Orbitron, system-ui, sans-serif';
        const tw = ctx.measureText(tag).width, total = tw + w + 26;
        if (dir < 0 && x - 26 - total < 8) dir = 1;              // would run off the left edge: flip
        else if (dir > 0 && x + 26 + total > W - 8) dir = -1;    // or off the right edge
        const lx = x + 26 * dir, ly = y - 30, tx = dir > 0 ? lx : lx - total;
        ctx.beginPath(); ctx.moveTo(x + 8 * dir, y - 8); ctx.lineTo(lx, ly);
        ctx.lineTo(dir > 0 ? tx : tx + tw + w + 26, ly);
        ctx.strokeStyle = `rgba(${rgb},.8)`; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = 'rgba(2,20,21,.82)'; ctx.fillRect(tx, ly - 24, tw + w + 26, 22);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `rgba(${rgb},.28)`; ctx.fillRect(tx, ly - 24, tw + 14, 22);
        ctx.strokeStyle = `rgba(${rgb},.9)`; ctx.strokeRect(tx + .5, ly - 23.5, tw + w + 25, 21);
        ctx.fillStyle = '#fff'; ctx.fillText(tag, tx + 7, ly - 8.5);
        ctx.font = '500 12px system-ui, sans-serif';
        ctx.fillStyle = `rgba(${rgb},1)`; ctx.fillText(text, tx + tw + 20, ly - 8.5);
    }

    // ---------- visible? (on screen, its page shown, not minimized) ----------
    const visible = () => {
        if (!host.isConnected || !host.offsetParent) return false;
        const panel = host.closest('.panel');
        return !panel || (panel.classList.contains('active') && !panel.classList.contains('minimized'));
    };
    const start = () => { if (!raf && alive && visible()) raf = requestAnimationFrame(frame); };
    const watcher = setInterval(() => {
        if (!host.isConnected && host._seen) return destroy();
        if (host.isConnected) host._seen = true;
        start();
    }, 400);
    function destroy() { alive = false; clearInterval(watcher); if (raf) cancelAnimationFrame(raf); raf = 0; }

    // ---------- new data from buses.js ----------
    function update(m) {
        const first = !model;
        const prevSel = `${model?.selRoute}|${model?.fitAll}`, prevRoutes = model?.routes.map(r => r.id + r.paths.length).join();
        model = m;
        for (const r of m.routes) r.rgb = holoRGB(r.color);
        resize();
        // buses glide from where they're drawn now to their new position
        const now = performance.now(), seen = new Set();
        for (const v of m.vehicles) {
            seen.add(v.id);
            const x = toX(v.lon), y = toY(v.lat);
            const b = buses.get(v.id);
            if (!b) { buses.set(v.id, { fx: x, fy: y, tx: x, ty: y, movedAt: now, trail: [] }); continue; }
            if (b.tx === x && b.ty === y) continue;
            const k = ease((now - b.movedAt) / MOVE_MS);
            b.fx += (b.tx - b.fx) * k; b.fy += (b.ty - b.fy) * k;
            b.trail.push([b.tx, b.ty]); if (b.trail.length > 8) b.trail.shift();
            b.tx = x; b.ty = y; b.movedAt = now;
        }
        for (const id of buses.keys()) if (!seen.has(id)) buses.delete(id);
        // a new selection (or the routes' paths arriving) re-frames the camera
        const routesKey = m.routes.map(r => r.id + r.paths.length).join();
        if (W && (first || prevSel !== `${m.selRoute}|${m.fitAll}` || prevRoutes !== routesKey)) flyTo(fitView());
        staticKey = `${m.selRoute}|${routesKey}`;
        // HUD text
        const live = m.vehicles.filter(v => Date.now() - v.when < STALE_MS).length;
        unitsEl.innerHTML = `<b>${String(live).padStart(2, '0')}</b> UNITS TRACKED`;
        if (view) coordEl.textContent = `${(-view.y).toFixed(4)}°N  ${(-view.x / K).toFixed(4)}°W`;
        const sel = m.routes.find(r => r.id === m.selRoute);
        const nSel = sel ? m.vehicles.filter(v => v.routeId === sel.id).length : 0;
        blEl.innerHTML = sel ? `<span class="hm-swatch" style="--rc:rgb(${sel.rgb})"></span><b>${esc(sel.name)}</b>
            <small>${nSel} BUS${nSel === 1 ? '' : 'ES'} OUT</small>` : '';
        if (view) {                                         // scale bar: a round distance about 120 px long
            const mPerPx = 111320 / view.s;
            const nice = [50, 100, 200, 250, 500, 1000, 2000, 5000, 10000].find(d => d / mPerPx > 90) ?? 10000;
            scaleEl.querySelector('i').style.width = `${Math.round(nice / mPerPx)}px`;
            scaleEl.querySelector('span').textContent = nice >= 1000 ? `${nice / 1000} KM` : `${nice} M`;
        }
        start();
    }
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    loadOSM().then(() => { staticView = null; start(); });
    return { update, destroy, fitEl: host.querySelector('.hm-fit') };
}
