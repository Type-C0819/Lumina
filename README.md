# Lumina · 私人 AI 画廊

Lumina 把 AI 作品的原图、提示词和生成参数保存在一起。想复用一幅图的画风时，可以从作品详情取回风格词和反向词，换一个主体重新生成，再把两次的结果并排对比。

**整理作品和查词都可离线完成。** 只有在你主动连接图片服务、请求模型列表或生成图片时，才需要访问相应服务。多人协作指的是共同开发代码，每个人的图库仍留在自己的电脑上。

[使用指南](docs/使用指南.md) · [从源码运行](#从源码运行) · [离线词典](lexicon/README.md) · [MCP 接入](MCP接入.md) · [机器人接口](机器人接入.md)

![Lumina 画廊首页，展示精选作品和内置示例](preview/gallery.jpg)

## 可以做什么

| 场景 | 操作 |
| --- | --- |
| 整理作品 | 拖入或粘贴图片，读取常见 WebUI、ComfyUI、NovelAI 元数据。按角色收纳，不用把标题改成相同的名字。 |
| 找回画风 | 按标题、标签、模型、Seed 或提示词搜索。将风格正向词和反向词成对保存，避免复用时漏掉一段。 |
| 比较效果 | 选两张图并排查看，或拖动分界线对比画面，同时核对提示词和生成参数。 |
| 管理提示词 | 公共法典、我的词库和画风库可分三栏混搭。划选提示词后右键指定栏位，或按住 Ctrl 右键直接追加。[悬浮组装器](docs/使用指南.md#悬浮提示词组装器)支持快速圆盘、完整面板、固定侧栏及多方案保存。 |
| 生成图片 | 「生图工坊」可切换不同服务，保留跨页草稿，支持连续生成、单图查看和多图对比。底部历史栏保留最近 100 张候选图。勾选后点「存入画廊」填写标题再入库。上游服务可能计费。 |

| [按角色收纳](preview/character.jpg) | [对照两幅作品](preview/compare.jpg) |
| :---: | :---: |
| ![角色组里的独立作品](preview/character.jpg) | ![画面对比及参数](preview/compare.jpg) |

## 工作模式

点击顶部公文包图标，或在「设置 → 画廊偏好」开启。绿色盾牌表示已开启。工作模式保存在图库中，桌面窗口和浏览器会自动同步。切换前请保存未提交的编辑；打开的查看器、临时提示词组合和表单会重置。退出需确认，原图、提示词和书签不会被删除。

- 画廊、精选、收藏、画风库、回收站、生图历史和候选图按作品资料过滤。公共法典隐藏成人向分类，搜索、书签、编辑器查词和「我的词库」也会过滤相关条目。
- 本地检查分类、文件名、标题、标签、备注、画风和正向提示词等，不把反向提示词里的排除项当作成人标记。**不分析图片像素，可能漏判或误判**。可在作品编辑器勾选「工作模式隐藏」，或批量添加 `NSFW` 标签；个人词条可在备注中写 `NSFW`。
- 工作模式用于屏幕展示，不是访问锁。完整备份、磁盘文件、机器人和 MCP 接口不受影响。工坊会在提交前拦截匹配的成人向提示词。

## 使用 Windows 版

两个压缩包都能单独使用，不需要安装 Python 或 Node.js。解压到可写目录运行，升级前请先退出旧版托盘服务并备份 `data/`。

| 版本 | 压缩包 | 启动方式 |
| --- | --- | --- |
| 桌面版 | `Lumina-Desktop.zip` | 双击 `Lumina.exe`，使用独立 Windows 窗口，需要 Microsoft Edge WebView2 运行时。再次启动会唤醒已有窗口。 |
| Web 版 | `Lumina-Web.zip` | 双击 `Lumina-Web.exe`，在默认浏览器打开，不需要 WebView2。关闭网页不停止服务，退出请用托盘菜单「退出 Web 版」。 |

**同时使用**：将两个 EXE 放在同一文件夹，分别双击，启动顺序不限。两端共用一个本机服务和同一份 `data/`，可分别从各自的托盘退出，最后一端退出时才停止服务。先启动的程序提供本次会话的静态资源、内置词典和生图服务，请使用同一次打包的两个版本。分开放置时可给两个程序指定相同的 `LUMINA_DATA` 绝对路径与 `LUMINA_PORT`；不同图库需使用不同端口。

- **仅从桌面版临时访问网页**：用托盘「在浏览器中打开」或「设置 → 桌面应用 → 打开网页版」，不必再装 Web 版。此时网页本身不持有服务，离开桌面窗口请选择「收至托盘」。
- **桌面操作**：在「设置 → 桌面应用」创建快捷方式、打开数据目录或收至托盘。Ctrl+O 导入图片，Ctrl+1～5 切换栏目，Ctrl+, 打开设置，F11 切换全屏。
- **退出和托盘**：点 × 或按 Alt+F4 可选「收至托盘」「直接退出」或「取消」。双击桌面版托盘图标恢复窗口；右键选「退出画廊」不再弹出选择框。最后一端退出时会保护进行中的生图和未写入历史的候选图。
- **其他启动方式**：`--tray` 隐藏启动；`--browser` 以 Web 版方式运行；`--no-browser` 只启动本机服务；`--mcp` 通过 stdio 运行。WebView2 不可用时也可执行 `.\Lumina.exe --browser`。
- **数据**：作品、收藏、词库、工作模式和生图任务共享。窗口位置和 WebView2 配置存于 `%LOCALAPPDATA%\Lumina`，按图库路径和端口隔离。组装方案、工坊草稿、词典书签和视图偏好由两端分别保存，不在图库 ZIP 里。请避免两端同时修改同一条目。

首次打开是空图库。想先试用，可在「设置 → 画廊偏好 → 内置示例」中选择「始终显示」，查看 24 幅示例。具体操作见[随包说明](友享版说明.txt)和[使用指南](docs/使用指南.md)。

**GitHub 的源码 ZIP 不含 EXE。** 如果下载的是源码，按下面的步骤启动。

## 从源码运行

开发环境：Python 3.12、Node.js 24 和 npm。接受仓库邀请后，在 Windows PowerShell 中使用有访问权限的 GitHub 账号克隆项目：

```powershell
git clone https://github.com/Type-C0819/Lumina.git
cd Lumina
```

在项目根目录安装依赖、构建前端并启动画廊：

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
npm.cmd ci
npm.cmd run build
.\.venv\Scripts\python.exe start.py
```

Windows 默认显示独立桌面窗口，也可双击 `启动画廊.bat`。在另一个终端运行 `.\.venv\Scripts\python.exe start_web.py` 可同时使用 Web 版。其他系统或指定 `--browser` 时改用浏览器打开 `http://127.0.0.1:39217/`。不要直接打开 `dist/index.html`。启动前请先退出同端口的旧版托盘服务。

### 修改前端与后端

保留 Python 服务，在第二个终端执行 `npm.cmd run dev`，打开 Vite 打印的地址。前端修改会热更新；修改 Python 文件后需重启后端。直接使用 `39217` 端口查看前端改动时，先重新执行 `npm.cmd run build`。

- [src/](src/)：React、TypeScript 和样式；[public/](public/)：字体、图标等静态资源。
- [gallery/](gallery/)：FastAPI 接口、图片解析、SQLite 存储、词典和生图服务；[start.py](start.py) 是启动入口。
- [tests/](tests/)：Python 单元测试和 Playwright 浏览器测试；[examples/](examples/)：客户端示例。

### 离线词典

源码仓库包含 **361,138 条离线词条**：18,961 条 Grimoire 配方（部分含成人内容），以及 342,177 条 Danbooru 中文标签，涵盖角色、画师、作品和通用标签。第一次打开「提示词典」或通过 MCP 查词时，程序会从两份压缩快照自动建立本地索引，无需下载数据库或配置个人目录。

已有的 `lexicon/catalog.sqlite3` 会优先于仓库快照。中文标签来自 ffdkj 的《Danbooru Tag 中英文对照表》。数据处理、更新和分发说明见[离线词典](lexicon/README.md)。

### 本机配置和隐私

| 环境变量 | 默认值与用途 |
| --- | --- |
| `LUMINA_DATA` | `data/`，保存个人原图、缩略图、图库数据库和服务配置。开发时建议设为 `.work/dev-data`，与日常图库隔离。 |
| `LUMINA_PORT` | `39217`，只监听 `127.0.0.1`。修改端口后，热更新模式还要同步调整 [Vite 代理](vite.config.ts)。 |
| `LUMINA_LEXICON` | `lexicon/`，指定本机词典索引和缓存目录，与个人图库分开。 |

可在启动前设置 `$env:LUMINA_DATA = '.work/dev-data'`，再运行 `.\.venv\Scripts\python.exe start.py --no-browser`，只启动后端服务，不自动打开网页。

- **备份**：在「设置 → 数据备份」导出个人作品、我的词条和画风预设。ZIP 未加密，不含回收站、示例和接口密钥。不要把 `data/`、备份、真实密钥或私人截图提交到仓库。
- **生图**：生成请求会把提示词和参数发给你配置的服务。Windows 版使用当前用户的 DPAPI 保护图片服务密钥；非 Windows 源码环境仅用 Base64 编码，不是加密。
- **集成**：[MCP](MCP接入.md) 使用本机 stdio，生成成功后直接归档；[机器人 HTTP 接口](机器人接入.md) 默认关闭，启用后可用 [Python 示例](examples/lumina_client.py) 上传和查询作品。不要将服务端口暴露到公网。

## 测试与协作

下面的命令沿用前面的虚拟环境。界面测试需要本机安装 Google Chrome，并使用已构建的 `dist/`。每组单独启动，使用 `39219` 端口和 `.work/` 下的临时图库。

```powershell
.\.venv\Scripts\python.exe -m unittest discover tests -v
$env:Path = "$PWD\.venv\Scripts;$env:Path"
npm.cmd run test:ui -- dual.spec
npm.cmd run test:ui -- gallery.spec
npm.cmd run test:ui -- titles.spec
npm.cmd run test:ui -- generator.spec
npm.cmd run test:ui -- lexicon.spec
```

每项改动从最新的 `main` 新建一个分支，例如 `git switch -c feat/gallery-filter`。提交前运行前端构建和相关测试，用 `git diff --cached --stat` 检查暂存文件。Pull Request 请写清改动目的、复现或验证步骤；界面变更请使用示例图库截图。更新前端依赖时一并提交 `package-lock.json`。

## 打包 Windows 版

在 Windows 上创建好虚拟环境并执行过 `npm.cmd ci` 后运行：

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-windows.txt
.\package_windows.ps1 -Python .\.venv\Scripts\python.exe
```

默认只打包 Grimoire 配方。需要完整词典时，在脚本命令末尾加上 `-IncludeDanbooru`。脚本会把所选词典的许可原文嵌入 EXE，并在 ZIP 中附上可单独阅读的副本。

脚本只构建一次前端和词典索引，默认在 `发布\` 下同时生成 `Lumina.exe`、`Lumina-Desktop.zip` 与 `Lumina-Web.exe`、`Lumina-Web.zip`。Web 版使用单独入口并排除桌面运行组件。两个 ZIP 各只含对应的 EXE、说明和许可。可用 `-OutputDir` 指定输出目录；如果只需单端，使用 `-Edition Desktop` 或 `-Edition Web`，此时可以另设 `-ZipPath`。例如：

```powershell
.\package_windows.ps1 -Python .\.venv\Scripts\python.exe -IncludeDanbooru -OutputDir '发布\双端版'
.\package_windows.ps1 -Python .\.venv\Scripts\python.exe -Edition Web -ZipPath '发布\仅网页版.zip'
```

脚本不读取开发者的图库或已有词典数据库。只分发生成的 ZIP，不要打包整个工作目录。发布文件适合放在 GitHub Releases，不随源码提交。

## 素材与许可

- 示例图来自标注为 CC0 的 `mirav/anime-synthetics`，逐图来源见 [samples/CREDITS.md](samples/CREDITS.md)。配套提示词是演示用描述，并非原始生成参数。
- 字体许可：[Manrope](public/fonts/Manrope-OFL.txt)、[Noto Serif SC](public/fonts/SerifSC-OFL.txt)。
- Grimoire 配方：Copyright (c) 2026 缪缪的小水泡，[MIT 许可](lexicon/LICENSE.grimoire)。
- Danbooru 中文标签：[ffdkj / Danbooru Tag 中英文对照表](https://github.com/ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table)，Copyright (c) 2026 ffdkj，[MIT 许可](lexicon/LICENSE.danbooru)。

分发词典或包含词典的构建产物时，请保留对应的版权声明和许可全文。以上许可仅适用于各自的第三方内容，Lumina 源码尚未指定许可证。
