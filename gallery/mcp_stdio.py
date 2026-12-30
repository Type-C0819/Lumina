"""Small stdio MCP surface for Lumina's single local gallery/generation service."""
import json
import sys
from pathlib import Path

from .generator import generate
from .lexicon import Lexicon, Lookup
from .store import Store

PROTOCOLS = {"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

TOOLS = [
    {"name": "generate_image", "description": "Generate images with Lumina's saved provider settings. Each accepted request is sent once (never automatically retried); successful bytes are saved into the Lumina gallery before returning.", "inputSchema": {"type": "object", "properties": {"prompt": {"type": "string", "description": "Subject, action and scene prompt; kept separate from the optional style preset."}, "negative_prompt": {"type": "string"}, "style_id": {"type": "string"}, "style_name": {"type": "string"}, "style_prompt": {"type": "string"}, "character_name": {"type": "string"}, "model": {"type": "string"}, "size": {"type": "string", "description": "WIDTHxHEIGHT or auto"}, "n": {"type": "integer", "minimum": 1, "maximum": 4}, "seed": {"type": "string"}, "steps": {"type": "integer", "minimum": 1, "maximum": 200}, "scale": {"type": "number", "minimum": 0, "maximum": 100}}, "required": ["prompt"]}},
    {"name": "search_gallery", "description": "Search active Lumina gallery works by title, prompt, model, character or tags. Returns work IDs and local paths, not image bytes.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "character_name": {"type": "string"}, "limit": {"type": "integer", "minimum": 1, "maximum": 50}}}},
    {"name": "get_work", "description": "Read metadata and prompt fields for one Lumina work ID.", "inputSchema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}},
    {"name": "list_styles", "description": "List saved paired positive/negative style presets and styles inferred from gallery works.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}},
    {"name": "list_characters", "description": "List known character names in active gallery works and personal prompt entries.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}},
    {"name": "search_my_prompts", "description": "Search the user's locally saved character, pose, action, scene, outfit, expression and prop prompt entries.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "kind": {"type": "string"}}}},
    {"name": "search_prompt_dictionary", "description": "Search Lumina's bundled read-only prompt dictionary. No external network is used.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "kind": {"type": "string", "enum": ["", "book", "general", "artist", "series", "character", "meta"]}, "limit": {"type": "integer", "minimum": 1, "maximum": 30}}, "required": ["query"]}},
]


def _text(value):
    return {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}]}


def _error(message):
    return {"content": [{"type": "text", "text": str(message)}], "isError": True}


def _dispatch(store, catalog, name, args):
    if name == "generate_image":
        data = {"positive_prompt": str(args.get("prompt", "")), "negative_prompt": str(args.get("negative_prompt", "")), "style_name": str(args.get("style_name", "")), "style_prompt": str(args.get("style_prompt", "")), "character_name": str(args.get("character_name", "")), "model": str(args.get("model", "")), "size": str(args.get("size", "1024x1024")), "n": args.get("n", 1), "seed": str(args.get("seed", "")), "steps": args.get("steps"), "scale": args.get("scale")}
        style_id = str(args.get("style_id", ""))
        if style_id or (data["style_name"] and not data["style_prompt"]):
            matches = [s for s in store.styles() if (s["id"] == style_id if style_id else
                       s["name"].casefold() == data["style_name"].casefold())]
            if len(matches) > 1 or (style_id and not matches):
                raise ValueError("请指定有效且唯一的画风 ID")
            if matches:
                style = matches[0]
                data.update(style_id=style["id"], style_name=style["name"])
                if not data["style_prompt"]:
                    data["style_prompt"] = style["prompt"]
                    if not data["negative_prompt"]:
                        data["negative_prompt"] = style.get("negative_prompt", "")
        if data["character_name"]:
            character = next((item for item in store.personal_prompts(kind="character") if item["name"].casefold() == data["character_name"].casefold()), None)
            if character:
                data["positive_prompt"] = ", ".join(part for part in (character.get("positive_prompt", ""), data["positive_prompt"]) if part)
                data["negative_prompt"] = ", ".join(part for part in (character.get("negative_prompt", ""), data["negative_prompt"]) if part)
        result = generate(store, data)
        for work in result["works"]:
            work["local_path"] = str(store.file(work).resolve())
        return result
    if name == "search_gallery":
        query = str(args.get("query", "")).casefold().strip()
        character = str(args.get("character_name", "")).casefold().strip()
        limit = max(1, min(50, int(args.get("limit", 20))))
        with store.session() as db:
            works = store.rows(db)
        results = []
        for work in works:
            if work.get("deleted_at"):
                continue
            haystack = json.dumps(work, ensure_ascii=False).casefold()
            if query and query not in haystack:
                continue
            if character and character not in work.get("character_name", "").casefold():
                continue
            results.append({key: work.get(key) for key in ("id", "title", "character_name", "style_id", "style_name", "style_prompt", "positive_prompt", "negative_prompt", "model", "seed", "tags", "created_at")})
            results[-1]["local_path"] = str(store.file(work).resolve())
            if len(results) >= limit:
                break
        return {"items": results, "count": len(results)}
    if name == "get_work":
        work = store.one(str(args.get("id", "")))
        result = dict(work)
        result["local_path"] = str(store.file(work).resolve())
        return result
    if name == "list_styles":
        q = str(args.get("query", "")).casefold().strip()
        values = store.styles()
        if q:
            values = [item for item in values if q in json.dumps(item, ensure_ascii=False).casefold()]
        return {"styles": [{key: item.get(key) for key in ("id", "name", "prompt", "negative_prompt")} | {"work_count": len(item.get("works", []))} for item in values]}
    if name == "list_characters":
        q = str(args.get("query", "")).casefold().strip()
        values = set(item["character_name"].strip() for item in store.snapshot()["works"] if item.get("character_name", "").strip())
        values.update(item["name"] for item in store.personal_prompts(kind="character"))
        names = sorted(name for name in values if not q or q in name.casefold())
        return {"characters": names}
    if name == "search_my_prompts":
        return {"items": store.personal_prompts(str(args.get("query", ""))[:200], str(args.get("kind", ""))[:24])}
    if name == "search_prompt_dictionary":
        lookup = Lookup(query=str(args.get("query", ""))[:200], kind=str(args.get("kind", "")), limit=max(1, min(30, int(args.get("limit", 20)))))
        return catalog.search(lookup)
    raise ValueError("Unknown tool")


def serve(directory):
    store = Store(directory)
    catalog = Lexicon()
    listed = TOOLS
    for line in sys.stdin:
        message = None
        try:
            message = json.loads(line)
            if not isinstance(message, dict):
                continue
            ident = message.get("id")
            method = message.get("method", "")
            params = message.get("params") if isinstance(message.get("params"), dict) else {}
            if method.startswith("notifications/"):
                continue
            if method == "initialize":
                requested = params.get("protocolVersion", "2025-03-26")
                result = {"protocolVersion": requested if requested in PROTOCOLS else "2025-03-26", "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "lumina-gallery", "title": "Lumina Gallery", "version": "1.1.0"}, "instructions": "Lumina is a local gallery. Generated image requests are not automatically retried, and successful images are saved to the gallery before tool results are returned."}
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": listed}
            elif method in ("resources/list", "resources/templates/list", "prompts/list"):
                result = {"resources": []} if method == "resources/list" else {"resourceTemplates": []} if method == "resources/templates/list" else {"prompts": []}
            elif method in ("logging/setLevel", "completion/complete"):
                result = {}
            elif method == "tools/call":
                name = str(params.get("name", ""))
                args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
                try:
                    tool_result = _text(_dispatch(store, catalog, name, args))
                except Exception as exc:
                    tool_result = _error(getattr(exc, "detail", str(exc)))
                result = tool_result
            else:
                if ident is None:
                    continue
                response = {"jsonrpc": "2.0", "id": ident, "error": {"code": -32601, "message": "Method not found"}}
                sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
                sys.stdout.flush()
                continue
            if ident is not None:
                sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": ident, "result": result}, ensure_ascii=False) + "\n")
                sys.stdout.flush()
        except Exception as exc:
            try:
                sys.stderr.write("Lumina MCP request error: " + str(exc) + "\n")
                sys.stderr.flush()
                if isinstance(message, dict) and message.get("id") is not None:
                    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32600, "message": "Invalid request"}}, ensure_ascii=False) + "\n")
                    sys.stdout.flush()
            except Exception:
                continue
