// ---------- Full-screen pages ("apps") ----------
// Each app you open from the hub becomes a panel: a full-screen box holding either a
// real website (a webview) or a page Airboard draws itself. Up to MAX_OPEN stay alive
// in the background, like apps on a phone.

import { timerPage } from "./timer.js";
import { weatherPage } from "./weather.js";
import { busesPage } from "./buses.js";
import { spotifyPage } from "./spotify.js";

const MAX_OPEN = 5;
const container = document.getElementById("pages");

// what each hub button opens; anything not listed gets a "coming soon" page
const APPS = {
    Claude: () => webviewPage("https://claude.ai", "persist:claude"),
    Weather: weatherPage,
    Timer: timerPage,
    Buses: busesPage,
    Spotify: spotifyPage,
    Browser: () => webviewPage("https://www.google.com", "persist:browser"),   // extra rules in electron-main.js
    Milo: () => webviewPage("http://127.0.0.1:8770/", "persist:milo"),
};

const open = [];      // open panels, left to right: { name, el, usedAt }
let current = -1;     // which one is on screen (-1 = none, you're looking at the mirror)

// ---------- building pages ----------
function webviewPage(url, partition) {
    const wv = document.createElement("webview");
    wv.setAttribute("partition", partition);   // saved logins live here
    wv.setAttribute("allowpopups", "");        // lets "Sign in with Google" open its window
    wv.setAttribute("src", url);
    return wv;
}

function placeholderPage(name) {
    const el = document.createElement("div");
    el.className = "page-simple";
    const title = document.createElement("div");
    title.className = "page-title";
    title.textContent = name;
    const sub = document.createElement("div");
    sub.className = "page-sub";
    sub.textContent = "Coming soon";
    el.append(title, sub);
    return el;
}

// ---------- opening, showing, closing ----------
export function launchApp(name) {
    let i = open.findIndex(p => p.name === name);
    if (i === -1) {                                    // not open yet: build it
        if (open.length >= MAX_OPEN) closePanel(leastRecent());
        const el = document.createElement("div");
        el.className = "panel";
        el.appendChild((APPS[name] ?? (() => placeholderPage(name)))());
        container.appendChild(el);
        el.getBoundingClientRect();   // makes the browser register the starting look, so the opening animates
        open.push({ name, el, usedAt: 0 });
        i = open.length - 1;
    }
    show(i);
}

export function showMirror() { show(-1); }

// true while a page is on screen (the hub stays off then)
export function isPageOpen() { return current >= 0; }

// the page on screen if Airboard draws it itself (the hand cursor works there), null for the
// mirror or a website (webviews keep their own input; the cursor never reaches into them)
export function currentWidgetPanel() {
    if (current < 0) return null;
    const el = open[current].el;
    return el.querySelector("webview") ? null : el;
}

// ---------- minimize / restore (two-finger swipe down / up) ----------
let minimized = null;          // the panel you minimized most recently

export function minimize() {
    if (current < 0) return;              // already on the mirror
    minimized = open[current];
    minimized.el.classList.add("minimized");
    show(-1);
}

export function restore() {
    const i = open.indexOf(minimized);    // -1 if it was closed since then
    if (i >= 0) show(i);
}

// ---------- slide to the next / previous page (two-finger tilt) ----------
export function switchPage(dir) {                  // dir: +1 = next (right), -1 = previous (left)
    if (current < 0) return;                       // on the mirror: nothing to switch between
    if (open.length < 2) return;                   // only one page: nowhere to go
    const to = (current + dir + open.length) % open.length;   // wraps: after the last comes the first
    const from = open[current].el, next = open[to].el;

    // put the next page just off-screen on the side you tilted toward, with no animation
    next.style.transition = "none";
    next.style.transform = `translateX(${dir * 100}%)`;
    next.style.opacity = "1";
    next.getBoundingClientRect();                  // lock in that starting spot
    next.style.transition = "";

    // now animate: the current page slides out one way, the next one slides in to the middle
    from.style.transform = `translateX(${-dir * 100}%)`;
    from.style.opacity = "1";                      // stay visible while it slides away
    show(to);
    next.style.transform = "";
    next.style.opacity = "";

    // once the old page is off-screen, quietly reset it (no animation) so it's ready for later
    setTimeout(() => {
        from.style.transition = "none";
        from.style.transform = "";
        from.style.opacity = "";
        from.getBoundingClientRect();
        from.style.transition = "";
    }, 500);
}

// close the page that's on screen (four-finger fold). In 4b this only works inside the switcher.
export function closeCurrent() {
    if (current >= 0) closePanel(current);
}

let shownAt = 0;      // when the page on screen came up

// for gestures that shouldn't fire right as a page opens
export function pageShownAt() { return shownAt; }

function show(i) {
    current = i;
    shownAt = performance.now();
    open.forEach((p, j) => p.el.classList.toggle("active", j === i));
    if (i >= 0) {
        open[i].usedAt = performance.now();
        open[i].el.classList.remove("minimized");   // coming back: rise up from the bottom
        open[i].el.querySelector("webview")?.focus();  // so typing goes to Claude
    }
}

function leastRecent() {
    let best = 0;
    open.forEach((p, j) => { if (p.usedAt < open[best].usedAt) best = j; });
    return best;
}

export function closePanel(i) {
    const [p] = open.splice(i, 1);
    p.el.classList.remove("active");
    p.el.classList.add("closing");
    setTimeout(() => p.el.remove(), 500);             // remove it after its closing animation
    if (current === i) current = -1;
    else if (current > i) current--;                  // everything after it shifted one to the left
}

// for the corner readout: open pages, with the one on screen in [brackets]
export function pagesSummary() {
    return open.map((p, j) => j === current ? `[${p.name}]` : p.name).join("  ") || "none";
}