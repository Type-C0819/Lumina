"""Windows app lifetime: one local service, one tray per running edition.

The first process keeps hosting until the last UI leaves, even when its own
window has closed. Only a matching local pipe can join the service; never
trust an arbitrary HTTP listener on the gallery port. No control HTTP API.
"""

import ctypes
import hashlib
import os
import socket
import threading
import time
from contextlib import ExitStack, contextmanager
from ctypes import wintypes
from multiprocessing.connection import Client, Listener
from pathlib import Path


def profile_id(data: Path, port: int) -> str:
    # Different portable copies can serve the same origin. Do not share drafts.
    key = f"{os.path.normcase(data.resolve())}:{port}"
    return hashlib.sha256(key.encode()).hexdigest()[:20]


@contextmanager
def single_instance(key, hidden):
    """A second launch signals the UI, even if the first is still starting."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateEventW.restype = wintypes.HANDLE
    ctypes.set_last_error(0)
    handle = wintypes.HANDLE(
        kernel.CreateEventW(None, False, False, rf"Local\Lumina.{key}")
    )
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    try:
        if error == 183:  # ERROR_ALREADY_EXISTS
            if not hidden:
                kernel.SetEvent(handle)
            yield None
        else:
            yield lambda: kernel.WaitForSingleObject(handle, 0) == 0
    finally:
        kernel.CloseHandle(handle)


class Clients:
    """Serialize arrivals and departures with the final generation guard."""

    def __init__(self, prepare_exit):
        self.prepare_exit = prepare_exit
        self.lock = threading.Lock()
        self.count = 0
        self.finished = threading.Event()

    @contextmanager
    def join(self):
        with self.lock:
            if self.finished.is_set():
                raise RuntimeError("画廊正在退出，请稍后重新启动。")
            self.count += 1
        released = False

        def leave(force=False):
            nonlocal released
            with self.lock:
                if released:
                    return
                if self.count == 1 and not force:
                    reason = self.prepare_exit()
                    if reason:
                        return reason
                released = True
                self.count -= 1
                if not self.count:
                    self.finished.set()

        try:
            yield leave
        finally:
            leave(force=True)  # startup failure, OS shutdown or peer crash

    def serve_peer(self, pipe):
        # Fixed, bounded bytes only. Never deserialize objects from another process.
        try:
            with pipe, self.join() as leave:
                pipe.send_bytes(b"ready")
                while pipe.recv_bytes(8) == b"leave":
                    reason = leave()
                    pipe.send_bytes(reason.encode() if reason else b"ok")
                    if not reason:
                        break
        except (OSError, EOFError, RuntimeError):
            pass  # partner closed, or the last app was already exiting

    def accept(self, listener):
        while True:
            try:
                pipe = listener.accept()
            except OSError:
                return
            if self.finished.is_set():
                pipe.close()
                return
            threading.Thread(target=self.serve_peer, args=(pipe,), daemon=True).start()


@contextmanager
def connect(address):
    deadline = time.monotonic() + 15
    while True:
        try:
            pipe = Client(address, family="AF_PIPE")
            break
        except FileNotFoundError as exc:
            if time.monotonic() >= deadline:
                raise RuntimeError("画廊服务未就绪，请重新启动。") from exc
            time.sleep(0.06)

    def leave():
        try:
            pipe.send_bytes(b"leave")
            reply = pipe.recv_bytes(16)
            return reply.decode() if reply in (b"running", b"unsaved") else None
        except (OSError, EOFError):
            return None  # the service process is already gone

    with pipe:
        if not pipe.poll(5) or pipe.recv_bytes(8) != b"ready":
            raise RuntimeError("画廊服务未就绪，请重新启动。")
        yield leave


@contextmanager
def host(make_server, data, port, address):
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError as exc:
            raise RuntimeError(
                f"端口 {port} 已占用。双端共用时，请将两个新版程序放在同一目录，"
                "或指定相同的 LUMINA_DATA。不同图库请设置不同的 LUMINA_PORT。"
            ) from exc
        server = make_server(data)
        worker = threading.Thread(target=server.run, kwargs={"sockets": [sock]})
        worker.start()
        try:
            deadline = time.monotonic() + 15
            while not server.started:
                if not worker.is_alive() or time.monotonic() > deadline:
                    raise RuntimeError("画廊本机服务启动失败，请检查端口和数据目录。")
                time.sleep(0.03)
            clients = Clients(server.config.app.state.prepare_desktop_exit)
            with Listener(address, family="AF_PIPE") as listener:
                acceptor = threading.Thread(
                    target=clients.accept, args=(listener,), daemon=True
                )
                with clients.join() as leave:
                    acceptor.start()
                    try:
                        yield leave
                    finally:
                        leave(force=True)
                        while worker.is_alive() and not clients.finished.wait(0.5):
                            pass  # the other edition still needs this process
                        # Unblock the Windows accept call before closing the pipe.
                        if acceptor.is_alive():
                            with Client(address, family="AF_PIPE"):
                                pass
                            acceptor.join(timeout=2)
        finally:
            server.should_exit = True
            worker.join()  # let uploads and SQLite writes finish


def run_client(make_server, data, port, edition, hidden, show):
    key = profile_id(data, port)
    address = rf"\\.\pipe\Lumina.v1.{key}"
    # Release the window's wake event *before* waiting for the last client,
    # so the user can reopen a closed UI while its process still hosts HTTP.
    with (
        ExitStack() as service,
        single_instance(f"{edition}.{key}", hidden) as activated,
    ):
        if activated is None:
            return
        owner = service.enter_context(single_instance(f"service.{key}", True))
        session = host(make_server, data, port, address) if owner else connect(address)
        show(service.enter_context(session), activated)
