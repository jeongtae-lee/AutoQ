"""내 Mac 안에서만 열리는 작은 서버. 화면(web/)과 스포티파이, 저장 파일을 잇는다."""
import html
import json
import os
import re
import secrets
import subprocess
import threading
import time
import tomllib
import traceback
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .errors import AppError
from .spotify import Spotify
from .store import JsonFile, default_folder

HERE = Path(__file__).parent
WEB = HERE / "web"
PORT = 8791  # README와 화면 안내에 적힌 http://127.0.0.1:8791/callback 과 같아야 한다.
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}
NOTES = ("bpm", "key", "energy", "drop", "brk", "drop2", "outro", "vocal", "first", "ok", "cutin")
VERSION = tomllib.loads((HERE.parent / "pyproject.toml").read_text("utf-8"))["project"]["version"]

CHANGES_URL = "https://raw.githubusercontent.com/jeongtae-lee/AutoQ/main/CHANGES.md"


def fetch_changes():
    with urllib.request.urlopen(CHANGES_URL, timeout=8) as r:
        return r.read().decode()


def newer(changes, version=VERSION):
    """CHANGES.md에서 지금보다 새로운 버전과 바뀐 점. 없으면 None."""
    number = lambda v: tuple(map(int, v.split(".")))
    parts = re.split(r"^## (\d+\.\d+\.\d+)\s*$", changes, flags=re.M)[1:]
    new = [(v, text) for v, text in zip(parts[::2], parts[1::2]) if number(v) > number(version)]
    if not new:
        return None
    return {"version": new[0][0], "notes": [x[2:] for _, text in new for x in text.splitlines() if x.startswith("- ")]}


def open_spotify():
    """스포티파이 앱을 뒤에서 켠다. 켰으면 True."""
    return subprocess.run(["/usr/bin/open", "-g", "-a", "Spotify"], capture_output=True).returncode == 0


class App:
    """화면이 부르는 기능. 메서드 이름이 /api/이름 이 된다."""

    def __init__(self, folder=None, spotify=None, open_browser=webbrowser.open, open_spotify=open_spotify,
                 fetch_changes=fetch_changes):
        folder = Path(folder or default_folder())
        self.data = JsonFile(folder / "data.json", {"tracks": {}, "mixes": {}})
        self.spotify = spotify or Spotify(JsonFile(folder / "login.json", {}))
        self.fetch_changes = fetch_changes
        self.open_browser, self.open_spotify, self.origin = open_browser, open_spotify, ""

    def api_state(self, _):
        return {**self.spotify.status(), **self.data.read(), "version": VERSION}

    def api_client(self, a):
        self.spotify.set_client_id(a["clientId"])

    def api_login(self, _):
        self.open_browser(self.spotify.begin_login(self.origin + "/callback"))

    def api_logout(self, _):
        self.spotify.logout()

    def api_playlists(self, _):
        return self.spotify.playlists()

    def api_search(self, a):
        return self.spotify.search(a["q"])

    def api_import(self, a):
        name, tracks, skipped = self.spotify.playlist(a["playlist"])
        if not tracks:
            raise AppError("이 플레이리스트에는 가져올 곡이 없어요.")
        mid = secrets.token_hex(6)

        def edit(d):
            for t in tracks:  # 전에 적어 둔 BPM과 큐는 그대로 둔다
                d["tracks"].setdefault(t["uri"], {}).update(t)
            d["mixes"][mid] = {"id": mid, "name": name, "order": [t["uri"] for t in tracks],
                               "added": time.time(), "made": None}
        self.data.change(edit)
        return {"id": mid, "count": len(tracks), "skipped": skipped}

    def api_add(self, a):
        t = a["track"]
        if not str(t.get("uri", "")).startswith("spotify:track:"):
            raise AppError("추가할 수 없는 곡이에요.")

        def edit(d):
            mix = self._mix(d, a["id"])
            if t["uri"] in mix["order"]:
                raise AppError("이미 이 믹스에 있는 곡이에요.")
            d["tracks"].setdefault(t["uri"], {}).update({k: t[k] for k in ("uri", "title", "artist", "dur")})
            mix["order"].append(t["uri"])
        self.data.change(edit)

    def api_notes(self, a):
        """여러 곡의 BPM, 키, 구간을 한 번에 저장한다. {"notes": {uri: {...}}}"""
        def edit(d):
            for uri, notes in a["notes"].items():
                if uri not in d["tracks"]:
                    raise AppError("저장할 곡을 찾지 못했어요.")
                for k in NOTES:
                    if k in notes:
                        d["tracks"][uri][k] = notes[k]
        self.data.change(edit)

    def api_order(self, a):
        """순서 바꾸기와 곡 빼기. 새로운 곡은 여기로 들어올 수 없다."""
        def edit(d):
            mix, order = self._mix(d, a["id"]), a["order"]
            if len(set(order)) != len(order) or not set(order) <= set(mix["order"]):
                raise AppError("곡 순서를 저장하지 못했어요. 앱을 다시 열어 주세요.")
            mix["order"] = order
        self.data.change(edit)

    def api_remove(self, a):
        self.data.change(lambda d: d["mixes"].pop(a["id"], None))

    def api_publish(self, a):
        """확인을 마친 순서로 비공개 플레이리스트를 새로 만든다. 원본은 건드리지 않는다."""
        mix = self._mix(self.data.read(), a["id"])
        name = str(a.get("name", "")).strip()
        if not name or not mix["order"]:
            raise AppError("이름과 곡이 있어야 플레이리스트를 만들 수 있어요.")
        made = mix.get("made")
        if not made or made["done"]:
            made = self.spotify.create_playlist(name)
            self._made(a["id"], made)  # 곡 넣기에 실패해도 다음에 이어서 한다
        self.spotify.fill_playlist(made["id"], mix["order"])
        made["done"] = True
        self._made(a["id"], made)
        return made

    def api_play(self, a):
        uri, seconds = str(a["uri"]), max(0, float(a.get("seconds") or 0))
        if not uri.startswith("spotify:track:"):
            raise AppError("들을 수 없는 곡이에요.")
        device = self.spotify.computer()
        if not device:
            if not self.open_spotify():
                raise AppError("Mac에 스포티파이 앱이 있어야 들을 수 있어요. 설치하고 로그인한 뒤 다시 눌러 주세요.")
            for _ in range(10):
                self.spotify.sleep(1)
                device = self.spotify.computer()
                if device:
                    break
            else:
                raise AppError("스포티파이 앱이 아직 준비되지 않았어요. 앱에 같은 계정으로 로그인했는지 보고 다시 눌러 주세요.")
        self.spotify.play(device, uri, seconds)

    def api_pause(self, _):
        self.spotify.pause()

    def api_news(self, _):
        try:
            return newer(self.fetch_changes())
        except (OSError, ValueError):
            return None  # 인터넷이 없으면 조용히 넘어간다

    def api_restart(self, _):
        """이 앱이 완전히 꺼지기를 기다렸다가 다시 여는 작은 명령을 남기고 끈다."""
        app = Path.home() / "Applications/AutoQ.app"
        subprocess.Popen(["/bin/sh", "-c", 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; open "$2"',
                          "sh", str(os.getpid()), str(app)], start_new_session=True)
        threading.Timer(0.5, os._exit, [0]).start()

    def api_update(self, _):
        r = subprocess.run(["/bin/bash", str(HERE.parent / "install.sh")], capture_output=True, text=True, timeout=600)
        if r.returncode:
            raise AppError("업데이트하지 못했어요. 지금 버전은 그대로 쓸 수 있어요.\n" + r.stderr[-300:])

    def _made(self, mid, made):
        def edit(d):
            self._mix(d, mid)["made"] = made
        self.data.change(edit)

    @staticmethod
    def _mix(d, mid):
        if mid not in d["mixes"]:
            raise AppError("믹스를 찾지 못했어요. 앱을 다시 열어 주세요.")
        return d["mixes"][mid]


