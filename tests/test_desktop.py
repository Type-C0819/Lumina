import os
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import start
from gallery.desktop import (
    close_action,
    fit_window,
    load_settings,
    profile_id,
    run_desktop,
    single_instance,
)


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
            patch.object(start, "running", return_value=True),
            patch.object(start, "launch") as browser,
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
                    self.assertEqual(browser.called, expected == "browser")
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
