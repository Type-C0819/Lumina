# 离线词典

公共法典和个人图库是分开的。私有协作仓库包含两份词条快照，程序在本机建立用于搜索的 SQLite 索引。这里的文件不包含「我的词库」、作品、书签或接口配置。

| 文件 | 本次条数 | 用途 |
| --- | ---: | --- |
| `grimoire.jsonl.gz` | 18,961 | 默认随源码提供的配方，含成人向内容。保留 [Grimoire 许可](LICENSE.grimoire)。 |
| `danbooru.jsonl.gz` | 342,177 | 与受邀协作者共享的中文标签词典，含角色、画师、作品等标签。Windows 打包时可选择是否内置。 |
| `catalog.sqlite3` | 取决于本机版本 | 已有的本机索引，优先于自动缓存。不要提交此文件。 |
| `.cache/` | — | 根据快照内容生成的缓存。关闭画廊和 MCP 后可以清理，后续查词会重建。 |

## 为什么不直接提交数据库？

当前完整索引占 93.35 MiB。按 [GitHub 的大文件说明](https://docs.github.com/zh/repositories/working-with-files/managing-large-files/about-large-files-on-github)，这个大小能用 Git 推送，但会触发大文件警告，也超过网页直接上传的限制。去掉可重建的检索列和索引后，配方与标签两份压缩文件合计约 9.97 MiB。按来源分开存放，更新配方时也不需要重新提交整个数据库。

## 给使用者

**源码版**：从干净的仓库启动，无需额外配置。第一次查词会自动建库，也可以在已安装依赖的项目根目录执行下列命令，提前生成索引并打印收录数量：

```powershell
.\.venv\Scripts\python.exe -m gallery.lexicon
```

仓库已包含两份词典快照。程序会自动读取 `danbooru.jsonl.gz` 和 `grimoire.jsonl.gz`，第一次查词时一并建立本地索引；当前合计 **361,138 条**。如果已经存在 `catalog.sqlite3`，它仍然优先；要试用快照而不改旧库，可先设置 `$env:LUMINA_LEXICON = '.work/snapshot-test'`，再执行上面的命令并从同一终端启动画廊。

**Windows 单文件版**：直接读 EXE 内置词典，不读取源码快照。要覆盖内置词典，可将可信的 `catalog.sqlite3` 和对应许可放在 `Lumina.exe` 旁的 `lexicon/` 下并重启。配置 `LUMINA_LEXICON` 时，请将其指向含索引的目录。平时无需点击「同步词典」。

## 给维护者

### 从外部数据更新

仅当你持有两套原始数据并准备重新编制词典时，才需要下面的环境变量。两者应成对设置，不要把真实的个人路径写进项目代码。

- `LUMINA_GRIMOIRE`：包含 `grimoire-sfw.json.gz` 与 `LICENSE.grimoire` 的文件夹。
- `LUMINA_DANBOORU`：包含 `manifest.json`、`characters.jsonl`、`artists.jsonl` 和 `tags/*.jsonl` 的文件夹。构建时会核对分片清单、文件摘要和分类计数。

```powershell
# 将两个示例路径改为实际目录；把试建结果放在 .work，避免覆盖正在使用的词典。
$env:LUMINA_GRIMOIRE = 'D:\datasets\grimoire'
$env:LUMINA_DANBOORU = 'D:\datasets\danbooru'
$env:LUMINA_LEXICON = '.work/new-lexicon'
.\.venv\Scripts\python.exe -m gallery.lexicon
```

从这个终端启动的画廊或 MCP 会使用同一输出目录。两个源目录都配置好后，「同步词典」会重新读取本地原始文件，不访问网络。新开终端即可恢复默认设置。若要替换已有索引，请先关闭相关进程、备份旧文件，并一起更新许可。

### 更新仓库中的压缩文件

核实新索引的条数和来源后，在项目根目录执行下列命令。它会从刚才试建的完整词典导出两份快照，替换 `lexicon/` 中的同名文件，不改动原来的 `catalog.sqlite3`。如需从当前项目的 `lexicon/catalog.sqlite3` 导出，省略 `--source-dir` 即可。

```powershell
.\.venv\Scripts\python.exe tools\export_lexicon.py --source-dir .work/new-lexicon
```

两份快照都使用 UTF-8 JSON Lines 格式，首行记录来源、格式版本和条数，其余每行依次保存分类、版本、目录、标题、提示词、作品和别名。检索字段和书签标识会在建库时还原。

更新前后都要检查来源、计数和许可文件，运行 `.\.venv\Scripts\python.exe -m unittest discover tests -p test_lexicon.py` 和 `npm.cmd run test:ui -- lexicon.spec`。不要把词典来源文件或个人数据库复制到 `public/`。

### 共享与发布

两份快照均从原有的 `catalog.sqlite3` 导出。Grimoire 的 MIT 许可只适用于配方。Danbooru 中文标签的本地清单记录了源表、分类和校验值，未注明下载地址或许可，尚无法核实译名和别名的来源。请将这份快照留在私有协作仓库中，不要对外转发。若计划公开仓库，先核实授权与署名要求；如果无法确认，应从不含该快照及其提交历史的副本发布。

Windows 打包默认只将 Grimoire 放入 EXE。如需为团队内部测试打包全部 361,138 条词条，可在项目根目录执行：

```powershell
.\package_windows.ps1 -Python .\.venv\Scripts\python.exe -IncludeDanbooru
```
