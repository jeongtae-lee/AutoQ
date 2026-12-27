"""내 Mac에만 두는 저장 파일.

data.json   믹스와 곡 메모   {"tracks": {uri: 곡}, "mixes": {id: 믹스}}
login.json  스포티파이 Client ID와 로그인 정보 (나만 읽을 수 있음)
"""
import copy
import json
import os
import threading
from pathlib import Path


def default_folder():
    return Path(os.environ.get("AUTOQ_DATA") or Path.home() / "Library/Application Support/AutoQ/data")


class JsonFile:
    def __init__(self, path, empty):
        self.path, self.lock = Path(path), threading.RLock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # 파일이 깨졌으면 빈 값으로 덮어쓰지 않고 여기서 멈춘다.
        self.value = json.loads(self.path.read_text("utf-8")) if self.path.exists() else copy.deepcopy(empty)

    def read(self):
        with self.lock:
            return copy.deepcopy(self.value)

    def change(self, edit):
        """edit(value)로 고친 뒤 저장한다. 저장이 끝나야 새 값이 된다."""
        with self.lock:
            new = copy.deepcopy(self.value)
            result = edit(new)
            tmp = self.path.with_suffix(".tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(new, f, ensure_ascii=False, indent=1)
            os.replace(tmp, self.path)
            self.value = new
            return result
