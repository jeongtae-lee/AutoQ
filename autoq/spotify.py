"""스포티파이 로그인(PKCE 방식이라 비밀 키가 필요 없다)과 플레이리스트 읽기, 만들기.

문서: https://developer.spotify.com/personal/documentation/web-api
"""
import base64
import hashlib
import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from .errors import AppError

ACCOUNTS = "https://accounts.spotify.com"
API = "https://api.spotify.com/v1"
SCOPES = "playlist-read-private playlist-read-collaborative playlist-modify-private"
PLAY_SCOPES = "user-read-playback-state user-modify-playback-state"


def http(method, url, headers, body):
    """(상태 코드, 헤더, 본문). 시험에서는 이 함수를 바꿔 끼운다."""
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()
    except OSError as e:
        raise AppError("스포티파이에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.") from e


def as_json(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return {}


class Spotify:
    def __init__(self, login, http=http, sleep=time.sleep):
        self.login, self.http, self.sleep = login, http, sleep
        self.pending = None  # 로그인하는 동안만: state, verifier, redirect
        self.lock = threading.RLock()

    # ---------- 로그인 ----------
    def status(self):
        v = self.login.read()
        return {"clientId": v.get("client_id", ""), "loggedIn": bool(v.get("refresh_token")), "user": v.get("user", ""),
                "canPlay": set(PLAY_SCOPES.split()) <= set(v.get("scope", "").split())}  # 0.1.0에서 한 로그인에는 없다

    def set_client_id(self, client_id):
        client_id = str(client_id).strip()
        if not re.fullmatch(r"[0-9a-fA-F]{32}", client_id):
            raise AppError("Client ID는 숫자와 영문이 섞인 32자예요. 다시 복사해 주세요.")

        def edit(v):
            v.clear()
            v["client_id"] = client_id
        self.login.change(edit)

    def begin_login(self, redirect):
        client_id = self.login.read().get("client_id")
        if not client_id:
            raise AppError("먼저 Client ID를 넣어 주세요.")
        verifier, state = secrets.token_urlsafe(64), secrets.token_urlsafe(24)
        self.pending = {"state": state, "verifier": verifier, "redirect": redirect}
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        return f"{ACCOUNTS}/authorize?" + urllib.parse.urlencode({
            "client_id": client_id, "response_type": "code", "redirect_uri": redirect, "state": state,
            "code_challenge_method": "S256", "code_challenge": challenge, "scope": f"{SCOPES} {PLAY_SCOPES}"})

    def finish_login(self, query):
        p = self.pending
        if not p or not secrets.compare_digest(query.get("state", ""), p["state"]):
            raise AppError("로그인 요청이 맞지 않아요. AutoQ에서 다시 로그인해 주세요.")
        self.pending = None
        if not query.get("code"):
            raise AppError("스포티파이 로그인을 취소했어요.")
        self._token({"grant_type": "authorization_code", "code": query["code"],
                     "redirect_uri": p["redirect"], "code_verifier": p["verifier"]})
        me = self.call("GET", "/me")
        self.login.change(lambda v: v.update(user=me.get("display_name") or me.get("id", "")))

    def logout(self):
        self.login.change(lambda v: [v.pop(k, None) for k in ("access_token", "refresh_token", "expires", "user", "scope")])

    def _token(self, form):
        form["client_id"] = self.login.read().get("client_id", "")
        status, _, raw = self.http("POST", f"{ACCOUNTS}/api/token",
                                   {"Content-Type": "application/x-www-form-urlencoded"},
                                   urllib.parse.urlencode(form).encode())
        d = as_json(raw)
        if status != 200:
            if d.get("error") == "invalid_client":
                raise AppError("Client ID가 맞지 않아요. 설정에서 다시 넣어 주세요.")
            if d.get("error") == "invalid_grant":
                self.logout()
                raise AppError("스포티파이 로그인이 만료됐어요. 다시 로그인해 주세요.")
            raise AppError(f"스포티파이 로그인에 실패했어요. 잠시 뒤 다시 해 주세요. (오류 {status})")

        def edit(v):
            v["access_token"], v["expires"] = d["access_token"], time.time() + d.get("expires_in", 3600) - 60
            if d.get("refresh_token"):
                v["refresh_token"] = d["refresh_token"]
            if form["grant_type"] == "authorization_code":
                v["scope"] = d.get("scope", f"{SCOPES} {PLAY_SCOPES}")
        self.login.change(edit)

    def _access(self, force=False):
        with self.lock:
            v = self.login.read()
            if not v.get("refresh_token"):
                raise AppError("스포티파이에 먼저 로그인해 주세요.")
            if force or time.time() >= v.get("expires", 0):
                self._token({"grant_type": "refresh_token", "refresh_token": v["refresh_token"]})
                v = self.login.read()
            return v["access_token"]

    # ---------- 요청 ----------
    def call(self, method, path, body=None, **params):
        url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
        data = json.dumps(body).encode() if body is not None else None if method == "GET" else b""
        token, renewed = self._access(), False
        for attempt in range(4):
            status, headers, raw = self.http(
                method, url, {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}, data)
            if status < 300:
                return as_json(raw)
            if status == 401 and not renewed:
                token, renewed = self._access(force=True), True
                continue
            if status == 429:
                wait = int(headers.get("Retry-After") or 1)
                if b"QUOTA_EXCEEDED" in raw or wait > 10 or attempt == 3:
                    raise AppError(f"스포티파이 요청 한도에 걸렸어요. 약 {max(1, round(wait / 60))}분 뒤에 다시 해 주세요.")
                self.sleep(wait)
                continue
            break
        raise AppError({
            401: "스포티파이 로그인이 풀렸어요. 다시 로그인해 주세요.",
            403: "스포티파이가 허용하지 않았어요. 프리미엄 계정인지, 앱을 만든 계정으로 로그인했는지 확인해 주세요.",
            404: "플레이리스트를 찾지 못했어요. 스포티파이가 직접 만든 플레이리스트는 읽을 수 없으니, 곡을 내 플레이리스트에 옮겨 담아 주세요.",
        }.get(status, f"스포티파이가 요청을 처리하지 못했어요. (오류 {status})"), status)

    def pages(self, path, limit):
        offset = 0
        while True:
            d = self.call("GET", path, limit=limit, offset=offset)
            yield from d.get("items") or []
            offset += limit
            if not d.get("next"):
                return

    # ---------- 플레이리스트 ----------
    def playlists(self):
        return [{"id": p["id"], "name": p["name"], "owner": (p.get("owner") or {}).get("display_name") or "",
                 "count": (p.get("items") or p.get("tracks") or {}).get("total")}
                for p in self.pages("/me/playlists", 50) if p]

    def playlist(self, link_or_id):
        """(이름, 곡 목록, 뺀 곡 수). 팟캐스트, 내 컴퓨터 파일, 겹치는 곡은 뺀다."""
        m = re.search(r"(?:playlist[/:]|^)([0-9A-Za-z]{22})(?![0-9A-Za-z])", str(link_or_id).strip())
        if not m:
            raise AppError("스포티파이 플레이리스트 주소가 아니에요. 공유 > 링크 복사로 가져온 주소를 넣어 주세요.")
        pid = m[1]
        name = self.call("GET", f"/playlists/{pid}", fields="name").get("name", "플레이리스트")
        tracks, skipped = {}, 0
        for row in self.pages(f"/playlists/{pid}/items", 100):
            t = track(row.get("item") or row.get("track"))
            if t and t["uri"] not in tracks:
                tracks[t["uri"]] = t
            else:
                skipped += 1
        return name, list(tracks.values()), skipped

    def search(self, q):
        q = str(q).strip()
        if not q:
            raise AppError("찾을 말을 적어 주세요.")
        d = self.call("GET", "/search", q=q, type="track", limit=10)
        return [t for t in map(track, (d.get("tracks") or {}).get("items") or []) if t]

    def create_playlist(self, name):
        d = self.call("POST", "/me/playlists", {
            "name": name, "public": False, "description": "AutoQ로 정한 믹스 순서"})
        return {"id": d["id"], "url": (d.get("external_urls") or {}).get("spotify", ""), "name": name, "done": False}

    def fill_playlist(self, pid, uris):
        """처음 100곡은 '바꾸기'로 넣어서, 중간에 실패해 다시 해도 곡이 겹치지 않는다."""
        self.call("PUT", f"/playlists/{pid}/items", {"uris": uris[:100]})
        for i in range(100, len(uris), 100):
            self.call("POST", f"/playlists/{pid}/items", {"uris": uris[i:i + 100]})

    # ---------- 듣기 (소리는 Mac의 스포티파이 앱에서 난다) ----------
    def computer(self):
        """소리를 낼 컴퓨터의 id. 휴대폰이나 스피커에서 갑자기 소리가 나지 않게 컴퓨터만 고른다."""
        found = [d for d in self.call("GET", "/me/player/devices").get("devices") or []
                 if d.get("id") and d.get("type", "").lower() == "computer" and not d.get("is_restricted")]
        found.sort(key=lambda d: not d.get("is_active"))
        return found[0]["id"] if found else None

    def play(self, device, uri, seconds):
        try:
            self.call("PUT", "/me/player/play", {"uris": [uri], "position_ms": round(seconds * 1000)}, device_id=device)
        except AppError as e:
            if e.status == 404:
                raise AppError("스포티파이 앱을 찾지 못했어요. 스포티파이 앱에서 아무 곡이나 한 번 틀고 다시 눌러 주세요.") from e
            raise
        if seconds < 3:
            return
        # 앱이 막 켜졌을 때는 시작 위치를 무시하고 처음부터 틀 수 있다. 확인하고 옮긴다.
        self.sleep(0.7)
        now = self.call("GET", "/me/player")
        if (now.get("progress_ms") or 0) < seconds * 1000 - 3000:
            self.call("PUT", "/me/player/seek", position_ms=round(seconds * 1000), device_id=device)

    def pause(self):
        try:
            self.call("PUT", "/me/player/pause")
        except AppError as e:
            if e.status not in (403, 404):  # 이미 멈춰 있으면 이렇게 답한다
                raise


def track(t):
    if not t or t.get("type") != "track" or t.get("is_local") or not t.get("id"):
        return None
    return {"uri": t["uri"], "title": t["name"], "artist": ", ".join(a["name"] for a in t.get("artists") or []),
            "dur": round(t.get("duration_ms", 0) / 1000)}
