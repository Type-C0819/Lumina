import { desktop, desktopAction, onDownloadFolderChosen } from './desktop'
import { Select } from './Select'
import { orbDefaults, useAssembly } from './assembly'
import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  ArrowUpFromLine,
  Bot,
  Database,
  HardDrive,
  AppWindow,
  FolderOpen,
  Globe,
  MonitorDown,
  SquareArrowOutUpRight,
  LoaderCircle,
  Monitor,
  WandSparkles,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import {
  api,
  backup,
  bytes,
  characterOf,
  Close,
  Confirm,
  CopyButton,
  date,
  errorText,
  form,
  image,
  Modal,
  useGallery,
} from './core'

type Props = {
  requestMode: () => void
  showTrash: boolean
  close: () => void
  play: boolean
  setPlay: (v: boolean) => void
  showHero: boolean
  setHero: (v: boolean) => void
  quiet: boolean
  setQuiet: (v: boolean) => void
}
const tabs = [
  ['画廊偏好', Monitor],
  ['数据备份', Database],
  ['回收站', Trash2],
  ['机器人接口', Bot],
  ['MCP 接入', WandSparkles],
] as const
function Toggle({
  on,
  set,
  title,
  desc,
}: {
  on: boolean
  set: (v: boolean) => void
  title: string
  desc: string
}) {
  return (
    <button role="switch" aria-checked={on} className="toggle spread" onClick={() => set(!on)}>
      <span>
        <b>{title}</b>
        <small>{desc}</small>
      </span>
      <i />
    </button>
  )
}
export function Preferences({
  showTrash,
  requestMode,
  close,
  play,
  setPlay,
  showHero,
  setHero,
  quiet,
  setQuiet,
}: Props) {
  const { prefs, savePrefs, open } = useAssembly()
  const [tab, choose] = useState(showTrash ? 2 : 0)
  const { snapshot, refresh, notify, change } = useGallery()
  const [confirm, ask] = useState<{ text: string; ok: string; run: () => void } | null>(null)
  const [token, show] = useState('')
  const [busy, setBusy] = useState(false)
  const [folderDraft, setFolderDraft] = useState<string>()
  const folder = folderDraft ?? snapshot.download_dir
  useEffect(() => onDownloadFolderChosen(setFolderDraft), [])
  const [mcpInfo, setMcpInfo] = useState<{ command: string; args: string[]; cwd: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const mine = snapshot.works.filter((w) => w.source !== 'demo' && !w.deleted_at)
  const characters = new Set(mine.map(characterOf).filter(Boolean))
  const deleted = snapshot.works
    .filter((w) => w.deleted_at)
    .sort(
      (a, b) =>
        (showTrash
          ? Number(characters.has(characterOf(b))) - Number(characters.has(characterOf(a)))
          : 0) || b.deleted_at!.localeCompare(a.deleted_at!)
    )
  const base = location.origin + '/api/v1'
  const mcpConfig = mcpInfo
    ? JSON.stringify(
        { mcpServers: { lumina: { command: mcpInfo.command, args: mcpInfo.args } } },
        null,
        2
      )
    : ''
  async function task(fn: () => Promise<void>) {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      notify(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  function saveFolder(path: string) {
    void task(async () => {
      const saved = await api<{ path: string }>('download-dir', { path })
      await refresh()
      setFolderDraft(undefined)
      notify(saved.path ? '已保存图片下载目录' : '已恢复默认下载方式')
    })
  }
  function purge(ids: string[]) {
    ask({
      ok: '彻底删除',
      text: `这 ${ids.length} 幅作品的本地原图与提示词都会被永久删除，此操作无法撤销。`,
      run: () =>
        task(async () => {
          if (await change(ids, 'purge')) notify('已彻底删除')
        }),
    })
  }
  function bot(action: string) {
    const run = () =>
      task(async () => {
        const res = await api<{ token: string }>('bot/' + action, {})
        show(res.token)
        await refresh()
      })
    if (snapshot.bot)
      ask({
        ok: action === 'disable' ? '关闭接口' : '重新生成',
        text: '现有密钥将立即失效，已接入的机器人将无法再用旧密钥访问画廊。',
        run,
      })
    else void run()
  }
  return (
    <Modal label="设置" cls="settings" close={() => !busy && close()}>
      <div className="modal-top">
        <h2>设置</h2>
        {busy ? <LoaderCircle className="spin" /> : <Close close={close} />}
      </div>
      <div className="setting-body">
        <div className="side-tabs">
          {tabs.map(([t, I], i) => (
            <button
              key={t}
              disabled={busy}
              onClick={() => {
                choose(i)
                if (i === 4)
                  void api<typeof mcpInfo>('mcp/info')
                    .then(setMcpInfo)
                    .catch((error) => notify(errorText(error)))
              }}
              className={tab === i ? 'active' : ''}
            >
              <I />
              {t}
            </button>
          ))}
          {desktop && (
            <button disabled={busy} onClick={() => choose(5)} className={tab === 5 ? 'active' : ''}>
              <AppWindow />桌面应用
            </button>
          )}
        </div>
        <div className="pref-content" key={tab}>
          <h2>{tab === 5 ? '桌面应用' : tabs[tab][0]}</h2>
          {tab === 5 && desktop && (
            <>
              <div className="disk">
                <Globe />
                <div>
                  <b>在浏览器中使用同一图库</b>
                  <small>{location.origin}</small>
                </div>
                <CopyButton text={location.origin} title="复制网页版地址" />
              </div>
              <p>两端共享作品、收藏和工作模式，草稿各自保留。只打开网页时，离开桌面版请选「收至托盘」；单独启动 Web 版后，两端可分别退出。</p>
              <div className="api-actions">
                <button className="primary" onClick={() => desktopAction('browser')}>
                  <Globe />打开网页版
                </button>
                <button className="subtle" onClick={() => desktopAction('folder')}>
                  <FolderOpen />打开数据目录
                </button>
              </div>
              <h3>窗口与启动</h3>
              <div className="api-actions">
                <button className="subtle" onClick={() => desktopAction('shortcut')}>
                  <SquareArrowOutUpRight />创建桌面快捷方式
                </button>
                <button className="subtle" onClick={() => desktopAction('tray')}>
                  <MonitorDown />收至托盘
                </button>
              </div>
              <h3>桌面快捷键</h3>
              <div className="endpoints">
                <code>Ctrl + O</code>选择图片导入<code>Ctrl + 1～5</code>切换顶部栏目
                <code>Ctrl + ,</code>打开设置<code>F11</code>切换全屏
              </div>
            </>
          )}
          {tab === 0 && (
            <>
              <Toggle
                title="工作模式"
                desc="按分类、标签、标题和正向提示词隐藏成人向内容，不分析图片。漏网作品可加 NSFW 标签。"
                on={snapshot.work_mode}
                set={requestMode}
              />
              <Toggle
                title="首页精选"
                desc="优先展示设为精选的作品，否则显示最近添加的图片。"
                on={showHero}
                set={setHero}
              />
              <Toggle
                title="自动轮播"
                desc="每 11 秒切换一幅精选，鼠标悬停时暂停。"
                on={play}
                set={setPlay}
              />
              <Toggle title="减少动效" desc="简化过渡效果并停止自动轮播。" on={quiet} set={setQuiet} />
              <form
                className="download-folder"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!busy && folder !== snapshot.download_dir) saveFolder(folder)
                }}
              >
                <h3 className="spread">
                  <label htmlFor="download-dir">图片下载目录</label>
                  {snapshot.download_dir && (
                    <button type="button" disabled={busy} onClick={() => saveFolder('')}>
                      <RotateCcw />恢复默认
                    </button>
                  )}
                </h3>
                <div className="download-path">
                  <input
                    id="download-dir"
                    placeholder={desktop ? '未设置，每次下载时选择位置' : '未设置，使用浏览器下载设置'}
                    value={folder}
                    title={folder}
                    maxLength={4096}
                    disabled={busy}
                    spellCheck={false}
                    onChange={(e) => setFolderDraft(e.target.value)}
                  />
                  {desktop && (
                    <button
                      type="button"
                      className="subtle"
                      disabled={busy}
                      onClick={() => desktopAction('choose-download-folder')}
                    >
                      <FolderOpen />
                      选择文件夹
                    </button>
                  )}
                  <button className="primary" disabled={busy || folder === snapshot.download_dir}>
                    保存路径
                  </button>
                </div>
                <small>填写本机已有文件夹的完整路径。画廊、工坊和生图历史的原图将直接保存到这里。</small>
              </form>
              <h3>内置示例</h3>
              <p>仅供体验，不会进入个人备份或机器人接口。自动模式会在添加第一幅作品后隐藏示例。</p>
              <div className="segments">
                {(['auto', 'show', 'hide'] as const).map((mode, i) => (
                  <button
                    key={mode}
                    disabled={busy}
                    onClick={() =>
                      task(async () => {
                        await api('demo/' + mode, {})
                        await refresh()
                      })
                    }
                    className={mode === snapshot.demo ? 'active' : ''}
                  >
                    {['自动', '始终显示', '隐藏'][i]}
                  </button>
                ))}
              </div>
              <h3>提示词组装器</h3>
              <Toggle
                title="显示悬浮球"
                desc="单击按偏好展开，右键直接打开另一种模式。关闭不会清除方案。"
                on={prefs.enabled}
                set={(enabled) => {
                  if (!enabled) open('closed')
                  savePrefs({ ...prefs, enabled })
                }}
              />
              {prefs.enabled && (
                <div className="orb-settings">
                  <label>
                    单击展开
                    <Select<typeof prefs.mode>
                      label="单击展开"
                      value={prefs.mode}
                      onChange={(mode) => savePrefs({ ...prefs, mode })}
                      options={[
                        { value: 'last', label: '记住上次模式' },
                        { value: 'quick', label: '快速圆盘' },
                        { value: 'full', label: '完整面板' },
                      ]}
                    />
                  </label>
                  <Toggle
                    title="悬停选择"
                    desc="移到悬浮球上，直接选择快速或完整展开。"
                    on={prefs.hover}
                    set={(hover) => savePrefs({ ...prefs, hover })}
                  />
                  <Toggle
                    title="自动贴边"
                    desc="拖动结束后吸附到最近的屏幕边缘。"
                    on={prefs.snap}
                    set={(snap) => savePrefs({ ...prefs, snap })}
                  />
                  <label>
                    悬浮球大小 · {prefs.size}px
                    <input
                      type="range"
                      min={36}
                      max={68}
                      value={prefs.size}
                      onChange={(e) => savePrefs({ ...prefs, size: +e.target.value })}
                    />
                  </label>
                  <Toggle
                    title="闲置淡化"
                    desc="收起后降低不透明度，减少画面遮挡。"
                    on={prefs.fade}
                    set={(fade) => savePrefs({ ...prefs, fade })}
                  />
                  {prefs.fade && (
                    <label>
                      闲置不透明度 · {prefs.opacity}%
                      <input
                        type="range"
                        min={30}
                        max={100}
                        value={prefs.opacity}
                        onChange={(e) => savePrefs({ ...prefs, opacity: +e.target.value })}
                      />
                    </label>
                  )}
                  <button
                    className="link"
                    onClick={() => {
                      open('closed')
                      savePrefs(orbDefaults)
                    }}
                  >
                    <RotateCcw />
                    恢复组装器默认布局与偏好
                  </button>
                </div>
              )}
              <h3>键盘快捷键</h3>
              <p>
                搜索 Ctrl + K　·　添加 N　·　粘贴 Ctrl + V<br />
                看图时：← → 切换　·　F 收藏　·　I 沉浸模式　·　Esc 关闭
              </p>
            </>
          )}
          {tab === 1 && (
            <>
              <div className="disk">
                <HardDrive />
                <div>
                  <b>
                    {mine.length} 幅个人作品 · {bytes(mine.reduce((n, w) => n + w.size, 0))}
                  </b>
                  <small>{snapshot.path}</small>
                </div>
                <CopyButton text={snapshot.path} title="复制存储位置" />
              </div>
              <h3>导出画廊</h3>
              {snapshot.work_mode && (
                <p>上方仅统计可见作品。完整备份仍包含工作模式隐藏的作品和提示词。</p>
              )}
              <p>将个人原图、三类提示词、收藏与生成信息打包为 ZIP。回收站、示例和接口密钥不会打包。</p>
              <button
                disabled={busy || (!mine.length && !snapshot.work_mode)}
                className="primary"
                onClick={() =>
                  task(async () => {
                    await backup()
                    notify('已请求保存备份，请确认保存位置')
                  })
                }
              >
                <Archive />
                导出备份
              </button>
              <h3>从备份合并</h3>
              <p>选择本画廊导出的 ZIP。相同原图会跳过，不覆盖你目前的修改；回收站中的重复作品会还原。</p>
              <input
                type="file"
                accept=".zip"
                ref={input}
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f)
                    ask({
                      ok: '合并备份',
                      text: `将「${f.name}」里的作品合并到当前画廊。请保持窗口开启。`,
                      run: () =>
                        task(async () => {
                          const res = await api<{ added: number; skipped: number }>('restore', form(f))
                          await refresh()
                          notify(`已恢复 ${res.added} 幅，跳过重复 ${res.skipped} 幅`)
                        }),
                    })
                }}
              />
              <button disabled={busy} className="subtle" onClick={() => input.current?.click()}>
                <ArrowUpFromLine />
                选择备份
              </button>
            </>
          )}
          {tab === 2 && (
            <>
              <p>回收站中的作品不会自动清除，不参与搜索和备份。</p>
              {!deleted.length ? (
                <div className="no-trash">
                  <Trash2 />
                  回收站是空的
                </div>
              ) : (
                <>
                  <div className="spread">
                    <span>共 {deleted.length} 幅</span>
                    <button
                      className="red"
                      disabled={busy}
                      onClick={() => purge(deleted.map((w) => w.id))}
                    >
                      清空回收站
                    </button>
                  </div>
                  {deleted.map((w) => (
                    <div className="trashed" key={w.id}>
                      <img src={image(w)} alt="" />
                      <div>
                        <b>{w.title}</b>
                        {(characterOf(w) || w.style_name) && (
                          <small className="trash-style">
                            {[characterOf(w), w.style_name].filter(Boolean).join(' · ')}
                          </small>
                        )}
                        {characters.has(characterOf(w)) && (
                          <small className="trash-join">还原后加入角色组</small>
                        )}
                        <small>
                          {date(w.deleted_at!)} · {bytes(w.size)}
                        </small>
                      </div>
                      <button
                        className="icon"
                        title="还原作品"
                        aria-label="还原作品"
                        onClick={() =>
                          task(async () => {
                            if (await change([w.id], 'restore')) notify('作品已还原')
                          })
                        }
                      >
                        <RotateCcw />
                      </button>
                      <button
                        className="icon red"
                        title="彻底删除"
                        aria-label="彻底删除"
                        onClick={() => purge([w.id])}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
          {tab === 3 && (
            <>
              <p>
                允许同一台电脑上的 QQ 机器人存入图片、读取作品、画风、离线词典、个人提示词与角色名。只监听本机，不提供编辑或删除接口。
              </p>
              <div className="api-line">
                <code>{base}</code>
                <CopyButton text={base} title="复制接口地址" />
              </div>
              <div className="api-actions">
                <button className="primary" disabled={busy} onClick={() => bot('rotate')}>
                  {snapshot.bot ? (
                    <>
                      <RefreshCw />
                      重新生成密钥
                    </>
                  ) : (
                    <>
                      <Bot />
                      启用并生成密钥
                    </>
                  )}
                </button>
                {snapshot.bot && (
                  <button disabled={busy} className="red" onClick={() => bot('disable')}>
                    关闭接口
                  </button>
                )}
              </div>
              {token && (
                <>
                  <p className="warning">密钥只显示这一次，请复制到机器人的私有配置，切勿发到群聊。</p>
                  <div className="api-line">
                    <code>{token}</code>
                    <CopyButton text={token} title="复制接口密钥" />
                  </div>
                </>
              )}
              <h3>请求方式</h3>
              <p>请求头使用 Authorization: Bearer 你的密钥</p>
              <div className="endpoints">
                <code>POST /works</code>上传作品（角色名：character_name）<code>GET /styles?q=</code>
                查找画风
                <code>GET /works?q=</code>搜索作品
                <code>GET /lexicon?query=</code>查离线词典
                <code>GET /prompts?query=</code>查个人提示词
                <code>GET /characters?query=</code>查角色名
              </div>
              <p>
                字段和接入示例见画廊目录中的 <b>机器人接入.md</b>。使用时请保持画廊服务运行。
              </p>
            </>
          )}
          {tab === 4 && (
            <>
              <p>
                MCP 使用本机 stdio，不经过画廊 HTTP API 传递图片。机器人调用生成工具后，Lumina
                会先保存原图到当前画廊，再返回作品编号和本机文件路径；生成请求不会自动重试。
              </p>
              <p>
                先在「生图工坊」保存 API 地址、Key 和模型。然后将下面配置合并到你的 MCP 客户端配置。Key
                已单独保存在本机，不需要写入 MCP 配置文件。
              </p>
              {mcpConfig ? <pre className="mcp-config">{mcpConfig}</pre> : <p>正在读取本机启动路径…</p>}
              {mcpConfig && (
                <CopyButton text={mcpConfig} title="复制 MCP 配置" label="复制 MCP 配置" cls="primary" />
              )}
              <h3>提供的工具</h3>
              <div className="endpoints">
                <code>generate_image</code>生图并直接归档<code>search_gallery</code>查找作品
                <code>list_styles</code>读取正反画风配对<code>list_characters</code>读取角色
                <code>search_my_prompts</code>查自定义词库<code>search_prompt_dictionary</code>查离线法典
              </div>
              <p>
                配置修改后重启 MCP 客户端即可。详细说明见画廊目录中的 <b>MCP接入.md</b>。
              </p>
            </>
          )}
        </div>
      </div>
      {confirm && (
        <Confirm
          {...confirm}
          no={() => ask(null)}
          yes={() => {
            ask(null)
            confirm.run()
          }}
        />
      )}
    </Modal>
  )
}
