import asyncio
import base64
import html
import json
import os
import platform
import re
import secrets
import time
import urllib.parse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel

HERE = os.path.dirname(__file__)
SECRETS_FILE = os.path.join(HERE, "spotify_secrets.json")   # {"client_id": ..., "client_secret": ...}  (gitignored)
TOKEN_FILE = os.path.join(HERE, "spotify_token.json")       # written after you log in (gitignored)
REDIRECT_URI = "http://127.0.0.1:8000/spotify/callback"     # must match the Spotify dashboard exactly
SCOPES = ("user-read-playback-state user-modify-playback-state user-read-currently-playing "
          "user-read-recently-played user-top-read user-library-read user-library-modify "
          "user-follow-read user-follow-modify playlist-read-private playlist-read-collaborative "
          "playlist-modify-public playlist-modify-private")
API = "https://api.spotify.com/v1"

router = APIRouter()
_state = None
_tokens = None
_refresh_lock = asyncio.Lock()   # so two requests at once can't both refresh the token


def _secrets():
    try:
        with open(SECRETS_FILE) as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return None


def _load_tokens():
    global _tokens
    if _tokens is None:
        try:
            with open(TOKEN_FILE) as f:
                _tokens = json.load(f)
        except (FileNotFoundError, ValueError):
            _tokens = None
    return _tokens


def _save_tokens(t):
    global _tokens
    _tokens = t
    with open(TOKEN_FILE, "w") as f:
        json.dump(t, f)


def _basic_auth(s):
    raw = f"{s['client_id']}:{s['client_secret']}".encode()
    return "Basic " + base64.b64encode(raw).decode()


@router.get("/spotify/login")
async def login():
    global _state
    s = _secrets()
    if not s:
        return HTMLResponse("Missing server/spotify_secrets.json", status_code=500)
    _state = secrets.token_urlsafe(16)
    q = urllib.parse.urlencode({
        "client_id": s["client_id"], "response_type": "code",
        "redirect_uri": REDIRECT_URI, "scope": SCOPES, "state": _state,
    })
    return RedirectResponse("https://accounts.spotify.com/authorize?" + q)


