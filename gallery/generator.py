"""Single-shot image requests for the studio and MCP. Never replay a paid POST."""

import base64
import ctypes
import http.client
import io
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from datetime import datetime

from fastapi import HTTPException

from .images import MAX_BYTES

_LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


class _KeepAliveRequest:
    def request(self, method, url, body=None, headers=None, **options):
        # urllib's do_open forcibly sets Connection: close *after* processing
        # Request headers. Override only that choice at the connection boundary.
        # Still one fresh socket per request, closed when its response is closed.
        headers = {**(headers or {}), "Connection": "keep-alive"}
        return super().request(method, url, body, headers, **options)


class _HTTPConnection(_KeepAliveRequest, http.client.HTTPConnection):
    pass


class _HTTPSConnection(_KeepAliveRequest, http.client.HTTPSConnection):
    pass


class _HTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_HTTPConnection, req)


class _HTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_HTTPSConnection, req, context=self._context)


class _DownloadProxyHandler(urllib.request.ProxyHandler):
    def proxy_open(self, req, proxy, type):
        # A download redirect can change between a remote and a local host.
        if urllib.parse.urlsplit(req.full_url).hostname in _LOCAL_HOSTS:
            return None
        return super().proxy_open(req, proxy, type)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def valid_base(base):
    try:
        url = urllib.parse.urlsplit(str(base).strip())
        _ = url.port
    except (ValueError, TypeError):
        raise HTTPException(422, "API 地址格式无效") from None
    if url.scheme not in ("https", "http") or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise HTTPException(422, "API 地址须为不含账号、查询参数或片段的 HTTP(S) 地址")
    if url.scheme == "http" and url.hostname not in _LOCAL_HOSTS:
        raise HTTPException(422, "外网 API 请使用 HTTPS；HTTP 仅允许本机服务")
    return url


def endpoint(base, suffix):
    url = valid_base(base)
    path = url.path.rstrip("/")
    if suffix == "images/generations":
        if not path.endswith("/images/generations"):
            path += "/images/generations"
    elif path.endswith("/images/generations"):
        path = path[: -len("/images/generations")].rstrip("/")
        path += "/models"
    elif not path.endswith("/models"):
        path += "/models"
    return urllib.parse.urlunsplit((url.scheme, url.netloc, path, "", ""))


def novelai_endpoint(base, suffix):
    url = valid_base(base)
    path = url.path.rstrip("/")
    if path.endswith("/ai/generate-image"):
        path = path[: -len("/ai/generate-image")].rstrip("/")
    if suffix == "generate":
        path += "/ai/generate-image"
    elif path.endswith("/v1/models"):
        pass
    elif path.endswith("/v1"):
        path += "/models"
    else:
        path += "/v1/models"
    return urllib.parse.urlunsplit((url.scheme, url.netloc, path, "", ""))


def upstream_error_hint(raw, key="", content_type=""):
    """Extract a short, credential-safe reason from an upstream error response."""
    text = ""
    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
        if isinstance(payload, dict):
            error = payload.get("error")
            if isinstance(error, dict):
                text = error.get("message") or error.get("detail") or error.get("type") or ""
            elif isinstance(error, str):
                text = error
            if not text:
                text = payload.get("detail") or payload.get("message") or payload.get("error_description") or ""
            if not text and isinstance(payload.get("errors"), list) and payload["errors"]:
                first = payload["errors"][0]
                text = first.get("message", "") if isinstance(first, dict) else str(first)
        elif isinstance(payload, str):
            text = payload
    except (ValueError, TypeError):
        if content_type.startswith("text/plain"):
            text = raw.decode("utf-8", errors="replace")
    text = re.sub(r"\s+", " ", str(text)).strip()
    if key:
        text = text.replace(key, "[密钥已隐藏]")
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*", r"\1[密钥已隐藏]", text)
    text = re.sub(r"(?i)(api[_ -]?key\s*[:=]\s*['\"]?)[^\s,;\"'<>]+", r"\1[密钥已隐藏]", text)
    return text[:240]


def _opener(url, follow):
    # Don't route local providers or their keys through the system proxy.
    handlers = [_HTTPHandler(), _HTTPSHandler()]
    if follow:
        handlers.append(_DownloadProxyHandler())
    else:
        handlers.append(NoRedirect())
        if urllib.parse.urlsplit(url).hostname in _LOCAL_HOSTS:
            handlers.append(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)


