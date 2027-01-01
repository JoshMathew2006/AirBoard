// ---------- Weather widget ----------
// Live weather from open-meteo.com (free, no key). The data lives at module level (like a static
// field in Java), so reopening the page shows the last reading instantly, and it refreshes itself
// every 15 minutes in the background. If a refresh fails, the last good reading stays up,
// marked OFFLINE.

const PLACE = { name: "New Brunswick", lat: 40.4862, lon: -74.4518 };
const REFRESH_MS = 15 * 60 * 1000;

const URL = `https://api.open-meteo.com/v1/forecast?latitude=${PLACE.lat}&longitude=${PLACE.lon}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code,is_day" +
    "&hourly=temperature_2m,weather_code,precipitation_probability,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max" +
    "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=7&forecast_hours=24";

// weather codes (WMO) -> words + icon (day, night)
const CODES = {
    0: ["Clear", "sun", "moon-stars"], 1: ["Mostly clear", "sun", "moon-stars"],
    2: ["Partly cloudy", "sun-high", "moon"], 3: ["Overcast", "cloud", "cloud"],
    45: ["Fog", "mist", "mist"], 48: ["Freezing fog", "mist", "mist"],
    51: ["Light drizzle", "cloud-rain", "cloud-rain"], 53: ["Drizzle", "cloud-rain", "cloud-rain"],
    55: ["Heavy drizzle", "cloud-rain", "cloud-rain"], 56: ["Freezing drizzle", "cloud-rain", "cloud-rain"],
    57: ["Freezing drizzle", "cloud-rain", "cloud-rain"],
    61: ["Light rain", "cloud-rain", "cloud-rain"], 63: ["Rain", "cloud-rain", "cloud-rain"],
    65: ["Heavy rain", "cloud-rain", "cloud-rain"], 66: ["Freezing rain", "cloud-rain", "cloud-rain"],
    67: ["Freezing rain", "cloud-rain", "cloud-rain"],
    71: ["Light snow", "cloud-snow", "cloud-snow"], 73: ["Snow", "cloud-snow", "cloud-snow"],
    75: ["Heavy snow", "snowflake", "snowflake"], 77: ["Snow grains", "cloud-snow", "cloud-snow"],
    80: ["Showers", "cloud-rain", "cloud-rain"], 81: ["Showers", "cloud-rain", "cloud-rain"],
    82: ["Heavy showers", "cloud-storm", "cloud-storm"], 85: ["Snow showers", "cloud-snow", "cloud-snow"],
    86: ["Snow showers", "cloud-snow", "cloud-snow"],
    95: ["Thunderstorm", "cloud-bolt", "cloud-bolt"], 96: ["Thunderstorm", "cloud-bolt", "cloud-bolt"],
    99: ["Thunderstorm", "cloud-bolt", "cloud-bolt"],
};
const cond = (code, day = 1) => {
    const c = CODES[code] ?? ["—", "cloud", "cloud"];
    return { text: c[0], icon: day ? c[1] : c[2] };
};

// ---------- state (module level) ----------
const W = { data: null, fetchedAt: 0, loading: false, error: null, unit: 'F', view: 'hourly' };
let render = null;          // redraws the Weather page, if one exists
let timer = null;

async function refresh() {
    if (W.loading) return;
    W.loading = true; render?.();
    try {
        const r = await fetch(URL);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        W.data = await r.json();
        W.fetchedAt = Date.now();
        W.error = null;
    } catch (e) {
        W.error = e.message || "failed";
        console.warn("weather:", e);
    }
    W.loading = false;
    render?.();
}

function startAutoRefresh() {
    if (!timer) timer = setInterval(refresh, REFRESH_MS);
    if (!W.data || Date.now() - W.fetchedAt > REFRESH_MS) refresh();
}

// ---------- formatting ----------
const temp = f => Math.round(W.unit === 'F' ? f : (f - 32) * 5 / 9);
const deg = f => `${temp(f)}°`;
const wind = mph => W.unit === 'F' ? `${Math.round(mph)} MPH` : `${Math.round(mph * 1.609)} KM/H`;
const compass = d => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(d / 45) % 8];
// open-meteo times are local ("2026-12-29T13:00"), so read them as text, not through Date's time zone
const hourLabel = iso => { const h = +iso.slice(11, 13); return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`; };
const clock = iso => { const h = +iso.slice(11, 13), m = iso.slice(14, 16); return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`; };
const dayLabel = (iso, i) => i === 0 ? 'TODAY' : new Date(iso + 'T12:00').toLocaleDateString([], { weekday: 'short' }).toUpperCase();
const icon = name => `<i class="ti ti-${name}"></i>`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- the hourly chart: one teal line (temperature), rain chance as its own bar row ----------
// (two different scales, so two rows, never one chart with two axes)
function hourlyHTML(h) {
    const n = h.time.length;
    const temps = h.temperature_2m.map(temp);
    const lo = Math.min(...temps), hi = Math.max(...temps);
    const span = Math.max(4, hi - lo);
    const xs = temps.map((_, i) => 3 + (i / (n - 1)) * 94);            // % across, with a little margin
    const ys = temps.map(t => 82 - ((t - lo) / span) * 62);            // % down: room above for labels
    const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${ys[i].toFixed(2)}`).join(' ');
    const area = `${line} L${xs[n - 1]},100 L${xs[0]},100 Z`;
    // label only what matters: now, the high, the low. One that would land within 3 hours of
    // another label is skipped, so labels never collide
    const iHi = temps.indexOf(hi), iLo = temps.indexOf(lo);
    const marks = [{ i: 0, tag: 'NOW' }];
    for (const [i, tag] of [[iHi, 'HIGH'], [iLo, 'LOW']]) {
        if (marks.every(mk => Math.abs(mk.i - i) >= 3)) marks.push({ i, tag });
    }
    const rain = h.precipitation_probability.map(v => v ?? 0);
    const rainMax = Math.max(...rain), iRain = rain.indexOf(rainMax);
    return `
        <div class="wx-chart">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                <defs><linearGradient id="wxArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="rgb(40,226,190)" stop-opacity=".32"/>
                    <stop offset="1" stop-color="rgb(40,226,190)" stop-opacity="0"/>
                </linearGradient></defs>
                <path class="wx-area" d="${area}"/>
                <path class="wx-glow" d="${line}"/>
                <path class="wx-line" d="${line}"/>
            </svg>
            ${marks.map(({ i, tag }) => `
                <div class="wx-mark" style="left:${xs[i]}%; top:${ys[i]}%">
                    <span class="wx-mark-val">${temps[i]}°<small>${tag}</small></span>
                </div>`).join('')}
        </div>
        <div class="wx-hours">
            ${h.time.map((t, i) => i % 3 ? '' : `
                <div class="wx-hour" style="left:${xs[i]}%">
                    ${icon(cond(h.weather_code[i], h.is_day[i]).icon)}<span>${i === 0 ? 'NOW' : hourLabel(t)}</span>
                </div>`).join('')}
        </div>
        <div class="wx-rain-head"><span>${icon('umbrella')} CHANCE OF RAIN</span>
            <span>${rainMax >= 10 ? `PEAK ${rainMax}% AT ${hourLabel(h.time[iRain])}` : 'UNDER 10% ALL DAY'}</span></div>
        <div class="wx-rain">
            ${rain.map(v => `<div class="wx-bar" style="height:${Math.max(4, v)}%" title="${v}%"></div>`).join('')}
        </div>`;
}

