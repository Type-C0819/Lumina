"""Windows host for Lumina. Only imported by the interactive desktop entry point."""

import ctypes
import json
import os
import sys
import webbrowser
from ctypes import wintypes
from pathlib import Path

from .runtime import profile_id, run_client
from .store import ROOT

TITLE = "Lumina · 私人画廊"
ICON = ROOT / "dist" / "lumina.ico"
RUNTIME_ERROR = "无法启动 WebView2。请安装或修复 Microsoft Edge WebView2 运行时，或用 --browser 启动网页版。"


def run_desktop(make_server, data, port, *, hidden=False):
    def open_window(prepare_exit, activated):
        profile = Path(os.environ["LOCALAPPDATA"]) / "Lumina" / profile_id(data, port)
        show_window(data, prepare_exit, profile, port, activated, hidden)

    run_client(make_server, data, port, "desktop", hidden, open_window)


def load_settings(path):
    try:
        settings = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(settings, dict):
            return settings
    except (OSError, ValueError):
        pass
    return {}


def valid_bounds(bounds):
    return (
        isinstance(bounds, list)
        and len(bounds) == 4
        and all(type(i) is int and abs(i) < 100000 for i in bounds)
        and bounds[2] > 0
        and bounds[3] > 0
    )


def fit_window(bounds, area, minimum, default):
    """Keep the title bar reachable after a monitor or DPI change."""
    left, top, width, height = area
    if not valid_bounds(bounds):
        w, h = default
        w, h = min(w, width * 92 // 100), min(h, height * 92 // 100)
        bounds = [left + (width - w) // 2, top + (height - h) // 2, w, h]
    x, y, w, h = bounds
    w = min(width, max(w, minimum[0]))
    h = min(height, max(h, minimum[1]))
    return max(left, min(x, left + width - w)), max(top, min(y, top + height - h)), w, h


def show_window(data, prepare_exit, profile, port, activated, hidden):
    try:
        import webview
    except ImportError as exc:
        raise RuntimeError(
            "缺少桌面组件，请安装 requirements.txt 依赖，或用 --browser 启动网页版。"
        ) from exc

    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(
        "Lumina.Gallery.Desktop"
    )
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["ALLOW_FILE_URLS"] = False
    url = f"http://127.0.0.1:{port}/"
    window = webview.create_window(
        TITLE,
        url + "#desktop",
        width=1440,
        height=940,
        min_size=(800, 560),
        hidden=hidden,
        background_color="#0e0f13",
        text_select=True,
        easy_drag=False,
        # Avoid pywebview's non-passive global wheel/touch listeners. Native
        # page zoom is disabled below; the viewer handles its own wheel zoom.
        zoomable=True,
    )
    errors = []

    def check_renderer(renderer):
        # pywebview can otherwise silently fall back to Internet Explorer.
        if renderer != "edgechromium":
            errors.append(RUNTIME_ERROR)
            return False

    def configure():
        try:
            setup_form(
                window.native,
                data,
                prepare_exit,
                profile / "window.json",
                url,
                activated,
                errors,
            )
        except Exception as exc:  # noqa: BLE001 - propagate WinForms startup errors below
            # The event dispatcher logs and swallows exceptions in window callbacks.
            errors.append(str(exc))
            window.native.Shown += lambda *_: window.native.Close()

    window.events.initialized += check_renderer
    window.events.before_show += configure
    webview.start(
        gui="edgechromium",
        icon=str(ICON),
        private_mode=False,
        storage_path=str(profile / "WebView2"),
        localization={"windows.fileFilter.allFiles": "所有文件"},
    )
    if errors:
        raise RuntimeError(errors[0])


def dark_caption(form):
    # Match the application's dark canvas while keeping native snap and resize.
    hwnd = wintypes.HWND(form.Handle.ToInt64())
    for attr, value in ((20, 1), (35, 0x130F0E)):
        ctypes.windll.dwmapi.DwmSetWindowAttribute(
            hwnd, attr, ctypes.byref(ctypes.c_int(value)), 4
        )


def close_action(from_tray, ask, prepare_exit):
    """Only an explicit exit may seal the server against new submissions."""
    if not from_tray:
        choice = ask()
        if choice != "exit":
            return choice
    return prepare_exit() or "exit"


def close_dialog(owner):
    """A native modal works even while the gallery is loading or offline."""
    import System.Windows.Forms as forms
    from System.Drawing import ColorTranslator, Font, FontStyle, Rectangle, Size

    dialog = forms.Form()
    dialog.Text = "关闭 Lumina"
    dialog.Icon = owner.Icon
    dialog.FormBorderStyle = forms.FormBorderStyle.FixedDialog
    dialog.ShowInTaskbar = dialog.MaximizeBox = dialog.MinimizeBox = False
    dialog.StartPosition = forms.FormStartPosition.CenterParent
    dialog.AutoScaleMode = getattr(forms.AutoScaleMode, "None")
    # WinForms DeviceDpi can still say 96 on a 150%-scaled display, even
    # though fonts are drawn with the system DPI. Use the drawing surface.
    graphics = owner.CreateGraphics()
    try:
        scale = graphics.DpiX / 96
    finally:
        graphics.Dispose()

    def px(value):
        return round(value * scale)

    color = ColorTranslator.FromHtml
    dialog.ClientSize = Size(px(424), px(174))
    dialog.BackColor = color("#1b1c23")
    dialog.Font = Font("Microsoft YaHei UI", 10.0)

    def label(text, top, bold=False):
        item = forms.Label()
        item.Text = text
        item.ForeColor = color("#f5f4f9" if bold else "#b8b8c4")
        item.Bounds = Rectangle(px(24), px(top), px(380), px(32))
        if bold:
            item.Font = Font("Microsoft YaHei UI", 13.0, FontStyle.Bold)
        dialog.Controls.Add(item)

    def button(text, left, width, result, primary=False):
        item = forms.Button()
        item.Text = text
        item.DialogResult = result
        item.Bounds = Rectangle(px(left), px(113), px(width), px(37))
        item.FlatStyle = forms.FlatStyle.Flat
        item.FlatAppearance.BorderSize = 0
        item.BackColor = color("#c8b4ff" if primary else "#30313c")
        item.ForeColor = color("#211934" if primary else "#f5f4f9")
        item.FlatAppearance.MouseOverBackColor = color(
            "#d5c6ff" if primary else "#40414e"
        )
        dialog.Controls.Add(item)
        return item

    label("关闭画廊窗口？", 22, bold=True)
    label("收至托盘可保持后台运行，双击托盘图标即可恢复。", 61)
    result = forms.DialogResult
    dialog.AcceptButton = button("收至托盘", 286, 114, result.Yes, primary=True)
    button("直接退出", 174, 102, result.No)
    dialog.CancelButton = button("取消", 24, 74, result.Cancel)
    dark_caption(dialog)
    return dialog


def pick_download_folder(owner):
    import System.Windows.Forms as forms

    dialog = forms.FolderBrowserDialog()
    try:
        dialog.Description = "选择图片下载目录"
        if dialog.ShowDialog(owner) == forms.DialogResult.OK:
            return str(dialog.SelectedPath)
    finally:
        dialog.Dispose()


def create_shortcut(folder, executable):
    """Use the Windows shell, without a script file or a shell command."""
    from System import Activator, Array, Object, Type
    from System.Reflection import BindingFlags

    path = folder / "Lumina.lnk"
    if path.exists():
        return False  # never overwrite an existing user shortcut

    def invoke(obj, name, flags, *args):
        return obj.GetType().InvokeMember(
            name, flags, None, obj, Array[Object](list(args))
        )

    shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"))
    link = invoke(shell, "CreateShortcut", BindingFlags.InvokeMethod, str(path))
    invoke(link, "TargetPath", BindingFlags.SetProperty, str(executable))
    invoke(link, "WorkingDirectory", BindingFlags.SetProperty, str(executable.parent))
    invoke(link, "Save", BindingFlags.InvokeMethod)
    return True


def setup_form(form, data, prepare_exit, path, url, activated, errors):
    # pywebview has initialized pythonnet here. Keep all WinForms objects and
    # their callbacks on its STA thread. Only fixed application actions are accepted.
    import System.Windows.Forms as forms
    from System import Exception as SystemError
    from System.Drawing import Rectangle

    settings = load_settings(path)
    saved = settings.get("bounds")
    screen = forms.Screen.FromControl(form)
    if valid_bounds(saved):
        screen = forms.Screen.FromRectangle(Rectangle(*saved))
    area = screen.WorkingArea
    bounds = fit_window(
        saved,
        (area.X, area.Y, area.Width, area.Height),
        (form.MinimumSize.Width, form.MinimumSize.Height),
        (form.Width, form.Height),
    )
    form.StartPosition = forms.FormStartPosition.Manual
    form.Bounds = Rectangle(*bounds)
    if settings.get("maximized") is True:
        form.WindowState = forms.FormWindowState.Maximized

    dark_caption(form)

    tray = forms.NotifyIcon()
    tray.Icon = form.Icon
    tray.Text = "Lumina · 桌面版"
    menu = forms.ContextMenuStrip()
    tray.ContextMenuStrip = menu
    timer = forms.Timer()
    tray_exit = False
    prompt = None

    def reveal(*_):
        if prompt is not None:
            prompt.Activate()
            return
        form.Show()
        if form.WindowState == forms.FormWindowState.Minimized:
            form.WindowState = forms.FormWindowState.Normal
        form.Activate()
        form.webview.Focus()

    def quit_app(*_):
        nonlocal tray_exit
        if prompt is not None:
            prompt.DialogResult = forms.DialogResult.No
            return
        tray_exit = True
        form.Close()

    def ask_close():
        nonlocal prompt
        if prompt is not None:
            return "cancel"
        prompt = close_dialog(form)
        try:
            result = prompt.ShowDialog(form)
            if result == forms.DialogResult.Yes:
                return "tray"
            if result == forms.DialogResult.No:
                return "exit"
            return "cancel"
        finally:
            prompt.Dispose()
            prompt = None

    def save():
        rect = (
            form.RestoreBounds
            if form.WindowState != forms.FormWindowState.Normal
            else form.Bounds
        )
        prefs = {
            "bounds": [rect.X, rect.Y, rect.Width, rect.Height],
            "maximized": form.WindowState == forms.FormWindowState.Maximized,
        }
        try:
            path.write_text(json.dumps(prefs), encoding="utf-8")
        except OSError:
            pass  # An unwritable preference file must not prevent shutdown.

    def closing(_, args):
        nonlocal tray_exit
        if args.Cancel or errors or args.CloseReason != forms.CloseReason.UserClosing:
            return
        explicit, tray_exit = tray_exit, False
        action = close_action(explicit, ask_close, prepare_exit)
        args.Cancel = action != "exit"
        if action == "cancel":
            return
        if not form.is_fullscreen:
            save()
        if action == "exit":
            return
        if action == "tray":
            form.Hide()
            return
        if action == "running":
            form.Hide()
            tray.ShowBalloonTip(
                4000,
                "正在后台生图",
                "完成后可从托盘重新打开画廊。",
                forms.ToolTipIcon.Info,
            )
        else:
            reveal()
            forms.MessageBox.Show(
                form, "有候选图未写入历史，请先在生图工坊保存或结束预览。", TITLE
            )

    def closed(*_):
        timer.Stop()
        timer.Dispose()
        tray.Visible = False
        tray.Dispose()
        menu.Dispose()

    def open_browser(*_):
        webbrowser.open(url)

    def choose_download_folder():
        try:
            folder = pick_download_folder(form)
            core = form.webview.CoreWebView2
            if folder and str(core.Source) == url + "#desktop":
                core.PostWebMessageAsJson(json.dumps({"downloadFolder": folder}))
        except SystemError:
            forms.MessageBox.Show(form, "无法打开文件夹选择器，请手动输入路径。", TITLE)

    def shortcut():
        from System import Environment

        if not getattr(sys, "frozen", False) or any(
            os.getenv(key) for key in ("LUMINA_DATA", "LUMINA_PORT", "LUMINA_LEXICON")
        ):
            return "请在未设置自定义路径和端口的打包版中创建快捷方式。"
        folder = Path(
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)
        )
        if create_shortcut(folder, Path(sys.executable)):
            return "已在桌面创建 Lumina 快捷方式。"
        return "桌面已有 Lumina 快捷方式，未覆盖。"

    def message(sender, args):
        # Never accept a URL, filesystem path or shell command from the page.
        if str(args.Source) != url + "#desktop":
            return
        raw = str(args.WebMessageAsJson)
        if not raw.startswith('"lumina:'):
            form.browser.on_script_notify(sender, args)
            return
        try:
            command = json.loads(raw)
            if command == "lumina:browser":
                open_browser()
            elif command == "lumina:folder":
                os.startfile(data)
            elif command == "lumina:choose-download-folder":
                # Leave the WebView2 callback before entering a modal message loop.
                form.BeginInvoke(forms.MethodInvoker(choose_download_folder))
            elif command == "lumina:tray":
                if not form.is_fullscreen:
                    save()
                form.Hide()
            elif command == "lumina:shortcut":
                forms.MessageBox.Show(form, shortcut(), TITLE)
        except (OSError, SystemError, ValueError, TypeError):
            forms.MessageBox.Show(
                form, "操作失败，请检查 Windows 设置和目录权限。", TITLE
            )

    def webview_ready(sender, args):
        if not args.IsSuccess:
            errors.append(RUNTIME_ERROR)
            form.Close()
            return
        core = sender.CoreWebView2
        core.Settings.IsZoomControlEnabled = False
        # pywebview 6.2.1 hooks every resource before navigation, even without
        # subscribers. Lumina never inspects requests in the UI; let WebView2
        # load images directly instead of marshaling their headers via Python.
        from Microsoft.Web.WebView2.Core import CoreWebView2WebResourceContext

        core.RemoveWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All)
        core.WebResourceResponseReceived -= form.browser.on_web_resource_response

        def fullscreen(*_):
            if bool(core.ContainsFullScreenElement) != form.is_fullscreen:
                form.toggle_fullscreen()

        core.ContainsFullScreenElementChanged += fullscreen

    def navigating(_, args):
        if not str(args.Uri).startswith(url):
            args.Cancel = True

    def tick(*_):
        if activated():
            reveal()

    menu.Items.Add("打开画廊").Click += reveal
    menu.Items.Add("在浏览器中打开").Click += open_browser
    menu.Items.Add("打开数据目录").Click += lambda *_: os.startfile(data)
    menu.Items.Add(forms.ToolStripSeparator())
    menu.Items.Add("退出画廊").Click += quit_app
    tray.DoubleClick += reveal
    tray.BalloonTipClicked += reveal
    form.FormClosing += closing
    form.FormClosed += closed
    form.webview.WebMessageReceived -= form.browser.on_script_notify
    form.webview.WebMessageReceived += message
    form.webview.NavigationStarting += navigating
    form.webview.CoreWebView2InitializationCompleted += webview_ready
    timer.Interval = 300
    timer.Tick += tick
    timer.Start()
    tray.Visible = True