_LOG_LIMIT = 1024 * 1024
_log_lock = threading.Lock()


def _log_transfer(directory, record):
    # Never let a full disk or a locked log discard a paid response.
    try:
        line = json.dumps(record, separators=(",", ":")) + "\n"
        path = directory / "generation-transfer.log"
        with _log_lock:
            if path.exists() and path.stat().st_size + len(line) > _LOG_LIMIT:
                path.replace(directory / "generation-transfer.previous.log")
            with path.open("a", encoding="utf-8", newline="\n") as stream:
                stream.write(line)
    except (OSError, ValueError, TypeError):
        pass


def request(
    url, key, data=None, timeout=90, maximum=2 * 1024 * 1024, follow=False,
    accept="application/json", progress=None, *, log_dir=None,
):
    headers = {"Accept": accept, "User-Agent": "Lumina-Gallery/1.0"}
    body = None
    if key:
        headers["Authorization"] = "Bearer " + key
    if data is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method="POST" if body else "GET")
    opener = _opener(url, follow and body is None)
    started_at = datetime.now().astimezone().isoformat(timespec="milliseconds")
    start = time.monotonic()
    received = expected = None
    status = headers_ms = chunked = error_number = None
    outcome = "error"
    if progress:
        progress(None)
    try:
        with opener.open(req, timeout=timeout) as res:
            headers_ms = round((time.monotonic() - start) * 1000)
            status = res.status
            chunked = res.chunked
            received = 0
            if progress:
                progress(received)
            expected = res.length  # None for a chunked response or unknown size.
            if expected is not None and expected > maximum:
                outcome = "response_too_large"
                raise HTTPException(502, "图片服务响应过大")
            buf = io.BytesIO()
            while chunk := res.read1(min(64 * 1024, maximum + 1 - received)):
                received += len(chunk)
                if received > maximum:
                    outcome = "response_too_large"
                    raise HTTPException(502, "图片服务响应过大")
                buf.write(chunk)
                if progress:
                    progress(received)
            if expected is not None and received != expected:
                raise http.client.IncompleteRead(b"", expected - received)
            outcome = "ok"
            return res.headers.get("Content-Type", ""), buf.getvalue()
    except urllib.error.HTTPError as exc:
        headers_ms = round((time.monotonic() - start) * 1000)
        status = exc.code
        outcome = "HTTPError"
        with exc:
            try:
                raw_error = exc.read(8192)
            except (OSError, http.client.HTTPException):
                raw_error = b""
        received = len(raw_error)
        content_type = ""
        if exc.headers:
            content_type = exc.headers.get_content_type() if hasattr(exc.headers, "get_content_type") else exc.headers.get("Content-Type", "")
        hint = upstream_error_hint(raw_error, key, content_type)
        if exc.code == 403 and not hint:
            hint = "中转站拒绝请求，可能与 Key、模型权限或服务端访问策略有关"
        suffix = f"：{hint}" if hint else ""
        raise HTTPException(502, f"图片服务返回 HTTP {exc.code}{suffix}；请求没有自动重试") from None
    except (OSError, http.client.HTTPException) as exc:
        cause = exc.reason if isinstance(exc, urllib.error.URLError) else exc
        outcome = type(cause).__name__ if isinstance(cause, BaseException) else type(exc).__name__
        error_number = getattr(cause, "winerror", None) or getattr(cause, "errno", None)
        timeout_error = isinstance(cause, TimeoutError)
        if received is None:
            reason = "等待响应超时" if timeout_error else "连接失败或未收到响应头"
        else:
            reason = "接收数据超时" if timeout_error else "数据传输中断"
            reason += f"，已收到 {received:,} 字节"
        elapsed = time.monotonic() - start
        raise HTTPException(502, f"图片服务{reason}（{elapsed:.1f} 秒）；请求没有自动重试") from None
    finally:
        if log_dir is not None:
            # Allowlist only transport metadata. URLs (including signed URLs),
            # exception messages, prompts, headers and bodies may contain secrets.
            _log_transfer(log_dir, {
                "started_at": started_at,
                "operation": "generate" if body is not None else ("download" if follow else "models"),
                "initial_proxy": bool(req.has_proxy() or getattr(req, "_tunnel_host", None)),
                "status": status, "chunked": chunked, "expected": expected, "received": received,
                "headers_ms": headers_ms, "elapsed_ms": round((time.monotonic() - start) * 1000),
                "outcome": outcome, "error_number": error_number if isinstance(error_number, int) else None,
            })