@router.get("/spotify/callback")
async def callback(code: str = None, state: str = None, error: str = None):
    if error or not code or state != _state:
        return HTMLResponse(f"Spotify login failed: {html.escape(error or 'bad state')}", status_code=400)
    s = _secrets()
    if not s:
        return HTMLResponse("Missing server/spotify_secrets.json", status_code=500)
    async with httpx.AsyncClient(timeout=10) as c:
        r = await c.post(
            "https://accounts.spotify.com/api/token",
            data={"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT_URI},
            headers={"Authorization": _basic_auth(s)},
        )
    if r.status_code != 200:
        return HTMLResponse(f"Token exchange failed: {html.escape(r.text)}", status_code=400)
    t = r.json()
    _save_tokens({
        "access_token": t["access_token"],
        "refresh_token": t["refresh_token"],
        "expires_at": time.time() + t["expires_in"] - 60,
        "scope": t.get("scope", ""),     # what you agreed to, so the mirror knows if it needs to ask again
    })
    _me.clear()
    _liked.clear()
    return HTMLResponse("<p>Spotify connected. You can close this tab.</p><script>window.close()</script>")


async def _access_token(client):
    async with _refresh_lock:
        t = _load_tokens()
        if not t:
            return None
        if time.time() < t["expires_at"]:
            return t["access_token"]
        keys = _secrets()                    # tokens last an hour, refresh quietly
        if not keys:
            return None
        r = await client.post(
            "https://accounts.spotify.com/api/token",
            data={"grant_type": "refresh_token", "refresh_token": t["refresh_token"]},
            headers={"Authorization": _basic_auth(keys)},
        )
        if r.status_code != 200:
            print("spotify refresh failed:", r.status_code)
            return None
        n = r.json()
        _save_tokens({
            "access_token": n["access_token"],
            "refresh_token": n.get("refresh_token", t["refresh_token"]),
            "expires_at": time.time() + n["expires_in"] - 60,
            "scope": n.get("scope") or t.get("scope", ""),
        })
        return _tokens["access_token"]


async def now_playing():
    """A small dict for the widget."""
    async with httpx.AsyncClient(timeout=10) as c:
        token = await _access_token(c)
        if not token:
            return {"connected": False}
        r = await c.get(f"{API}/me/player", headers={"Authorization": f"Bearer {token}"})
    if r.status_code == 204 or not r.content:   # nothing playing on any device
        return {"connected": True, "playing": False, "track": None}
    if r.status_code != 200:
        print("spotify now playing:", r.status_code, r.text[:200])
        return {"connected": True, "playing": False, "track": None}
    d = r.json()
    item = d.get("item") or {}
    images = (item.get("album") or {}).get("images") or []
    return {
        "connected": True,
        "playing": d.get("is_playing", False),
        "track": item.get("name"),
        "artist": ", ".join(a["name"] for a in item.get("artists", [])),
        "art": images[0]["url"] if images else None,
        "progress": d.get("progress_ms") or 0,
        "duration": item.get("duration_ms") or 0,
    }


ACTIONS = {
    "play": ("PUT", "/me/player/play"),
    "pause": ("PUT", "/me/player/pause"),
    "next": ("POST", "/me/player/next"),
    "previous": ("POST", "/me/player/previous"),
}


async def control(action):
    if action not in ACTIONS:
        return
    method, path = ACTIONS[action]
    async with httpx.AsyncClient(timeout=10) as c:
        token = await _access_token(c)
        if not token:
            return
        r = await c.request(method, API + path, headers={"Authorization": f"Bearer {token}"})
    if r.status_code >= 300:
        print("spotify", action, r.status_code, r.text[:200])


# =====================================================================
# ---------- the mirror's Spotify widget (client/spotify.js) ----------
# =====================================================================
# Everything under /spotify/api. The Spotify token never leaves this server: the mirror asks
# for "my playlists" and gets back small, tidy dicts.
#
# Endpoint notes (Spotify changed its API in 2026): playlist contents live at /items (each entry
# is "item", was "track"), saving anything is PUT /me/library?uris=, search returns 10 at most,
# and there is no "artist top songs" any more (an artist's songs come from a search instead).

def _only_airboard(request: Request):
    """Any website you visit could try to reach localhost, so these routes need a custom header.
    A website can't send one without this server's permission (a CORS preflight), which it never gives.
    The Host check stops a site from pretending its own address is this laptop."""
    host = (request.headers.get("host") or "").split(":")[0]
    origin = request.headers.get("origin")
    if (request.headers.get("x-airboard") != "1" or host not in ("127.0.0.1", "localhost")
            or origin not in (None, "null", "file://")):
        raise HTTPException(403, "Airboard only")


api = APIRouter(prefix="/spotify/api", dependencies=[Depends(_only_airboard)])
_http = None              # one shared connection, so each tap skips the slow https handshake
_me = {}                  # your profile (for "is this playlist mine?")
_liked = {}               # uri -> bool, so polling doesn't ask about the same song over and over
_blocked_until = 0.0      # Spotify said "slow down": don't ask again before this
ID = re.compile(r"^[A-Za-z0-9]{1,64}$")
URI = re.compile(r"^spotify:(track|episode|album|artist|playlist):[A-Za-z0-9]{1,64}$")


def _need(pattern, value):
    if not pattern.match(value or ""):
        raise HTTPException(400, "Bad Spotify id")
    return value


async def _call(method, path, params=None, body=None, ok_404=False):
    """One request to Spotify. Returns the JSON (or None), raises HTTPException with a readable message."""
    global _http, _blocked_until
    wait = _blocked_until - time.time()
    if wait > 0:
        raise HTTPException(429, f"Spotify asked us to slow down. Try again in {int(wait) + 1} s")
    if _http is None:
        _http = httpx.AsyncClient(timeout=10)
    try:
        token = await _access_token(_http)
        if not token:
            raise HTTPException(401, "Not connected to Spotify")
        r = await _http.request(method, API + path, params=params, json=body,
                                headers={"Authorization": f"Bearer {token}"})
    except httpx.HTTPError as e:
        raise HTTPException(502, "Can't reach Spotify") from e
    if r.status_code == 429:
        try:
            wait = int(r.headers.get("retry-after", 5))
        except ValueError:
            wait = 5
        _blocked_until = time.time() + wait
        raise HTTPException(429, f"Spotify asked us to slow down. Try again in {wait} s")
    if r.status_code == 404 and ok_404:
        return False
    if r.status_code >= 400:
        try:
            err = r.json()["error"]
            text, reason = err.get("message", ""), err.get("reason", "")
        except (ValueError, KeyError, TypeError, AttributeError):
            text, reason = "", ""
        print("spotify", method, path, r.status_code, text, reason)
        if reason == "PREMIUM_REQUIRED":
            text = "Spotify needs Premium for that"
        raise HTTPException(r.status_code, text or f"Spotify error {r.status_code}")
    try:
        return r.json() if r.content else None
    except ValueError:                      # some player commands answer with plain text
        return None


# ---------- tidy versions of Spotify's objects ----------
def _art(images, want=300):
    """The smallest image at least `want` px wide (or the biggest there is)."""
    images = [i for i in images or [] if i and i.get("url")]
    if not images:
        return None
    big = [i for i in images if (i.get("width") or 640) >= want]
    return min(big, key=lambda i: i.get("width") or 640)["url"] if big else images[0]["url"]


def _track(t, album=None):
    if not t or not t.get("uri"):
        return None
    al = album or t.get("album") or t.get("show") or {}
    artists = [{"id": a.get("id"), "name": a.get("name") or ""} for a in t.get("artists") or []]
    return {
        "kind": "track", "uri": t["uri"], "name": t.get("name") or "",
        "sub": ", ".join(a["name"] for a in artists) or al.get("name") or "",
        "artistId": artists[0]["id"] if artists else None,
        "album": al.get("name") or "", "albumId": al.get("id") if t.get("type") != "episode" else None,
        "art": _art(al.get("images"), 64), "artBig": _art(al.get("images"), 600),
        "dur": t.get("duration_ms") or 0,
        "local": bool(t.get("is_local")) or t["uri"].startswith("spotify:local:"),
    }


def _album(a):
    if not a or not a.get("id"):
        return None
    who = ", ".join(x.get("name") or "" for x in a.get("artists") or [])
    return {"kind": "album", "id": a["id"], "uri": a["uri"], "name": a.get("name") or "",
            "sub": " · ".join(x for x in (who, (a.get("release_date") or "")[:4]) if x), "art": _art(a.get("images"))}


def _artist(a):
    if not a or not a.get("id"):
        return None
    return {"kind": "artist", "id": a["id"], "uri": a["uri"], "name": a.get("name") or "",
            "sub": "Artist", "art": _art(a.get("images"))}


def _playlist(p):
    if not p or not p.get("id"):
        return None
    n = (p.get("items") or p.get("tracks") or {}).get("total")
    owner = (p.get("owner") or {}).get("display_name") or ""
    return {"kind": "playlist", "id": p["id"], "uri": p["uri"], "name": p.get("name") or "",
            "sub": f"{n} songs" if n is not None else owner, "owner": owner, "count": n,
            "art": _art(p.get("images")),
            "mine": (p.get("owner") or {}).get("id") == _me.get("id") or bool(p.get("collaborative"))}


def _page(kind, rows, d=None, offset=0, head=None):
    """What every list looks like to the mirror. next = the offset to ask for next (None = that's all)."""
    d = d or {}
    more = d.get("next")
    return {"kind": kind, "items": [r for r in rows if r], "total": d.get("total"),
            "next": offset + (d.get("limit") or len(d.get("items") or [])) if more else None, "head": head}


async def _load_me():
    if not _me:
        _me.update(await _call("GET", "/me") or {})


async def _is_liked(uri):
    if uri not in _liked:
        d = await _call("GET", "/me/library/contains", {"uris": uri})
        if len(_liked) > 500:
            _liked.clear()
        _liked[uri] = bool(d and d[0])
    return _liked[uri]


# ---------- player ----------
@api.get("/player")
async def player():
    t = _load_tokens()
    if not t:
        return {"connected": False, "setup": _secrets() is not None}
    full = set(SCOPES.split()) <= set((t.get("scope") or "").split())
    try:
        d = await _call("GET", "/me/player", {"additional_types": "track,episode"}) or {}
    except HTTPException as e:
        if e.status_code == 401:             # the login expired or was revoked
            return {"connected": False, "setup": True}
        raise
    track = _track(d.get("item"))
    liked = None
    if track and full and URI.match(track["uri"]):
        try:
            liked = await _is_liked(track["uri"])
        except HTTPException:
            pass                             # the heart isn't worth failing the whole player for
    dev = d.get("device") or {}
    return {
        "connected": True, "full": full,     # full = False: logged in before playlists were added
        "playing": bool(d.get("is_playing")), "track": track, "liked": liked,
        "progress": d.get("progress_ms") or 0,
        "shuffle": bool(d.get("shuffle_state")), "repeat": d.get("repeat_state") or "off",
        "device": dev.get("name"), "volume": dev.get("volume_percent"),
        "canVolume": dev.get("supports_volume", True) and dev.get("volume_percent") is not None,
    }


async def _find_device():
    """Something to play on when nothing is active: this laptop, else any computer, else anything
    open. If nothing is, open the Spotify app here and wait for it to show up."""
    async def look():
        found = (await _call("GET", "/me/player/devices") or {}).get("devices") or []
        return [d for d in found if d.get("id") and not d.get("is_restricted")]

    devs = await look()
    if not devs and os.name == "nt":
        try:
            os.startfile("spotify:")         # same as clicking a spotify: link
        except OSError:
            pass
        for _ in range(15):
            await asyncio.sleep(1)
            devs = await look()
            if devs:
                break
    if not devs:
        raise HTTPException(409, "Open Spotify on this laptop or your phone first")
    here = platform.node().lower()
    return min(devs, key=lambda d: (not d.get("is_active"), (d.get("name") or "").lower() != here,
                                    d.get("type") != "Computer"))["id"]


async def _player_call(method, path, params=None, body=None):
    """A player command. If no device is active, wake one up and try again."""
    if await _call(method, path, params, body, ok_404=True) is not False:
        return
    dev = await _find_device()
    await _call("PUT", "/me/player", body={"device_ids": [dev], "play": False}, ok_404=True)
    await asyncio.sleep(1)                   # a freshly opened app accepts commands before it's ready
    if await _call(method, path, {**(params or {}), "device_id": dev}, body, ok_404=True) is False:
        raise HTTPException(409, "Spotify isn't ready yet. Try again")


class Control(BaseModel):
    action: str
    value: int | bool | str | None = None


@api.post("/control")
async def control_route(c: Control):
    a, v = c.action, c.value
    if a in ACTIONS:
        await _player_call(*ACTIONS[a])
    elif a == "seek" and type(v) is int:
        await _player_call("PUT", "/me/player/seek", {"position_ms": max(0, v)})
    elif a == "volume" and type(v) is int:
        await _player_call("PUT", "/me/player/volume", {"volume_percent": max(0, min(100, v))})
    elif a == "shuffle" and type(v) is bool:
        await _player_call("PUT", "/me/player/shuffle", {"state": str(v).lower()})
    elif a == "repeat" and v in ("off", "context", "track"):
        await _player_call("PUT", "/me/player/repeat", {"state": v})
    else:
        raise HTTPException(400, "Unknown action")
    return {"ok": True}


class Play(BaseModel):
    context: str | None = None       # a playlist / album / artist to play from
    uri: str | None = None           # ...starting at this song
    position: int | None = None      # ...or at this position (0 = first)
    uris: list[str] | None = None    # or just these songs
    liked: int | None = None         # or your Liked Songs, starting this far down


@api.post("/play")
async def play_route(p: Play):
    if p.context:
        body = {"context_uri": _need(URI, p.context)}
        if not p.context.startswith("spotify:artist:"):       # artists can't start at a given song
            if p.uri:
                body["offset"] = {"uri": p.uri}
            elif p.position is not None:
                body["offset"] = {"position": max(0, p.position)}
    elif p.liked is not None:
        # Spotify has no "Liked Songs" playlist for apps to play, so send the next 100 songs instead
        uris = []
        for off in (max(0, p.liked), max(0, p.liked) + 50):
            d = await _call("GET", "/me/tracks", {"limit": 50, "offset": off}) or {}
            uris += [t["track"]["uri"] for t in d.get("items") or [] if t.get("track")]
            if not d.get("next"):
                break
        body = {"uris": [u for u in uris if URI.match(u)]}
    else:
        body = {"uris": [_need(URI, u) for u in (p.uris or [])[:100]]}
    if body.get("uris") == []:
        raise HTTPException(400, "Nothing to play")
    await _player_call("PUT", "/me/player/play", body=body)
    return {"ok": True}


class Item(BaseModel):
    uri: str
    on: bool = True


@api.post("/queue")
async def queue_route(q: Item):
    await _player_call("POST", "/me/player/queue", {"uri": _need(URI, q.uri)})
    return {"ok": True}


@api.post("/library")                # like / unlike a song, save an album or playlist, follow an artist
async def library_route(q: Item):
    await _call("PUT" if q.on else "DELETE", "/me/library", {"uris": _need(URI, q.uri)})
    _liked[q.uri] = q.on
    return {"ok": True}


@api.get("/liked")
async def liked_route(uri: str):
    return {"liked": await _is_liked(_need(URI, uri))}


class AddTo(BaseModel):
    playlist: str
    uri: str


@api.post("/add")
async def add_route(a: AddTo):
    await _call("POST", f"/playlists/{_need(ID, a.playlist)}/items", body={"uris": [_need(URI, a.uri)]})
    return {"ok": True}


class Device(BaseModel):
    id: str


@api.post("/device")
async def device_route(d: Device):
    await _call("PUT", "/me/player", body={"device_ids": [d.id], "play": True})
    return {"ok": True}


# ---------- lists ----------
@api.get("/list/{what}")
async def list_route(what: str, id: str = "", q: str = "", type: str = "track", offset: int = 0):
    offset = max(0, offset)
    paging = {"limit": 50, "offset": offset}

    if what == "recent":
        d = await _call("GET", "/me/player/recently-played", {"limit": 50}) or {}
        seen, rows = set(), []
        for i in d.get("items") or []:       # the same song played five times shows once
            t = _track(i.get("track"))
            if t and t["uri"] not in seen:
                seen.add(t["uri"])
                rows.append(t)
        return _page("tracks", rows)

    if what in ("top", "topartists"):
        kind = "tracks" if what == "top" else "artists"
        d = await _call("GET", f"/me/top/{kind}", {**paging, "time_range": "short_term"}) or {}
        make = _track if what == "top" else _artist
        return _page("tracks" if what == "top" else "tiles", [make(x) for x in d.get("items") or []], d, offset)

    if what in ("playlists", "editable"):    # editable = the ones you're allowed to add songs to
        await _load_me()
        d = await _call("GET", "/me/playlists", paging) or {}
        rows = [_playlist(p) for p in d.get("items") or []]
        page = _page("tiles", rows, d, offset)
        if what == "editable":
            page["items"] = [r for r in page["items"] if r["mine"]]
            page["total"] = None
        return page

    if what == "albums":
        d = await _call("GET", "/me/albums", paging) or {}
        return _page("tiles", [_album(x.get("album")) for x in d.get("items") or []], d, offset)

    if what == "liked":
        d = await _call("GET", "/me/tracks", paging) or {}
        return _page("tracks", [_track(x.get("track")) for x in d.get("items") or []], d, offset)

    if what == "playlist":
        _need(ID, id)
        try:
            d = await _call("GET", f"/playlists/{id}/items", {**paging, "additional_types": "track,episode"}) or {}
        except HTTPException as e:
            if e.status_code not in (403, 404):
                raise
            # Spotify's own playlists (Discover Weekly...) can be played, but apps can't read what's in them
            return {**_page("tracks", []), "hidden": True}
        return _page("tracks", [_track(x.get("item") or x.get("track")) for x in d.get("items") or []], d, offset)

    if what == "album":
        a = await _call("GET", f"/albums/{_need(ID, id)}") or {}
        d = a.get("tracks") or {}
        if offset:
            d = await _call("GET", f"/albums/{id}/tracks", paging) or {}
        return _page("tracks", [_track(t, a) for t in d.get("items") or []], d, offset, _album(a))

    if what == "artist":                     # the artist's songs, by search (see the note at the top)
        a = await _call("GET", f"/artists/{_need(ID, id)}") or {}
        name = (a.get("name") or "").replace('"', "")
        d = (await _call("GET", "/search", {"q": f'artist:"{name}"', "type": "track",
                                            "limit": 10, "offset": offset}) or {}).get("tracks") or {}
        mine = [t for t in d.get("items") or [] if t and any(x.get("id") == id for x in t.get("artists") or [])]
        page = {**_page("tracks", [_track(t) for t in mine], d, offset, _artist(a)), "total": None}
        if not mine:                         # a whole page of other people's songs: that's all of them
            page["next"] = None
        return page

    if what == "artistalbums":
        d = await _call("GET", f"/artists/{_need(ID, id)}/albums",
                        {"include_groups": "album,single", "limit": 10, "offset": offset}) or {}
        return _page("tiles", [_album(x) for x in d.get("items") or []], d, offset)

    if what == "search":
        make = {"track": _track, "artist": _artist, "album": _album, "playlist": _playlist}.get(type)
        if not make:
            raise HTTPException(400, "Unknown search type")
        if not q.strip():
            return _page("tracks", [])
        if offset > 990:                     # Spotify stops at 1000 results
            return _page("tracks" if type == "track" else "tiles", [])
        d = (await _call("GET", "/search", {"q": q.strip()[:250], "type": type, "limit": 10,
                                            "offset": offset}) or {}).get(type + "s") or {}
        page = _page("tracks" if type == "track" else "tiles", [make(x) for x in d.get("items") or []], d, offset)
        if (page["next"] or 0) > 990:
            page["next"] = None
        return page

    if what == "queue":
        d = await _call("GET", "/me/player/queue") or {}
        return _page("tracks", [_track(t) for t in d.get("queue") or []])

    if what == "devices":
        d = await _call("GET", "/me/player/devices") or {}
        return _page("tiles", [{"kind": "device", "id": x["id"], "uri": x["id"], "name": x.get("name") or "",
                                "sub": x.get("type") or "", "active": bool(x.get("is_active")), "art": None}
                               for x in d.get("devices") or [] if x.get("id") and not x.get("is_restricted")])

    raise HTTPException(404, "Unknown list")


router.include_router(api)
