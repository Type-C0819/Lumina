# Lumina 本机 MCP 接入

桌面版和 Web 版均支持 `--mcp`。以下以 `Lumina.exe` 为例；使用 Web 版时请改成 `Lumina-Web.exe`。两者指向同一图库时只需配置一个。

Lumina MCP 使用 stdio。本机 MCP 客户端直接启动同一个 Lumina 程序；不需要把生图结果经机器人外部接口中转。**MCP 生成请求仍可能消耗你所配置的上游服务额度**。Lumina 不会自动重试上游生图请求；只要上游响应成功，图片就先写进画廊，之后 MCP 返回作品编号和本机图片路径。

## 1. 准备

1. 先在 Lumina「生图工坊」填写图片 API 地址、API Key，保存并选择模型。
2. API Key 在 Windows 上用当前 Windows 用户的 DPAPI 加密后存进本机画廊数据库；MCP 不需要也不应该再次传 Key。
3. 保持 Lumina 数据目录与 MCP 客户端在同一 Windows 用户下可访问。

## 2. 配置 stdio 客户端

将可执行文件路径改成你实际使用的新版 Lumina 路径。常见 MCP 客户端配置格式如下：

```json
{
  "mcpServers": {
    "lumina": {
      "command": "C:\\Users\\你的用户名\\Documents\\ChatGPT\\画廊\\Lumina.exe",
      "args": ["--mcp"]
    }
  }
}
```

如果你是从 Python 代码运行源码版，可以把 `command` 改成 Python 路径，`args` 改为源码目录中的 `start.py` 和 `--mcp`。MCP 是独立进程，但读取同一个 `data/gallery.sqlite3` 与已加密 provider 配置；MCP 不会打开第二份图库。

## 3. 当前工具

- `generate_image`：使用已保存的图片服务生成，成功后自动归档。可传 `list_styles` 返回的 `id` 作为 `style_id`，微调正反词后仍按该画风归档；也可以使用唯一的画风名称或手动提供风格词；原创角色名称会应用同名自定义角色词条。返回作品 ID、参数和本机原图路径。
- `search_gallery`：按词语/角色搜索活动作品。
- `get_work`：读取作品详情和提示词。
- `list_styles`：读取画风库的正向/反向词配对。
- `list_characters`：读取画廊和原创角色词条中的角色名称。
- `search_my_prompts`：搜索我的角色、姿势、动作、场景、服装、表情和道具词条。
- `search_prompt_dictionary`：搜索随 Lumina 安装的离线提示词典，不访问外网。

> MCP 返回本机文件路径，适用于同一台电脑上的机器人/MCP Host。此本机 MCP 只开放 stdio，不会在局域网监听端口。