def _protect_key(value):
    if not value:
        return ""
    raw = value.encode("utf-8")
    if __import__("os").name != "nt":
        return "base64:" + base64.b64encode(raw).decode("ascii")
    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_ubyte))]
    source = ctypes.create_string_buffer(raw)
    blob = Blob(len(raw), ctypes.cast(source, ctypes.POINTER(ctypes.c_ubyte)))
    output = Blob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    protect = crypt.CryptProtectData
    protect.argtypes = [ctypes.POINTER(Blob), ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(Blob)]
    protect.restype = ctypes.c_bool
    if not protect(ctypes.byref(blob), "Lumina image provider key", None, None, None, 0, ctypes.byref(output)):
        raise HTTPException(500, "Windows 无法加密 API Key；密钥没有保存")
    try:
        return "dpapi:" + base64.b64encode(ctypes.string_at(output.data, output.size)).decode("ascii")
    finally:
        kernel.LocalFree(output.data)


def _unprotect_key(value):
    if not value:
        return ""
    if value.startswith("base64:"):
        try:
            return base64.b64decode(value[7:], validate=True).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            raise HTTPException(500, "已保存的 API Key 无法读取") from None
    if not value.startswith("dpapi:"):
        return value
    if __import__("os").name != "nt":
        raise HTTPException(500, "该 API Key 使用 Windows 用户加密，需在原 Windows 账户中读取")
    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_ubyte))]
    try:
        raw = base64.b64decode(value[6:], validate=True)
        source = ctypes.create_string_buffer(raw)
        blob = Blob(len(raw), ctypes.cast(source, ctypes.POINTER(ctypes.c_ubyte)))
        output = Blob()
        description = ctypes.c_wchar_p()
        crypt = ctypes.WinDLL("crypt32", use_last_error=True)
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.LocalFree.argtypes = [ctypes.c_void_p]
        kernel.LocalFree.restype = ctypes.c_void_p
        unprotect = crypt.CryptUnprotectData
        unprotect.argtypes = [ctypes.POINTER(Blob), ctypes.POINTER(ctypes.c_wchar_p), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(Blob)]
        unprotect.restype = ctypes.c_bool
        if not unprotect(ctypes.byref(blob), ctypes.byref(description), None, None, None, 0, ctypes.byref(output)):
            raise ValueError
        try:
            return ctypes.string_at(output.data, output.size).decode("utf-8")
        finally:
            kernel.LocalFree(output.data)
            if description:
                kernel.LocalFree(description)
    except (ValueError, UnicodeDecodeError, OSError):
        raise HTTPException(500, "已保存的 API Key 无法用当前 Windows 用户解密") from None


def _profiles(raw):
    """Adapt legacy settings without re-encrypting keys or modifying the DB on read."""
    value = json.loads(raw or '{}')
    if 'profiles' in value:
        return value
    if 'protocol' not in value and 'nai.langbai.cc' in value.get('base_url', ''):
        value['protocol'] = 'novelai'
    return {'active': 'default', 'profiles': {'default': dict(value, name='默认服务')}}


def _profile(group, profile_id=None):
    key = profile_id or group['active']
    if key not in group['profiles']:
        raise HTTPException(409, '服务已删除，请重新选择')
    return group['profiles'][key]


def config_of(store, profile_id=None):
    group = _profiles(store.setting('generator_config'))
    cfg = _profile(group, profile_id)
    return {**cfg, 'api_key': _unprotect_key(cfg.get('api_key', ''))}


def public_config(config):
    return {'base_url': config.get('base_url', ''), 'model': config.get('model', ''),
            'protocol': config.get('protocol', 'openai'), 'response_format': config.get('response_format', 'auto'),
            'api_key_configured': bool(config.get('api_key'))}


def _summary(group):
    profiles = [dict(public_config(cfg), id=key, name=cfg['name'], models=cfg.get('models', []))
                for key, cfg in group['profiles'].items()]
    return {**public_config(_profile(group)), 'active': group['active'], 'profiles': profiles}


def profiles(store):
    return _summary(_profiles(store.setting('generator_config')))


