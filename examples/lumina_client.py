"""同机 QQ 机器人的异步接入示例。依赖：pip install httpx。"""

import asyncio
import os
from typing import Any

import httpx


class GalleryError(Exception):
    def __init__(self, status: int, detail: str):
        self.status = status
        super().__init__(detail)


class Lumina:
    def __init__(self, token: str | None = None, port: int = 39217):
        key = token or os.getenv("LUMINA_TOKEN")
        if not key:
            raise ValueError("请先从画廊设置生成密钥，再配置 LUMINA_TOKEN")
        self.url = f"http://127.0.0.1:{port}/api/v1/"
        self.headers = {"Authorization": "Bearer " + key}

    async def _call(self, route: str, **kwargs: Any) -> httpx.Response:
        method = "POST" if "files" in kwargs else "GET"
        try:
            async with httpx.AsyncClient(
                timeout=60, trust_env=False, headers=self.headers
            ) as client:
                response = await client.request(method, self.url + route, **kwargs)
        except httpx.HTTPError as exc:
            raise GalleryError(0, "暂时无法连接到本机画廊") from exc
        if not response.is_success:
            try:
                detail = response.json()["detail"]
            except (ValueError, KeyError, TypeError):
                detail = "画廊服务暂时不可用"
            raise GalleryError(response.status_code, str(detail))
        return response

    async def save(
        self,
        raw: bytes,
        *,
        filename: str = "image.png",
        character_name: str | None = None,
        character_auto: bool = True,
        **fields: Any,
    ) -> dict:
        """传入绘图模块输出的原图字节；未提供的参数允许从图片元数据提取。"""
        if character_name is not None:
            fields["character_name"] = character_name
            if not character_auto:
                fields["character_auto"] = "false"
        if isinstance(fields.get("tags"), list):
            import json

            fields["tags"] = json.dumps(fields["tags"], ensure_ascii=False)
        data = {k: str(v) for k, v in fields.items() if v is not None}
        result = await self._call("works", data=data, files={"file": (filename, raw)})
        return result.json()

    async def styles(self, q: str = "", **filters: Any) -> dict:
        return (await self._call("styles", params={"q": q, **filters})).json()

    async def works(self, q: str = "", **filters: Any) -> dict:
        return (await self._call("works", params={"q": q, **filters})).json()

    async def lexicon(self, query: str = "", **filters: Any) -> dict:
        return (await self._call("lexicon", params={"query": query, **filters})).json()

    async def prompts(self, query: str = "", **filters: Any) -> dict:
        return (await self._call("prompts", params={"query": query, **filters})).json()

    async def characters(self, query: str = "", **filters: Any) -> dict:
        return (await self._call("characters", params={"query": query, **filters})).json()

    async def image(self, work_id: str, *, thumbnail: bool = True) -> bytes:
        if len(work_id) != 32 or any(ch not in "0123456789abcdef" for ch in work_id):
            raise ValueError("请使用画廊返回的作品 ID")
        return (
            await self._call(f"works/{work_id}/{'thumb' if thumbnail else 'original'}")
        ).content


async def check():
    try:
        styles = await Lumina().styles(limit=1)
        print(f"画廊已连接，个人画风 {styles['total']} 种。")
    except (GalleryError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    asyncio.run(check())