def make_server(app, port=PORT):
    token = secrets.token_urlsafe(24)  # 다른 웹사이트가 이 서버를 부르지 못하게 한다

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # 로그인 주소가 기록에 남지 않게 한다

        def send(self, status, body, kind="application/json"):
            body = body if isinstance(body, bytes) else body.encode()
            self.send_response(status)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            self.wfile.write(body)

        def host_ok(self):
            if self.headers.get("Host") == app.origin.removeprefix("http://"):
                return True
            self.send(403, "{}")

        def do_GET(self):
            if not self.host_ok():
                return
            url = urllib.parse.urlsplit(self.path)
            if url.path == "/callback":
                try:
                    app.spotify.finish_login(dict(urllib.parse.parse_qsl(url.query)))
                    text = "스포티파이에 연결했어요. 이 창을 닫고 AutoQ로 돌아가세요."
                except AppError as e:
                    text = str(e)
                return self.send(200, f"<!doctype html><title>AutoQ</title><p style='font:20px system-ui;margin:15vh auto;max-width:28em'>{html.escape(text)}</p>", "text/html")
            file = WEB / ("index.html" if url.path == "/" else url.path[1:])
            if file.parent != WEB or file.suffix not in TYPES or not file.is_file():
                return self.send(404, "{}")
            self.send(200, file.read_text("utf-8").replace("{{TOKEN}}", token), TYPES[file.suffix])

        def do_POST(self):
            if not self.host_ok():
                return
            if not secrets.compare_digest(self.headers.get("X-AutoQ", ""), token):
                return self.send(403, "{}")
            run = getattr(app, "api_" + self.path.removeprefix("/api/"), None)
            if not run:
                return self.send(404, "{}")
            try:
                args = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                self.send(200, json.dumps(run(args), ensure_ascii=False))
            except AppError as e:
                self.send(400, json.dumps({"error": str(e)}, ensure_ascii=False))
            except Exception:
                traceback.print_exc()
                self.send(500, json.dumps({"error": "앱에 문제가 생겼어요. 다시 해도 같으면 화면을 찍어 Claude에게 보여 주세요."}, ensure_ascii=False))

    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError:  # 다른 프로그램이 쓰는 중. 스포티파이는 이 주소의 포트가 달라도 받아 준다.
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    app.origin = f"http://127.0.0.1:{server.server_address[1]}"
    return server
