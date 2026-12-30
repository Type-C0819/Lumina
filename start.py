"""Windows desktop entry point, with opt-in browser, headless and MCP modes."""

import json
import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn

from gallery.server import create_app
from gallery.store import ROOT

FROZEN = getattr(sys, "frozen", False)
HOME = Path(sys.executable).parent if FROZEN else ROOT
PORT = int(os.getenv("LUMINA_PORT", "39217"))
URL = f"http://127.0.0.1:{PORT}"


def running():
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
            URL + "/health", timeout=0.5
        ) as r:
            return json.load(r).get("service") == "lumina-gallery"
    except (OSError, ValueError, AttributeError):
        return False


def launch():
    for _ in range(60):
        if running():
            webbrowser.open(URL)
            return
        time.sleep(0.18)


def browser_tray(data, prepare_exit, activated):
    import pystray
    from PIL import Image

    stopped = threading.Event()

    def stop(icon):
        reason = prepare_exit()
        if reason:
            message = (
                "正在后台生图，完成后再退出。"
                if reason == "running"
                else "有候选图未写入历史，请先在生图工坊保存或结束预览。"
            )
            icon.notify(message, "Lumina · Web 版")
            return
        stopped.set()
        icon.stop()

    icon = pystray.Icon(
        "Lumina-Web",
        Image.open(ROOT / "dist/lumina.ico"),
        "Lumina · Web 版",
        pystray.Menu(
            pystray.MenuItem(
                "在浏览器中打开", lambda: webbrowser.open(URL), default=True
            ),
            pystray.MenuItem("打开数据目录", lambda: os.startfile(data)),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出 Web 版", stop),
        ),
    )

    def ready(tray):
        tray.visible = True
        if "--tray" not in sys.argv:
            webbrowser.open(URL)
        while not stopped.wait(0.3):
            if activated():
                webbrowser.open(URL)

    try:
        icon.run(setup=ready)
    finally:
        stopped.set()


def windows_web(data, headless):
    from gallery.runtime import run_client

    hidden = headless or "--tray" in sys.argv

    def open_ui(prepare_exit, activated):
        if FROZEN and not headless:
            browser_tray(data, prepare_exit, activated)
            return
        print(f"Lumina   {URL}\nCtrl+C 退出画廊服务。", flush=True)
        if not hidden:
            webbrowser.open(URL)
        while True:
            try:
                time.sleep(0.3)
                if activated() and not headless:
                    webbrowser.open(URL)
            except KeyboardInterrupt:
                if not prepare_exit():
                    return
                print("工坊仍有任务或未保存的图片，请先处理。", flush=True)

    run_client(
        make_server, data, PORT, "server" if headless else "web", hidden, open_ui
    )


def make_server(data):
    first_run_demo = os.getenv("LUMINA_DEFAULT_DEMO") or ("hide" if FROZEN else "auto")
    app = create_app(data, default_demo=first_run_demo)
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=PORT,
        log_config=None,
        access_log=False,
        proxy_headers=False,
        loop="asyncio",
        http="h11",
        ws="none",
        lifespan="on",
    )
    return uvicorn.Server(config)


def main(*, web=False):
    data = Path(os.getenv("LUMINA_DATA") or HOME / "data").resolve()
    if "--mcp" in sys.argv:
        from gallery.mcp_stdio import serve

        serve(data)
        return
    if not (ROOT / "dist/index.html").is_file():
        raise RuntimeError("Missing dist: run npm ci && npm run build")
    headless = "--no-browser" in sys.argv
    if sys.platform == "win32":
        if web or headless or "--browser" in sys.argv:
            windows_web(data, headless)
        else:
            from gallery.desktop import run_desktop

            run_desktop(make_server, data, PORT, hidden="--tray" in sys.argv)
        return
    if running():
        if not headless and "--tray" not in sys.argv:
            launch()
        return
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", PORT))
        except OSError as e:
            raise RuntimeError(f"本机端口 {PORT} 已被占用，请稍后重试。") from e
    print(f"Lumina   {URL}\nCtrl+C 退出画廊服务。", flush=True)
    if not headless:
        threading.Thread(target=launch, daemon=True).start()
    make_server(data).run()


def run(*, web=False):
    try:
        main(web=web)
    except Exception as error:
        if not FROZEN:
            raise
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, f"启动失败：{error}", "Lumina", 16)
        sys.exit(1)


if __name__ == "__main__":
    run()