def _draft(group, data):
    pid = data.get('profile_id')
    old = {} if pid == 'new' else _profile(group, pid)
    base = str(data.get("base_url", "")).strip()
    model = str(data.get("model", "")).strip()
    protocol = str(data.get("protocol", old.get("protocol", "openai")))
    response_format = str(data.get("response_format", "auto"))
    if len(base) > 2000 or len(model) > 256 or protocol not in ("openai", "novelai") or response_format not in ("auto", "b64_json", "url"):
        raise HTTPException(422, "请检查服务类型、API 地址、模型和响应格式")
    if base:
        if protocol == "novelai":
            novelai_endpoint(base, "generate")
        else:
            endpoint(base, "images/generations")
    key = str(data.get("api_key", "")).strip()
    if len(key) > 4096 or any(ch in key for ch in "\r\n"):
        raise HTTPException(422, "API Key 格式无效")
    if data.get("clear_key"):
        key = ""
    elif not key and old.get('api_key'):
        if base.rstrip('/') != old.get('base_url', '').rstrip('/') or protocol != old.get('protocol', 'openai'):
            raise HTTPException(422, '切换地址或协议后请重新输入密钥，或选择清除密钥')
        key = _unprotect_key(old['api_key'])
    return {"base_url": base, "model": model, "api_key": key, "protocol": protocol, "response_format": response_format}


def update_profiles(store, action, pid=None, data=None):
    with store.session(True) as db:
        group = _profiles(db.execute("SELECT value FROM settings WHERE key='generator_config'").fetchone()[0])
        items = group['profiles']
        pid = pid or group['active']
        if action == 'save':
            draft = _draft(group, data)
            if pid == 'new':
                pid = uuid.uuid4().hex
            old = items.get(pid, {})
            name = (data.get('name') or old.get('name', '新服务')).strip()
            if not name or any(p != pid and o['name'] == name for p, o in items.items()):
                raise HTTPException(422, '服务名称不能为空或重复')
            models = data.get('models') or []
            if any(not mid.strip() or len(mid) > 256 for mid in models):
                raise HTTPException(422, '模型 ID 无效')
            items[pid] = dict(draft, api_key=_protect_key(draft['api_key']), name=name, models=models)
            group['active'] = pid
        else:
            _profile(group, pid)
            if action == 'remove':
                del items[pid]
                if not items:
                    group = _profiles('{}')
                elif group['active'] == pid:
                    group['active'] = next(iter(items))
            elif action == 'activate':
                group['active'] = pid
            else:
                raise HTTPException(422, '未知服务操作')
        db.execute("UPDATE settings SET value=? WHERE key='generator_config'", (json.dumps(group, ensure_ascii=False),))
    return _summary(group)


def save_config(store, data):
    return update_profiles(store, 'save', data.get('profile_id'), data)


def test_profile(store, data):
    draft = _draft(_profiles(store.setting('generator_config')), data)
    return list_models(store, draft=draft)


def list_models(store, base_url='', protocol=None, *, draft=None):
    cfg = draft if draft is not None else config_of(store)
    if base_url and base_url.rstrip('/') != cfg.get('base_url', '').rstrip('/'):
        raise HTTPException(422, '地址变更时请重新输入密钥')
    base = str(base_url).strip() or cfg.get("base_url", "")
    key = cfg.get("api_key", "")
    protocol = str(protocol or cfg.get("protocol", "openai"))
    if not base:
        raise HTTPException(422, "请先填写 API 地址")
    url = novelai_endpoint(base, "models") if protocol == "novelai" else endpoint(base, "models")
    _, raw = request(url, key, timeout=20, maximum=4 * 1024 * 1024, log_dir=store.path)
    try:
        data = json.loads(raw)
        models = data.get("data", [])
        # Do not persist or display a relay's accidental credential echo as a model ID.
        result = sorted({item["id"].strip() for item in models
                         if isinstance(item, dict) and isinstance(item.get("id"), str)
                         and item["id"].strip() and len(item["id"]) <= 256
                         and not (key and (key == item["id"].strip() or (len(key) >= 6 and key in item["id"])))})
    except (ValueError, TypeError, AttributeError, KeyError):
        raise HTTPException(502, "模型接口返回格式无法识别") from None
    if not result:
        raise HTTPException(502, "模型接口没有返回可选模型；请核对服务类型、API 地址和 Key")
    return {"models": result}


