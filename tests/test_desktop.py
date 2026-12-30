import os
import socket
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import Mock, patch

import start
from gallery.desktop import (
    close_action,
    create_shortcut,
    fit_window,
    load_settings,
    run_desktop,
)
from gallery.runtime import Clients, profile_id, run_client, single_instance


class DesktopTest(unittest.TestCase):
    def test_close_or_cancel_does_not_prepare_shutdown(self):
        for choice in ("tray", "cancel"):
            ask = Mock(return_value=choice)
            prepare = Mock()
            self.assertEqual(close_action(False, ask, prepare), choice)
            ask.assert_called_once_with()
            prepare.assert_not_called()

    def test_only_window_close_prompts_and_both_exits_protect_generation(self):
        for from_tray in (True, False):
            for reason in (None, "running", "unsaved"):
                with self.subTest(from_tray=from_tray, reason=reason):
                    ask = Mock(return_value="exit")
                    prepare = Mock(return_value=reason)
                    self.assertEqual(
                        close_action(from_tray, ask, prepare), reason or "exit"
                    )
                    self.assertEqual(ask.call_count, 0 if from_tray else 1)
                    prepare.assert_called_once_with()

    def test_windows_default_and_compatibility_flags(self):
        with (
            patch.object(start.sys, "platform", "win32"),
            patch.object(start, "windows_web") as browser,
            patch("gallery.desktop.run_desktop") as desktop,
            patch("gallery.mcp_stdio.serve") as mcp,
            patch.object(Path, "is_file", return_value=True),
        ):
            for flags, expected in [
                ([], "desktop"),
                (["--tray"], "tray"),
                (["--no-browser"], "headless"),
                (["--browser"], "browser"),
                (["--mcp"], "mcp"),
            ]:
                with (
                    self.subTest(flags=flags),
                    patch.object(start.sys, "argv", ["start.py", *flags]),
                ):
                    start.main()
                    self.assertEqual(desktop.called, expected in ("desktop", "tray"))
                    if desktop.called:
                        self.assertEqual(
                            desktop.call_args.kwargs["hidden"], expected == "tray"
                        )
                    self.assertEqual(
                        browser.called, expected in ("browser", "headless")
                    )
                    if browser.called:
                        self.assertEqual(
                            browser.call_args.args[1], expected == "headless"
                        )
                    self.assertEqual(mcp.called, expected == "mcp")
                    for fn in (browser, desktop, mcp):
                        fn.reset_mock()

    def test_profiles_are_local_to_gallery_and_port(self):
        root = Path.cwd()
        self.assertEqual(profile_id(root, 1000), profile_id(root / "data" / "..", 1000))
        self.assertNotEqual(profile_id(root, 1000), profile_id(root / "other", 1000))
        self.assertNotEqual(profile_id(root, 1000), profile_id(root, 1001))

    def test_missing_screen_and_corrupt_settings(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "window.json"
            self.assertEqual(load_settings(path), {})
            path.write_text("{", encoding="utf-8")
            self.assertEqual(load_settings(path), {})
        area = (0, 0, 1280, 720)
        for saved in (None, [], "bad", [-1800, -400, 1920, 1080], [400, 500, 2, 5]):
            x, y, w, h = fit_window(saved, area, (800, 560), (1440, 940))
            self.assertTrue(0 <= x <= 1280 - w and 0 <= y <= 720 - h)
            self.assertTrue(w >= 800 and h >= 560)

    @unittest.skipUnless(sys.platform == "win32", "Windows named event")
    def test_second_launch_only_wakes_existing_window(self):
        key = f"test-{os.getpid()}"
        with single_instance(key, True) as wake:
            self.assertFalse(wake())
            with single_instance(key, True) as second:
                self.assertIsNone(second)
            self.assertFalse(wake())
            with single_instance(key, False) as second:
                self.assertIsNone(second)
            self.assertTrue(wake())
            self.assertFalse(wake())

    @unittest.skipUnless(sys.platform == "win32", "Windows desktop host")
    def test_occupied_port_never_opens_the_wrong_gallery(self):
        factory = Mock()
        with socket.socket() as other:
            other.bind(("127.0.0.1", 0))
            other.listen()
            with self.assertRaisesRegex(RuntimeError, "已占用"):
                run_desktop(factory, Path.cwd(), other.getsockname()[1])
        factory.assert_not_called()

    def test_web_package_always_starts_browser_except_for_service_flags(self):
        with (
            patch.object(start.sys, "platform", "win32"),
            patch.object(start.sys, "argv", ["renamed.exe"]),
            patch.object(start, "windows_web") as browser,
            patch.object(Path, "is_file", return_value=True),
        ):
            start.main(web=True)
            self.assertFalse(browser.call_args.args[1])

    def test_only_last_client_can_seal_the_generation_queue(self):
        guard = Mock(side_effect=["running", "unsaved", None])
        clients = Clients(guard)
        with clients.join() as first, clients.join() as second:
            self.assertIsNone(first())
            guard.assert_not_called()
            self.assertEqual(second(), "running")
            self.assertEqual(second(), "unsaved")
            self.assertFalse(clients.finished.is_set())
            self.assertIsNone(second())
            self.assertTrue(clients.finished.is_set())
            with self.assertRaisesRegex(RuntimeError, "正在退出"), clients.join():
                self.fail("a closing service accepted a new client")
        self.assertEqual(clients.count, 0)

    @unittest.skipUnless(sys.platform == "win32", "Windows shell")
    def test_shortcut_does_not_overwrite_existing_file(self):
        import clr  # noqa: F401 - load the CLR for the isolated shell test

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            self.assertTrue(create_shortcut(folder, Path(sys.executable)))
            self.assertTrue((folder / "Lumina.lnk").is_file())
            self.assertFalse(create_shortcut(folder, folder / "other.exe"))

    @unittest.skipUnless(sys.platform == "win32", "Windows named pipes")
    def test_windows_both_launch_orders_and_reopen_after_host_ui_leaves(self):
        self.assert_shared_session("web", "desktop")
        self.assert_shared_session("desktop", "web")

    def assert_shared_session(self, first, other):
        with self.subTest(first=first), tempfile.TemporaryDirectory() as tmp:
            with socket.socket() as free:
                free.bind(("127.0.0.1", 0))
                port = free.getsockname()[1]
            data = Path(tmp)
            factory = Mock(wraps=start.make_server)
            ready, release, closed = (threading.Event() for _ in range(3))

            def initial(leave, activated):
                ready.set()
                self.assertTrue(release.wait(10))
                self.assertIsNone(leave())
                closed.set()

            def peer(leave, activated):
                release.set()
                self.assertTrue(closed.wait(5))
                http = HTTPConnection("127.0.0.1", port, timeout=3)
                try:
                    http.request("GET", "/health")
                    self.assertEqual(http.getresponse().status, 200)
                finally:
                    http.close()
                wake = Mock()
                run_client(factory, data, port, other, False, wake)
                wake.assert_not_called()
                self.assertTrue(activated())
                reopened = Mock(side_effect=lambda exit_ui, _: exit_ui())
                run_client(factory, data, port, first, False, reopened)
                reopened.assert_called_once()
                self.assertIsNone(leave())

            with ThreadPoolExecutor(max_workers=1) as pool:
                host = pool.submit(
                    run_client, factory, data, port, first, False, initial
                )
                self.assertTrue(ready.wait(5))
                run_client(factory, data, port, other, False, peer)
                host.result(timeout=5)
            factory.assert_called_once_with(data)
            with socket.socket() as again:
                again.bind(("127.0.0.1", port))
