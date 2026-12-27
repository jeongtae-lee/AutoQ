"""AutoQ 시작.  python -m autoq          창으로 열기
                python -m autoq --browser  브라우저로 열기 (개발용)
                python -m autoq --check    창이 뜨는지 확인하고 끝내기 (자동 시험용)
"""
import fcntl
import sys
import threading
import webbrowser

from .server import App, make_server
from .store import default_folder


def main():
    folder = default_folder()
    folder.mkdir(parents=True, exist_ok=True)
    lock = open(folder / "lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        raise SystemExit("AutoQ가 이미 열려 있어요.")

    app = App(folder)
    server = make_server(app)
    if "--browser" in sys.argv:
        print(app.origin)
        webbrowser.open(app.origin)
        return server.serve_forever()

    threading.Thread(target=server.serve_forever, daemon=True).start()
    import webview
    window = webview.create_window("AutoQ", app.origin, width=1240, height=840, min_size=(820, 600), text_select=True)
    if "--check" not in sys.argv:
        return webview.start()

    found = []

    def check():
        window.events.loaded.wait(30)
        for _ in range(20):
            if window.evaluate_js("document.body.dataset.ready || ''") == "yes":
                found.append(True)
                break
            threading.Event().wait(0.5)
        window.destroy()
    webview.start(check)
    print("화면 확인:", "성공" if found else "실패")
    raise SystemExit(0 if found else 1)


if __name__ == "__main__":
    main()