def image_bytes(item, progress=None, *, log_dir=None):
    value = item.get("b64_json")
    if isinstance(value, str):
        try:
            if value.startswith("data:") and "," in value:
                value = value.split(",", 1)[1]
            raw = base64.b64decode(value, validate=True)
        except (ValueError, TypeError):
            raise HTTPException(502, "图片服务返回了无效的 Base64 图片") from None
        if len(raw) > MAX_BYTES:
            raise HTTPException(502, "单张返回图片超过 50 MB")
        return raw
    url = item.get("url")
    if isinstance(url, str):
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            raise HTTPException(502, "图片服务返回了无效图片地址")
        content_type, raw = request(
            url, "", timeout=60, maximum=MAX_BYTES, follow=True, accept="image/*",
            progress=progress, log_dir=log_dir,
        )
        if content_type and not content_type.startswith("image/"):
            raise HTTPException(502, "图片地址返回的不是图片")
        return raw
    raise HTTPException(502, "图片服务没有返回 b64_json 或图片 URL")


def novelai_images(raw, key=""):
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            images = []
            for item in archive.infolist():
                if item.is_dir() or not item.filename.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
                    continue
                if item.file_size > MAX_BYTES:
                    raise HTTPException(502, "单张返回图片超过 50 MB")
                image = archive.read(item)
                if image:
                    images.append(image)
            if images:
                return images
    except zipfile.BadZipFile:
        pass
    message = upstream_error_hint(raw[:8192], key)
    if message:
        raise HTTPException(502, f"NovelAI 中转返回错误：{message}")
    if raw.startswith(b"PK\x03\x04"):
        raise HTTPException(502, f"NovelAI 中转返回的 ZIP 不完整、损坏或不含图片（收到 {len(raw):,} 字节）；请求没有自动重试")
    raise HTTPException(502, "NovelAI 中转没有返回图片 ZIP；请求没有自动重试")


def _generation_fields(data, model, style_prompt, positive, negative, seed, params_text):
    return {
        "character_name": str(data.get("character_name", ""))[:240],
        "style_id": str(data.get("style_id", ""))[:64],
        "style_independent": bool(data.get("style_independent", False)),
        "style_name": str(data.get("style_name", ""))[:120],
        "style_prompt": style_prompt,
        "positive_prompt": positive,
        "negative_prompt": negative,
        "model": model,
        "seed": "" if seed is None else str(seed),
        "params": params_text,
    }


def image_ext(raw):
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "webp"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    return "jpg"


def archive_images(store, images, metadata, selected=None):
    selected = list(range(len(images))) if selected is None else sorted(set(selected))
    works = []
    for index in selected:
        if not isinstance(index, int) or index < 0 or index >= len(images):
            raise HTTPException(422, "候选图序号无效")
        item = images[index]
        raw = item["raw"]
        fields = dict(metadata)
        item_seed = item.get("seed")
        fields["seed"] = str(fields.get("seed", "") if item_seed is None else item_seed)
        title = f"生图 {fields.get('model', '图片')} {index + 1}"[:240]
        fields["title"] = title
        works.append(store.add(raw, title + "." + image_ext(raw), fields, "generated"))
    return works


