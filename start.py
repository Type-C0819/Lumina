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


def browser_tray(server, data):
    import pystray
    from PIL import Image

    def stop(icon):
        icon.stop()
        server.should_exit = True

    icon = pystray.Icon(
        "Lumina",
        Image.open(ROOT / "dist/lumina.ico"),
        "Lumina · 私人画廊",
        pystray.Menu(
            pystray.MenuItem("打开画廊", lambda: webbrowser.open(URL), default=True),
            pystray.MenuItem("打开数据目录", lambda: os.startfile(data)),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出画廊服务", stop),
        ),
    )

    def ready(tray):
        tray.visible = True
        if "--tray" not in sys.argv:
            launch()

    icon.run_detached(setup=ready)
    try:
        server.run()
    finally:
        icon.stop()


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


def main():
    data = Path(os.getenv("LUMINA_DATA") or HOME / "data").resolve()
    if "--mcp" in sys.argv:
        from gallery.mcp_stdio import serve

        serve(data)
        return
    if not (ROOT / "dist/index.html").is_file():
        raise RuntimeError("Missing dist: run npm ci && npm run build")
    headless = "--no-browser" in sys.argv
    if sys.platform == "win32" and not headless and "--browser" not in sys.argv:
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
    server = make_server(data)
    if FROZEN and not headless:
        browser_tray(server, data)
    else:
        print(
            f"Lumina   {URL}\nCtrl+C 退出画廊服务。使用机器人时请保持本窗口运行。",
            flush=True,
        )
        if not headless:
            threading.Thread(target=launch, daemon=True).start()
        server.run()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        if not FROZEN:
            raise
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, f"启动失败：{error}", "Lumina", 16)
        sys.exit(1)