// ---------- the 7-day list: each day's low-high as a bar on the whole week's scale ----------
function weekHTML(d) {
    const los = d.temperature_2m_min.map(temp), his = d.temperature_2m_max.map(temp);
    const wLo = Math.min(...los), wHi = Math.max(...his), span = Math.max(1, wHi - wLo);
    return `<div class="wx-week">${d.time.map((t, i) => {
        const c = cond(d.weather_code[i]);
        const left = (los[i] - wLo) / span * 100, width = Math.max(3, (his[i] - los[i]) / span * 100);
        const rain = d.precipitation_probability_max[i] ?? 0;
        return `<div class="wx-day">
            <span class="wx-day-name">${dayLabel(t, i)}</span>
            <span class="wx-day-icon">${icon(c.icon)}</span>
            <span class="wx-day-text">${esc(c.text)}</span>
            <span class="wx-day-rain">${rain >= 10 ? `${icon('droplet')}${rain}%` : ''}</span>
            <span class="wx-day-lo">${los[i]}°</span>
            <span class="wx-range"><span style="left:${left}%; width:${width}%"></span></span>
            <span class="wx-day-hi">${his[i]}°</span>
        </div>`;
    }).join('')}</div>`;
}

// ---------- the page ----------
export function weatherPage() {
    const el = document.createElement('div');
    el.className = 'widget weather';
    el.innerHTML = `
        <div class="w-head">
            <div class="w-title">${icon('cloud')}Weather</div>
            <div class="w-chip wx-chip"></div>
        </div>
        <div class="wx-body">
            <div class="w-card wx-now"></div>
            <div class="w-card wx-fore">
                <div class="wx-controls">
                    <div class="wx-seg">
                        <button class="w-btn" data-hit="hourly" data-view="hourly">${icon('clock')}<span>HOURLY</span></button>
                        <button class="w-btn" data-hit="7 day" data-view="week">${icon('calendar')}<span>7 DAY</span></button>
                    </div>
                    <div class="wx-seg">
                        <button class="w-btn wx-unit" data-hit="units" data-act="unit"></button>
                        <button class="w-btn" data-hit="refresh" data-act="refresh">${icon('refresh')}</button>
                    </div>
                </div>
                <div class="wx-fore-body"></div>
            </div>
        </div>`;

    const $ = s => el.querySelector(s);
    const now = $('.wx-now'), fore = $('.wx-fore-body'), chip = $('.wx-chip'), unitBtn = $('.wx-unit');
    const viewBtns = el.querySelectorAll('[data-view]');

    // one click listener for every button (the hand cursor calls .click(), so this covers it too)
    el.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        if (b.dataset.view) W.view = b.dataset.view;
        else if (b.dataset.act === 'unit') W.unit = W.unit === 'F' ? 'C' : 'F';
        else if (b.dataset.act === 'refresh') { refresh(); return; }
        render?.();
    });

    // only rewrite a section when its content changed (rewriting a button mid-press breaks its look)
    const set = (node, html) => { if (node._html !== html) { node.innerHTML = html; node._html = html; } };
    render = () => {
        const d = W.data;
        const at = W.fetchedAt ? new Date(W.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
        chip.textContent = W.loading && !d ? 'LOADING…'
            : W.error ? (d ? `OFFLINE · LAST ${at}` : 'NO CONNECTION')
            : `${PLACE.name.toUpperCase()} · ${W.loading ? 'UPDATING…' : `UPDATED ${at}`}`;
        el.classList.toggle('offline', !!W.error);
        unitBtn.innerHTML = `<span class="${W.unit === 'F' ? 'on' : ''}">°F</span><span class="${W.unit === 'C' ? 'on' : ''}">°C</span>`;
        viewBtns.forEach(b => b.classList.toggle('on', b.dataset.view === W.view));

        if (!d) {
            const msg = W.error ? `Couldn't load the weather (${esc(W.error)}). Pinch refresh to try again.` : 'Loading…';
            set(now, `<div class="wx-empty">${icon(W.error ? 'cloud-off' : 'loader-2')}<span>${msg}</span></div>`);
            set(fore, '');
            return;
        }
        const c = d.current, today = d.daily, cc = cond(c.weather_code, c.is_day);
        set(now, `
            <div class="w-label"><b>01</b>Now · ${esc(PLACE.name)}</div>
            <div class="wx-hero">
                <div class="wx-hero-icon">${icon(cc.icon)}</div>
                <div class="wx-hero-temp">${temp(c.temperature_2m)}<span>°${W.unit}</span></div>
            </div>
            <div class="wx-cond">${esc(cc.text)}</div>
            <div class="wx-sub">FEELS ${deg(c.apparent_temperature)} · H ${deg(today.temperature_2m_max[0])} · L ${deg(today.temperature_2m_min[0])}</div>
            <div class="wx-stats">
                <div>${icon('droplet')}<b>${c.relative_humidity_2m}%</b><small>HUMIDITY</small></div>
                <div>${icon('wind')}<b>${wind(c.wind_speed_10m)}</b><small>WIND ${compass(c.wind_direction_10m)}</small></div>
                <div>${icon('umbrella')}<b>${today.precipitation_probability_max[0] ?? 0}%</b><small>RAIN TODAY</small></div>
                <div>${icon('sun-high')}<b>${Math.round(today.uv_index_max[0] ?? 0)}</b><small>UV INDEX</small></div>
                <div>${icon('sunrise')}<b>${clock(today.sunrise[0])}</b><small>SUNRISE</small></div>
                <div>${icon('sunset')}<b>${clock(today.sunset[0])}</b><small>SUNSET</small></div>
            </div>`);
        set(fore, `<div class="w-label"><b>02</b>${W.view === 'hourly' ? 'Next 24 hours' : 'Next 7 days'}</div>` +
                  (W.view === 'hourly' ? hourlyHTML(d.hourly) : weekHTML(d.daily)));
    };
    render();
    startAutoRefresh();
    return el;
}