def generate(store, data, preview_only=False, progress=None):
    cfg = config_of(store, data.get('profile_id'))
    protocol = str(cfg.get("protocol", "openai"))
    base = cfg.get("base_url", "")
    key = cfg.get("api_key", "")
    model = str(data.get("model", "")).strip() or cfg.get("model", "")
    style_prompt = str(data.get("style_prompt", "")).strip()
    positive = str(data.get("positive_prompt", "")).strip()
    negative = str(data.get("negative_prompt", "")).strip()
    size = str(data.get("size", "1024x1024"))
    count = data.get("n", 1)
    if not key:
        raise HTTPException(422, "请先在图片服务设置里填写并保存 API Key")
    if not base or not model:
        raise HTTPException(422, "请先配置 API 地址和模型")
    if not positive and not style_prompt:
        raise HTTPException(422, "请填写正向提示词或选择画风")
    if not re.fullmatch(r"(?:auto|[1-9]\d{0,4}x[1-9]\d{0,4})", size):
        raise HTTPException(422, "尺寸应为 WIDTHxHEIGHT 或 auto")
    if not isinstance(count, int) or isinstance(count, bool) or not 1 <= count <= 4:
        raise HTTPException(422, "每次最多生成 4 张")
    prompt = ", ".join(part for part in (style_prompt, positive) if part)
    seed_text = str(data.get("seed", "")).strip()
    seed = None
    steps = data.get("steps")
    scale = data.get("scale")
    if seed_text:
        try:
            seed = int(seed_text)
        except ValueError:
            raise HTTPException(422, "Seed 须为整数") from None
    params = {"size": size, "n": count}
    if steps is not None:
        if not isinstance(steps, int) or not 1 <= steps <= 200:
            raise HTTPException(422, "Steps 须为 1–200")
        params["steps"] = steps
    if scale is not None:
        if not isinstance(scale, (int, float)) or isinstance(scale, bool) or not 0 <= scale <= 100:
            raise HTTPException(422, "CFG/Scale 须为 0–100")
        params["scale"] = scale
    if seed is not None:
        params["seed"] = seed
    params_text = json.dumps(params, ensure_ascii=False)
    if protocol == "novelai":
        if size == "auto":
            raise HTTPException(422, "NovelAI 中转请使用宽×高尺寸")
        width, height = (int(part) for part in size.split("x", 1))
        if width % 64 or height % 64 or max(width, height) > 4096:
            raise HTTPException(422, "NovelAI 尺寸须为不超过 4096 的 64 倍数")
        if seed is not None and (seed < 0 or seed > 4294967295):
            raise HTTPException(422, "NovelAI Seed 须为 0–4294967295")
        native_steps = steps if steps is not None else 28
        native_scale = min(10, max(0, float(scale if scale is not None else 5)))
        parameters = {
            "params_version": 4,
            "width": width,
            "height": height,
            "scale": native_scale,
            "sampler": "k_euler_ancestral",
            "steps": native_steps,
            "n_samples": count,
            "seed": seed if seed is not None else 1,
            "noise_schedule": "native",
            "uc": negative,
            "negative_prompt": negative,
            "ucPreset": 0,
            "uc_preset": 0,
            "cfg_rescale": 0,
            "legacy": False,
            "legacy_v3_extend": False,
            "dynamic_thresholding": False,
            "skip_cfg_above_sigma": None,
            "qualityToggle": False,
            "quality_toggle": False,
            "tag_hint_qt": 0,
            "sm": False,
            "sm_dyn": False,
        }
        if model.startswith(("nai-diffusion-4", "nai-diffusion-5")):
            parameters["v4_prompt"] = {"caption": {"base_caption": prompt, "char_captions": []}, "use_coords": False, "use_order": True}
            parameters["v4_negative_prompt"] = {"caption": {"base_caption": negative, "char_captions": []}, "use_coords": False, "use_order": False, "legacy_uc": False}
        body = {"input": prompt, "model": model, "action": "generate", "parameters": parameters}
        _, response = request(
            novelai_endpoint(base, "generate"), key, body, timeout=240, maximum=128 * 1024 * 1024,
            accept="application/zip, application/octet-stream", progress=progress, log_dir=store.path,
        )
        raw_images = novelai_images(response, key)
    elif protocol == "openai":
        body = {"model": model, "prompt": prompt, "size": size, "n": count}
        if cfg.get("response_format") in ("b64_json", "url"):
            body["response_format"] = cfg["response_format"]
        if negative:
            body["negative_prompt"] = negative
        if seed is not None:
            body["seed"] = seed
        if steps is not None:
            body["steps"] = steps
        if scale is not None:
            body["scale"] = scale
        _, response = request(
            endpoint(base, "images/generations"), key, body, timeout=240, maximum=128 * 1024 * 1024,
            progress=progress, log_dir=store.path,
        )
        try:
            result = json.loads(response)
        except (ValueError, TypeError):
            raise HTTPException(502, "图片服务没有返回 JSON 图片结果；请求没有自动重试") from None
        if not isinstance(result, dict) or result.get("error") or result.get("success") is False:
            raise HTTPException(502, "图片服务返回错误结果；请求没有自动重试")
        items = result.get("data")
        if not isinstance(items, list) or not items or len(items) > count:
            raise HTTPException(502, "图片服务返回张数无效；请求没有自动重试")
        raw_images = [image_bytes(item, progress, log_dir=store.path) for item in items if isinstance(item, dict)]
    else:
        raise HTTPException(422, "未知图片服务类型")
    if not raw_images or len(raw_images) > count:
        raise HTTPException(502, "图片服务返回张数无效；请求没有自动重试")
    images = [{"raw": raw, "seed": seed} for raw in raw_images]
    metadata = _generation_fields(data, model, style_prompt, positive, negative, seed, params_text)
    if preview_only:
        return {"images": images, "metadata": metadata, "submitted": True, "automatically_retried": False}
    works = archive_images(store, images, metadata)
    return {"works": works, "submitted": True, "automatically_retried": False}
