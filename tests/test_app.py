"""python -m unittest discover tests   진짜 스포티파이 대신 가짜 응답으로 시험한다."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from autoq.errors import AppError
from autoq.server import VERSION, App, make_server, newer
from autoq.spotify import Spotify
from autoq.store import JsonFile

PID = "a" * 22


def song(i, **kw):
    return {"type": "track", "id": f"t{i}", "uri": f"spotify:track:t{i}", "name": f"곡 {i}",
            "artists": [{"name": "가수"}], "duration_ms": 200_000, **kw}


class FakeSpotify:
    """2026년 12월 문서에 적힌 응답 모양을 따른다."""

    def __init__(self, songs):
        self.rows = [{"item": s} for s in songs]
        self.made, self.creates, self.refreshes, self.queue, self.forms = [], 0, 0, [], []
        self.devices, self.played, self.progress = [], [], 62_000

    def __call__(self, method, url, headers, body):
        u = urllib.parse.urlsplit(url)
        q = dict(urllib.parse.parse_qsl(u.query))
        ok = lambda d, code=200: (code, {}, json.dumps(d).encode())
        if u.path == "/api/token":
            form = dict(urllib.parse.parse_qsl(body.decode()))
            self.forms.append(form)
            self.refreshes += form["grant_type"] == "refresh_token"
            return ok({"access_token": f"A{len(self.forms)}", "refresh_token": "R", "expires_in": 3600})
        if self.queue:
            r = self.queue.pop(0)
            if r:
                return r
        path = u.path.removeprefix("/v1")
        if path == "/me/player/devices":
            return ok({"devices": self.devices})
        if path == "/me/player/play":
            self.played.append((q["device_id"], json.loads(body)))
            return 204, {}, b""
        if path == "/me/player":
            return ok({"progress_ms": self.progress})
        if path == "/me/player/seek":
            self.played.append((q["device_id"], int(q["position_ms"])))
            return 204, {}, b""
        if path == "/me/player/pause":
            return 403, {}, b"{}"  # 이미 멈춰 있음
        if path == "/me":
            return ok({"id": "me", "display_name": "나"})
        if (method, path) == ("POST", "/me/playlists"):
            assert json.loads(body)["public"] is False
            self.creates += 1
            return ok({"id": "new", "external_urls": {"spotify": "https://open.spotify.com/playlist/new"}}, 201)
        if path == "/playlists/new/items":
            uris = json.loads(body)["uris"]
            assert len(uris) <= 100
            self.made = uris if method == "PUT" else self.made + uris
            return ok({"snapshot_id": "s"}, 201)
        if path == f"/playlists/{PID}":
            return ok({"name": "원본"})
        if path == f"/playlists/{PID}/items":
            assert method == "GET", "원본은 읽기만 해야 한다"
            a, n = int(q["offset"]), int(q["limit"])
            return ok({"items": self.rows[a:a + n], "next": "있음" if a + n < len(self.rows) else None})
        return 404, {}, b"{}"


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.fake = FakeSpotify([song(i) for i in range(230)])
        self.slept, self.opened = [], []
        login = JsonFile(Path(self.tmp.name) / "login.json", {})
        self.app = App(self.tmp.name, Spotify(login, self.fake, self.slept.append), self.opened.append, self.start_spotify)
        self.installed = True

    def start_spotify(self):
        self.fake.devices.append({"id": "mac", "type": "Computer", "is_active": False, "is_restricted": False})
        return self.installed

    def login(self):
        self.app.api_client({"clientId": "0" * 32})
        self.app.origin = "http://127.0.0.1:8791"
        self.app.api_login({})
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(self.opened[-1]).query))
        self.app.spotify.finish_login({"state": q["state"], "code": "C"})
        return q

    def test_login(self):
        q = self.login()
        self.assertEqual(q["redirect_uri"], "http://127.0.0.1:8791/callback")
        self.assertNotIn("client_secret", self.fake.forms[0])
        s = self.app.api_state({})
        self.assertTrue(s["loggedIn"])
        self.assertNotIn("access_token", json.dumps(s))
        self.assertEqual((Path(self.tmp.name) / "login.json").stat().st_mode & 0o777, 0o600)

    def test_wrong_state(self):
        self.login()
        with self.assertRaises(AppError):
            self.app.spotify.finish_login({"state": "x", "code": "C"})

    def test_import_and_publish(self):
        self.login()
        self.fake.rows += [{"item": song(0)}, {"item": None}, {"item": song(900, is_local=True)}, {"item": song(901, type="episode")}]
        r = self.app.api_import({"playlist": f"https://open.spotify.com/playlist/{PID}?si=x"})
        self.assertEqual((r["count"], r["skipped"]), (230, 4))
        order = self.app.api_state({})["mixes"][r["id"]]["order"][::-1]
        self.app.api_order({"id": r["id"], "order": order})
        self.app.api_publish({"id": r["id"], "name": "새 믹스"})
        self.assertEqual(self.fake.made, order)

    def test_publish_resumes(self):
        self.login()
        mid = self.app.api_import({"playlist": PID})["id"]
        self.fake.queue = [None, None, (500, {}, b"{}")]  # 만들기, 첫 100곡은 되고 다음이 실패
        with self.assertRaises(AppError):
            self.app.api_publish({"id": mid, "name": "새 믹스"})
        self.assertTrue(self.app.api_publish({"id": mid, "name": "새 믹스"})["done"])
        self.assertEqual((self.fake.creates, len(self.fake.made)), (1, 230))

    def test_notes_survive_reimport(self):
        self.login()
        self.app.api_import({"playlist": PID})
        self.app.api_notes({"notes": {"spotify:track:t1": {"bpm": 124, "title": "바꾸면 안 됨"}}})
        self.app.api_import({"playlist": PID})
        t = App(self.tmp.name).data.read()["tracks"]["spotify:track:t1"]  # 앱을 다시 켠 것처럼
        self.assertEqual((t["bpm"], t["title"]), (124, "곡 1"))

    def test_play(self):
        self.login()
        self.assertTrue(self.app.api_state({})["canPlay"])
        phone = {"id": "phone", "type": "Smartphone", "is_active": True, "is_restricted": False}
        self.fake.devices = [phone]  # 휴대폰이 켜져 있어도 Mac에서 튼다
        self.app.api_play({"uri": "spotify:track:t1", "seconds": 61.5})
        self.assertEqual(self.fake.played, [("mac", {"uris": ["spotify:track:t1"], "position_ms": 61500})])
        self.fake.progress = 700  # 위치를 무시하고 처음부터 틀었으면 옮긴다
        self.app.api_play({"uri": "spotify:track:t1", "seconds": 61.5})
        self.assertEqual(self.fake.played[-1], ("mac", 61500))
        self.app.api_pause({})
        self.fake.devices, self.installed = [phone], False
        with self.assertRaisesRegex(AppError, "스포티파이 앱이 있어야"):
            self.app.api_play({"uri": "spotify:track:t1"})

    def test_old_login_needs_play_permission(self):
        self.login()
        self.app.spotify.login.change(lambda v: v.pop("scope"))
        s = self.app.api_state({})
        self.assertEqual((s["loggedIn"], s["canPlay"]), (True, False))

    def test_update_notice(self):
        text = "# x\n\n## 0.10.0\n- 셋\n\n## 0.2.1\n- 둘\n\n## 0.2.0\n- 하나\n"
        self.assertEqual(newer(text, "0.2.0"), {"version": "0.10.0", "notes": ["셋", "둘"]})
        self.assertIsNone(newer(text, "0.10.0"))
        ours = (Path(__file__).parent.parent / "CHANGES.md").read_text("utf-8")
        self.assertIsNone(newer(ours))
        self.assertEqual(newer(ours, "0.0.0")["version"], VERSION)  # 버전을 올리고 CHANGES.md를 빠뜨리지 않았는지

        def offline():
            raise OSError
        self.app.fetch_changes = offline
        self.assertIsNone(self.app.api_news({}))

    def test_retry_and_limits(self):
        self.login()
        self.fake.queue = [(401, {}, b"{}")]
        self.app.spotify.call("GET", "/me")
        self.assertEqual(self.fake.refreshes, 1)
        self.fake.queue = [(429, {"Retry-After": "2"}, b"{}")]
        self.app.spotify.call("GET", "/me")
        self.assertEqual(self.slept, [2])
        self.fake.queue = [(429, {"Retry-After": "600"}, b'{"error":{"reason":"QUOTA_EXCEEDED"}}')]
        with self.assertRaisesRegex(AppError, "10분"):
            self.app.spotify.call("GET", "/me")

    def test_server_guards(self):
        server = make_server(self.app, 0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def code(path, headers={}, body=None):
            try:
                return urllib.request.urlopen(urllib.request.Request(self.app.origin + path, body, headers)).status
            except urllib.error.HTTPError as e:
                with e:
                    return e.code
        self.assertEqual(code("/"), 200)
        self.assertEqual(code("/../server.py"), 404)
        self.assertEqual(code("/", {"Host": "evil.example"}), 403)
        self.assertEqual(code("/api/state", {}, b"{}"), 403)


if __name__ == "__main__":
    unittest.main()
