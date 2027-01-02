import { lazy, Suspense, useMemo, useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { desktop } from './desktop'
import { Compare } from './Compare'
import { Album, TrashHint } from './Albums'
import { createRoot } from 'react-dom/client'
import { motion, MotionConfig } from 'motion/react'
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Heart,
  Images,
  ImagePlus,
  LayoutGrid,
  Layers,
  Columns3,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  SquareCheckBig,
  SwatchBook,
  Tag,
  Trash2,
  X,
  Archive,
  Columns2,
  UploadCloud,
  SearchX,
  Undo2,
  CloudOff,
  BookOpen,
  BriefcaseBusiness,
  ShieldCheck,
  WandSparkles,
} from 'lucide-react'
import {
  AppContext,
  api,
  backup,
  Close,
  Confirm,
  CopyButton,
  errorText,
  groupStyles,
  characterOf,
  groupCharacters,
  type Fields,
  type Work,
  type Snapshot,
  usePref,
  useKey,
  tagList,
  styleKey,
  type Style,
} from './core'
import { Spotlight, Styles, Wall } from './Exhibit'
import { Editor, type Draft } from './Editor'
import { Viewer } from './Viewer'
import { Generator, StylePresetForm, type StudioDraft } from './Generator'
import { PromptMenu } from './PromptMenu'
import { FloatingComposer } from './FloatingComposer'
import { AssemblyProvider, merged, Collect, type Prompts } from './assembly'
import { DictionaryProvider, Lexicon } from './Lexicon'
import './style.css'
import './panels.css'
import './albums.css'
import './lexicon.css'
import './history.css'
import { OrganizeStyles, Variants } from './StyleVariants'
import './style-variants.css'

const Preferences = lazy(() => import('./Preferences').then((m) => ({ default: m.Preferences })))

const pages = [
  { title: '作品画廊', Icon: Images },
  { title: '画风库', Icon: SwatchBook },
  { title: '我的收藏', Icon: Heart },
  { title: '提示词典', Icon: BookOpen },
  { title: '生图工坊', Icon: WandSparkles },
]
const sorts = ['最近添加', '最早添加', '标题排序', '文件大小', '像素尺寸']
const emptyFilter = { tag: '', shape: '', source: '', model: '', character: '', feature: '' }
const sources = { local: '手动添加', bot: 'QQ 机器人', generated: '内置生图', demo: '示例作品' }
type Filters = typeof emptyFilter
const unique = (values: string[]) => [...new Set(values.filter(Boolean))]
function App() {
  const [snapshot, setSnap] = useState<Snapshot>({
    work_mode: false,
    download_dir: '',
    works: [],
    path: '',
    revision: '',
    demo: 'auto',
    bot: false,
  })
  const [page, setPage] = useState(0)
  const [offline, disconnect] = useState(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const applySnapshot = useCallback((next: Snapshot) => {
    setSnap((s) => (Number(next.revision) >= Number(s.revision) ? next : s))
    disconnect(false)
  }, [])
  const refresh = useCallback(async () => {
    applySnapshot(await api<Snapshot>('snapshot'))
  }, [applySnapshot])
  async function toggleMode() {
    const mode = snapshot.work_mode ? 'off' : 'on'
    const next = await api<Snapshot>('work-mode/' + mode, {})
    applySnapshot(next)
    channel.current?.postMessage(next.revision)
  }
  useEffect(() => {
    const reload = () => refresh().catch(() => disconnect(true))
    void reload()
    if (typeof BroadcastChannel === 'undefined') return
    const updates = new BroadcastChannel('lumina:work-mode')
    channel.current = updates
    updates.onmessage = reload
    return () => updates.close()
  }, [refresh])
  useEffect(() => {
    let checking = false
    const check = async () => {
      if (document.hidden || checking) return
      checking = true
      try {
        if ((await api<string>('revision')) !== snapshot.revision || offline) await refresh()
      } catch {
        disconnect(true)
      } finally {
        checking = false
      }
    }
    // Browser and WebView2 have separate storage and BroadcastChannel scopes.
    // Check only the lightweight revision while visible, not the full gallery.
    const interval = setInterval(check, offline ? 7000 : 1500)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [snapshot.revision, offline, refresh])
  // Wait for the storage namespace before exposing editable controls. Otherwise
  // the first snapshot remounts Gallery and discards input typed during startup.
  if (!snapshot.revision && !offline) return <main role="status" className="boot">正在打开画廊…</main>
  // A mode change must also drop stale viewers, prompt baskets, previews and search results.
  return <Gallery key={snapshot.path+String(snapshot.work_mode)} {...{ snapshot, page, setPage, refresh, toggleMode, offline }} />
}

function Gallery({ snapshot, page, setPage, refresh, toggleMode, offline }: {
  snapshot: Snapshot
  page: number
  setPage: (index: number) => void
  refresh: () => Promise<void>
  toggleMode: () => Promise<void>
  offline: boolean
}) {
  const [confirmExit, setConfirmExit] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [style, setStyle] = useState('')
  const [generationDraft, setGenerationDraft] = usePref<StudioDraft>(
    `studio:${snapshot.path}:${snapshot.work_mode}`, {}
  )
  const [organizing, organize] = useState(false)
  const [styleEditor, setStyleEditor] = useState<{ style?: Style } | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(emptyFilter)
  const [sort, setSort] = usePref('sort', 0)
  const [square, setSquare] = usePref('square', false)
  const [play, setPlay] = usePref('autoplay', false),
    [showHero, setHero] = usePref('hero', true),
    [quiet, setQuiet] = usePref('quiet', false)
  const [picked, pick] = useState<string[] | null>(null)
  const [tagInput, setTagInput] = useState('')
  const [tagging, setTagging] = useState(false)
  const [menu, menuSet] = useState('')
  const [keepHero, retainHero] = useState(false)
  const [popSpace, setPopSpace] = useState(480)
  const menuRef = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const openFiles = useRef<HTMLInputElement>(null)
  const [toast, setToast] = useState<{ message: string; undo?: () => void; id: number } | null>(null)
  const [foldCharacters, setFoldCharacters] = usePref('foldCharacters', true)
  const [album, setAlbum] = useState<{ character: string; all: boolean } | null>(null)
  const [settings, setSettings] = useState<'general' | 'trash' | null>(null),
    [draft, edit] = useState<Draft | null>(null),
    [view, viewSet] = useState<{ id: string; ids: string[] } | null>(null)
  const [drag, setDrag] = useState(false),
    [mobileSearch, setMobile] = useState(false)
  const notify = useCallback(
    (message: string, undo?: () => void) => setToast({ message, undo, id: Date.now() }),
    []
  )
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), toast.undo ? 5000 : 2700)
    return () => clearTimeout(id)
  }, [toast])
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!menuRef.current?.contains(e.target as Node)) menuSet('')
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [])
  const change = async (ids: string[], action: string, fields?: Partial<Fields>) => {
    try {
      await api('change', { ids, action, fields })
      await refresh()
      return true
    } catch (e) {
      notify(errorText(e))
      return false
    }
  }
  // Keep the catalogue index stable during searches, window changes and draft edits.
  const { active, mine, styleLibrary, byId } = useMemo(() => {
    const active = snapshot.works.filter((w) => !w.deleted_at)
    const mine = active.filter((w) => w.source !== 'demo')
    const styleLibrary = snapshot.styles?.length ? snapshot.styles : groupStyles(active)
    const byId = new Map(active.map((w) => [w.id, w]))
    return { active, mine, styleLibrary, byId }
  }, [snapshot])
  const featurePool = mine.length ? mine : active
  const { base, selectedStyle } = useMemo(() => {
    const selectedStyle = styleLibrary.find((item) => styleKey(item) === style)
    const members = selectedStyle && new Set(selectedStyle.works.map((w) => w.id))
    const base = active.filter((w) => (page !== 2 || w.favorite) && (!style || members?.has(w.id)))
    return { base, selectedStyle }
  }, [active, page, style, styleLibrary])
  const styleName = selectedStyle?.name || base[0]?.style_name || base[0]?.title || '画风详情'
  const filters = Object.values(filter).filter(Boolean)
  const terms = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query])
  const searching = terms.length > 0,
    filtered = searching || filters.length > 0
  const order = useCallback((a: Work, b: Work) => {
    if (a.source === 'demo' && b.source !== 'demo') return 1
    if (b.source === 'demo' && a.source !== 'demo') return -1
    switch (sort) {
      case 1:
        return a.created_at.localeCompare(b.created_at)
      case 2:
        return a.title.localeCompare(b.title, 'zh-CN')
      case 3:
        return b.size - a.size
      case 4:
        return b.width * b.height - a.width * a.height
      default:
        return b.created_at.localeCompare(a.created_at)
    }
  }, [sort])
  const visible = useMemo(() => {
    return base
      .filter((w) => {
        if (
          (filter.tag && !w.tags.includes(filter.tag)) ||
          (filter.model && w.model !== filter.model) ||
          (filter.character && characterOf(w) !== filter.character) ||
          (filter.feature && !w.featured) ||
          (filter.source && filter.source !== sources[w.source])
        )
          return false
        if (
          filter.shape &&
          filter.shape !== (w.width === w.height ? '方形' : w.width > w.height ? '横图' : '竖图')
        )
          return false
        if (!searching) return true
        const text = [
          w.title,
          w.character_name,
          w.style_name,
          w.style_prompt,
          w.positive_prompt,
          w.negative_prompt,
          w.model,
          w.seed,
          w.notes,
          w.original_name,
          w.params,
          ...w.tags,
        ]
          .join(' ')
          .toLowerCase()
        return terms.every((t) => text.includes(t))
      })
      .sort(order)
  }, [base, filter, terms, searching, order])
  const library = page === 1 && !style
  const groups = library ? styleLibrary : []
  const groupable = page !== 1 && !picked
  const stacks = useMemo(() => (groupable ? groupCharacters(visible) : null), [groupable, visible])
  const canFold = stacks && stacks.length < visible.length
  const cards = useMemo(
    () => (canFold && foldCharacters ? stacks : visible.map((w) => [w])),
    [canFold, foldCharacters, stacks, visible]
  )
  const allVariants = album ? mine.filter((w) => characterOf(w) === album.character).sort(order) : []
  const variants =
    album && !album.all ? visible.filter((w) => characterOf(w) === album.character) : allVariants
  useEffect(() => {
    if (album && !variants.length) setAlbum(null)
  }, [album, variants.length])
  const count = library ? groups.length : visible.length
  const [comparing, compare] = useState(false)
  const modal = !!(draft || settings || view || comparing || album)
  function relayout(update: () => void) {
    if (
      quiet ||
      !document.startViewTransition ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      update()
      return
    }
    document.startViewTransition(() => flushSync(update))
  }
  function reset() {
    setQuery('')
    setFilter(emptyFilter)
    pick(null)
    menuSet('')
    setTagging(false)
    setMobile(false)
  }
  function go(index: number) {
    setAlbum(null)
    reset()
    setPage(index)
    setStyle('')
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  function sendToStudio(fields: Prompts) {
    const patch = merged(generationDraft, fields)
    if (!patch) {
      notify('组合超过单段提示词 30,000 字符的上限')
      return false
    }
    const preset = patch.style_id && styleLibrary.find((s) => s.id === patch.style_id)
    setGenerationDraft({ ...generationDraft, ...patch, ...(preset && { style_name: preset.name }) })
    go(4)
    notify('已分别追加到生图工坊')
    return true
  }
  function drawFrom(fields: Partial<Fields>) {
    setAlbum(null)
    reset()
    setStyle('')
    setGenerationDraft(d=>({...d,style_independent:false,...fields,positive_prompt:fields.positive_prompt||d.positive_prompt}))
    setPage(4)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  function search(s: string) {
    go(0)
    setQuery(s)
    if (innerWidth < 830) setMobile(true)
    viewSet(null)
  }
  function open(w: Work, collection = visible) {
    viewSet({ id: w.id, ids: collection.map((x) => x.id) })
  }
  function favorite(w: Work) {
    void change([w.id], 'edit', { favorite: !w.favorite })
  }
  function trash(ids: string[]) {
    change(ids, 'trash').then((ok) => {
      if (ok) {
        pick(null)
        viewSet(null)
        notify(`已移入回收站 · ${ids.length} 幅`, () => {
          void change(ids, 'restore')
        })
      }
    })
  }
  function focusSearch() {
    setMobile(true)
    requestAnimationFrame(() => input.current?.focus())
  }
  useKey((e) => {
    if (desktop && e.key === 'F11' && !e.repeat) {
      e.preventDefault()
      const change = document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen()
      void change.catch(() => notify('无法切换全屏'))
      return
    }
    if (modal || document.querySelector('dialog[open]')) return
    if (desktop && e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat) {
      const key = e.key.toLowerCase()
      if (key === 'o' || key === ',' || /^[1-5]$/.test(key)) {
        e.preventDefault()
        if (key === 'o') openFiles.current?.click()
        else if (key === ',') setSettings('general')
        else go(Number(key) - 1)
        return
      }
    }
    if (page === 3 && e.key.toLowerCase() !== 'n') return
    if (e.target instanceof HTMLTextAreaElement) return
    if (e.key === 'Escape') {
      if (menu) {
        menuSet('')
        return
      }
      if (picked) {
        pick(null)
        return
      }
      reset()
      input.current?.blur()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      focusSearch()
      return
    }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
    if (e.key === '/') {
      e.preventDefault()
      focusSearch()
    }
    if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      edit({})
    }
  })
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (!modal && !document.querySelector('dialog[open]') && e.clipboardData?.files.length) {
        e.preventDefault()
        edit({ files: Array.from(e.clipboardData.files) })
      }
    }
    function prevent(e: DragEvent) {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault()
        if (!modal) setDrag(true)
      }
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setDrag(false)
    }
    function drop(e: DragEvent) {
      e.preventDefault()
      setDrag(false)
      if (!modal && e.dataTransfer?.files.length) edit({ files: Array.from(e.dataTransfer.files) })
    }
    window.addEventListener('paste', paste)
    window.addEventListener('dragover', prevent)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('paste', paste)
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [modal])
  const selected = picked?.filter((id) => byId.has(id)) || []
  useEffect(() => {
    if (!selected.length) setTagging(false)
    if (selected.length !== 2) compare(false)
  }, [selected.length])
  const personal = selected.filter((id) => !id.startsWith('demo-'))
  async function bulk(action: string, fields: Partial<Fields>, ids = selected) {
    if (await change(ids, action, fields)) {
      pick(null)
      setTagInput('')
      setTagging(false)
      notify(`已更新 ${ids.length} 幅作品`)
    }
  }
  function options(title: string, k: keyof Filters, items: string[]) {
    return (
      items.length > 0 && (
        <div className="filter-group">
          <b>{title}</b>
          <div>
            {items.map((v) => (
              <button
                key={v}
                className={filter[k] === v ? 'active' : ''}
                onClick={() => setFilter({ ...filter, [k]: filter[k] === v ? '' : v })}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      )
    )
  }
  const viewerWorks = view?.ids.map((k) => byId.get(k)).filter((w): w is Work => !!w) || []
  useEffect(() => {
    if (view && !viewerWorks.length) viewSet(null)
  }, [view, viewerWorks.length])
  const hero = page === 0 && showHero && !!active.length && (menu === 'filter' ? keepHero : !filtered)
  async function switchMode() {
    if (switching) return
    setSwitching(true)
    try {
      await toggleMode()
    } catch (e) {
      notify(errorText(e))
    } finally {
      setSwitching(false)
    }
  }
  function requestMode() {
    if (snapshot.work_mode) setConfirmExit(true)
    else void switchMode()
  }
  const settingsProps = { play, showHero, quiet, setPlay, setHero, setQuiet, requestMode }
  return (
    <AppContext.Provider value={{ snapshot, refresh, notify, change, open, favorite, search }}>
      <AssemblyProvider send={sendToStudio}><DictionaryProvider>
        <MotionConfig reducedMotion={quiet ? 'always' : 'user'}>
          <div className={`app${quiet ? ' quiet' : ''}`}>
            {desktop && (
              <input
                ref={openFiles}
                type="file"
                hidden
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(event) => {
                  const files = Array.from(event.target.files || [])
                  if (files.length) edit({ files })
                  event.target.value = ''
                }}
              />
            )}
            <header className="site-header">
              <div className="container header-inner">
                <button className="brand" onClick={() => go(0)}>
                  <img src="/lumina.svg" alt="" />
                  Lumina
                </button>
                <nav>
                  {pages.map(({ title, Icon }, i) => (
                    <button
                      className={page === i ? 'current' : ''}
                      aria-current={page === i ? 'page' : undefined}
                      key={title}
                      onClick={() => go(i)}
                    >
                      <Icon />
                      {title}
                      {page === i && (
                        <motion.i
                          layoutId="nav"
                          transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                        />
                      )}
                    </button>
                  ))}
                </nav>
                <div className="header-actions">
                  {page !== 3 && page !== 4 && (
                    <>
                      {' '}
                      <div className={'search ' + (mobileSearch ? 'mobile-open' : '')}>
                        <Search />
                        <input
                          ref={input}
                          value={query}
                          onChange={(e) => {
                            setQuery(e.target.value)
                            pick(null)
                            window.scrollTo(0, 0)
                          }}
                          aria-label="搜索作品、角色、标签或提示词"
                          placeholder="搜索作品、角色、标签或提示词"
                        />
                        {query ? (
                          <button className="icon" aria-label="清空搜索" onClick={() => setQuery('')}>
                            <X />
                          </button>
                        ) : (
                          <kbd>Ctrl K</kbd>
                        )}
                        <button
                          className="mobile-close"
                          onClick={() => {
                            setMobile(false)
                            setQuery('')
                          }}
                        >
                          取消
                        </button>
                      </div>
                      <button
                        className="icon mobile-find"
                        title="搜索"
                        aria-label="搜索"
                        onClick={focusSearch}
                      >
                        <Search />
                      </button>
                    </>
                  )}
                  {page !== 4 && (
                    <button className="primary add" aria-label={page === 1 ? '新增画风' : '添加作品'} onClick={() => page === 1 ? setStyleEditor({}) : edit({})}>
                      <Plus />
                      {page === 1 ? '新增画风' : '添加作品'}
                    </button>
                  )}
                  <button
                    className="icon work-mode"
                    disabled={!snapshot.revision || switching}
                    aria-label="工作模式"
                    aria-pressed={snapshot.work_mode}
                    title={snapshot.work_mode ? '工作模式已开启 · 点击退出' : '开启工作模式 · 按分类、标签和提示词隐藏成人向内容'}
                    onClick={requestMode}
                  >
                    {snapshot.work_mode ? <ShieldCheck /> : <BriefcaseBusiness />}
                    <span>工作模式</span>
                  </button>
                  <button
                    className="icon gear"
                    onClick={() => setSettings('general')}
                    aria-label="设置"
                    title="设置与机器人接口"
                  >
                    <Settings />
                  </button>
                </div>
              </div>
            </header>
            <main className={'container' + (page === 3 ? ' dictionary-main' : page === 4 ? ' generator-main' : '')}>
              {offline && (
                <div className="offline">
                  <CloudOff />
                  画廊服务已离线，请重新启动桌面版或 Web 版。
                  <button className="soft" onClick={() => refresh().catch(() => notify('仍然无法连接'))}>
                    重试
                  </button>
                </div>
              )}
              {snapshot.revision !== '' && (
                <motion.div
                  key={page + ':' + style}
                  initial={{ opacity: 0, y: 7 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.34, ease: 'easeOut' }}
                >
                  {page === 3 ? (
                    <Lexicon apply={sendToStudio}/>
                  ) : page === 4 ? (
                    <Generator snapshot={snapshot} draft={generationDraft} setDraft={setGenerationDraft} edit={edit} />
                  ) : (
                    <>
                      {hero && (
                        <Spotlight
                          works={featurePool}
                          play={play && !quiet && !modal}
                          showAlbum={
                            foldCharacters
                              ? (character) => setAlbum({ character, all: true })
                              : undefined
                          }
                        />
                      )}
                      <div className={'toolbar ' + (!hero ? 'tall' : '')}>
                        <div className="heading">
                          {style && (
                            <button className="icon" title="返回画风库" onClick={() => go(1)}>
                              <ArrowLeft />
                            </button>
                          )}
                          <h2>
                            {style
                              ? styleName
                              : library
                                ? '画风库'
                                : page === 2
                                  ? '我的收藏'
                                  : searching
                                    ? '搜索结果'
                                    : filtered
                                      ? '筛选结果'
                                      : '全部作品'}
                          </h2>
                          <span className="count">{count}</span>
                        </div>
                        <div className="tools" ref={menuRef}>
                          {library && !snapshot.work_mode && groups.filter(s => s.id).length > 1 && groups.some(s => s.works.length) && (
                            <button className="tool organize-tool" aria-label="整理画风" onClick={() => organize(true)}><Layers/><span>整理画风</span></button>
                          )}
                          {canFold && (
                            <button
                              className={'tool fold-characters ' + (foldCharacters ? 'active' : '')}
                              aria-label="角色收纳"
                              aria-pressed={foldCharacters}
                              title={foldCharacters ? '展开所有角色作品' : '将同一角色的作品收纳到一起'}
                              onClick={() => relayout(() => setFoldCharacters(!foldCharacters))}
                            >
                              <Layers />
                              <span>角色收纳</span>
                            </button>
                          )}
                          {!library && !!active.length && (
                            <button
                              aria-label={picked ? '退出多选' : '多选'}
                              className={'tool multi ' + (picked ? 'active' : '')}
                              title="批量选择"
                              onClick={() => {
                                pick(picked ? null : [])
                                menuSet('')
                                setTagging(false)
                              }}
                            >
                              <SquareCheckBig />
                              <span>{picked ? '取消' : '多选'}</span>
                            </button>
                          )}
                          <div className="relative">
                            <button
                              className={'tool ' + (filters.length || menu === 'filter' ? 'active' : '')}
                              aria-label="筛选"
                              onClick={(event) => {
                                retainHero(hero)
                                setPopSpace(
                                  Math.max(
                                    265,
                                    innerHeight - event.currentTarget.getBoundingClientRect().bottom - 32
                                  )
                                )
                                menuSet(menu === 'filter' ? '' : 'filter')
                              }}
                            >
                              <SlidersHorizontal />
                              <span>筛选{filters.length || ''}</span>
                            </button>
                            {menu === 'filter' && (
                              <div
                                className="popover filters"
                                style={{ '--space': popSpace + 'px' } as React.CSSProperties}
                              >
                                <div className="spread">
                                  <h3>筛选作品</h3>
                                  <button className="link" onClick={() => setFilter(emptyFilter)}>
                                    重置
                                  </button>
                                </div>
                                <div className="filter-scroll">
                                  {options('画幅', 'shape', ['横图', '竖图', '方形'])}
                                  {options('展示', 'feature', ['仅看精选'])}
                                  {options('来源', 'source', unique(base.map((w) => sources[w.source])))}
                                  {options('模型', 'model', unique(base.map((w) => w.model)))}
                                  {options('角色', 'character', unique(base.map(characterOf)))}
                                  {options('标签', 'tag', unique(base.flatMap((w) => w.tags)))}
                                </div>
                                <button className="primary" onClick={() => menuSet('')}>
                                  显示 {count} {library ? '种画风' : '幅作品'}
                                </button>
                              </div>
                            )}
                          </div>
                          <div className="relative">
                            <button
                              className={'tool sort ' + (menu === 'sort' ? 'active' : '')}
                              aria-label="排序方式"
                              onClick={() => menuSet(menu === 'sort' ? '' : 'sort')}
                            >
                              <ArrowDownWideNarrow />
                              <span>{sorts[sort]}</span>
                              <ChevronDown />
                            </button>
                            {menu === 'sort' && (
                              <div className="popover sort-list">
                                {sorts.map((name, i) => (
                                  <button
                                    key={name}
                                    className={sort === i ? 'active' : ''}
                                    onClick={() => {
                                      menuSet('')
                                      relayout(() => setSort(i))
                                    }}
                                  >
                                    {name}
                                    {sort === i && <Check />}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                          {!library && (
                            <>
                              <i className="separator" />
                              <div className="layouts">
                                <button
                                  className={'icon ' + (!square ? 'active' : '')}
                                  aria-label="瀑布流"
                                  title="瀑布流"
                                  onClick={() => relayout(() => setSquare(false))}
                                >
                                  <Columns3 />
                                </button>
                                <button
                                  className={'icon ' + (square ? 'active' : '')}
                                  aria-label="方格视图"
                                  title="方格视图"
                                  onClick={() => relayout(() => setSquare(true))}
                                >
                                  <LayoutGrid />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                      {filtered && (
                        <div className="chips filter-tags">
                          {searching && (
                            <button onClick={() => setQuery('')}>
                              搜索：{query}
                              <X />
                            </button>
                          )}
                          {Object.entries(filter)
                            .filter(([, v]) => v)
                            .map(([k, v]) => (
                              <button key={k} onClick={() => setFilter({ ...filter, [k]: '' })}>
                                {v}
                                <X />
                              </button>
                            ))}
                          <button className="link" onClick={reset}>
                            全部清除
                          </button>
                        </div>
                      )}
                      {style && selectedStyle && (
                        <div className="style-intro">
                          <div className="recipe-base">
                            <div className="recipe-heading"><SwatchBook/>基础配方</div>
                            <div className="spread"><b>风格正向提示词</b><CopyButton text={selectedStyle.prompt} title="复制风格提示词" /></div>
                            <p data-prompt-slot="style_prompt">{selectedStyle.prompt}</p>
                            {selectedStyle.negative_prompt && <><div className="spread"><b>反向提示词</b><CopyButton text={selectedStyle.negative_prompt} title="复制画风反向提示词" /></div><p data-prompt-slot="negative_prompt" className="style-negative">{selectedStyle.negative_prompt}</p></>}
                            <div className="base-actions">
                              <Collect fields={{style_id:selectedStyle.id,style_prompt:selectedStyle.prompt,negative_prompt:selectedStyle.negative_prompt}} label="加入组装器"/>
                              <button className="primary" onClick={() => drawFrom({ style_id: selectedStyle.id || '', style_name: selectedStyle.name, style_prompt: selectedStyle.prompt, negative_prompt: selectedStyle.negative_prompt || '' })}><WandSparkles />使用此画风生图</button>
                              {selectedStyle.id && <button className="soft" onClick={() => setStyleEditor({ style: selectedStyle })}><Plus />编辑画风预设</button>}
                            </div>
                          </div>
                          <Variants key={style} style={selectedStyle} reuse={drawFrom}/>
                        </div>
                      )}
                      {page === 0 && !picked && !toast?.undo && (
                        <TrashHint visible={visible} review={() => setSettings('trash')} />
                      )}
                      {count > 0 ? (
                        library ? (
                          <Styles
                            groups={groups}
                            select={(s) => {
                              reset()
                              setStyle(styleKey(s))
                              window.scrollTo(0, 0)
                            }}
                            reuse={(s) => drawFrom({ style_id: s.id || '', style_name: s.name, style_prompt: s.prompt, negative_prompt: s.negative_prompt || '' })}
                          />
                        ) : (
                          <Wall
                            cards={cards}
                            showAlbum={(character) => setAlbum({ character, all: false })}
                            square={square}
                            picked={picked}
                            choose={(w) =>
                              pick(
                                selected.includes(w.id)
                                  ? selected.filter((i) => i !== w.id)
                                  : [...selected, w.id]
                              )
                            }
                          />
                        )
                      ) : (
                        <div className="empty">
                          {filtered ? (
                            <SearchX />
                          ) : page === 2 ? (
                            <Heart />
                          ) : library ? (
                            <SwatchBook />
                          ) : (
                            <ImagePlus />
                          )}
                          <h2>
                            {filtered
                              ? '没有找到匹配的内容'
                              : snapshot.work_mode ? '工作模式下暂无可显示的内容'
                              : page === 2
                                ? '还没有收藏'
                                : library
                                  ? '把喜欢的画风留下来'
                                  : '从第一幅作品开始'}
                          </h2>
                          <p>
                            {filtered
                              ? '试试更短的关键词，或减少筛选条件。'
                              : snapshot.work_mode ? '部分作品和提示词可能已隐藏，原始数据仍保留在本机。'
                              : page === 2
                                ? '点一下作品上的爱心，就能在这里找到它。'
                                : library
                                  ? '为作品填写风格提示词，相同画风会自动归在一起。'
                                  : '拖入图片，或按 Ctrl + V 粘贴。原图与提示词只保存在这台电脑上。'}
                          </p>
                          <button
                            className="primary"
                            onClick={() => (filtered ? reset() : page === 2 ? go(0) : library ? setStyleEditor({}) : edit({}))}
                          >
                            {filtered ? '清空筛选' : page === 2 ? '浏览画廊' : library ? '新增画风预设' : '添加作品'}
                          </button>
                        </div>
                      )}
                      {active.some((w) => w.source === 'demo') && (
                        <div className="sample-note">
                          内置示例 · 参考提示词非原始参数{' '}
                          <button onClick={() => setSettings('general')}>管理示例</button>
                        </div>
                      )}
                    </>
                  )}
                </motion.div>
              )}
            </main>
            {picked && (
              <div className="bulk popover">
                <b>已选 {selected.length}</b>
                <button onClick={() => pick(visible.map((w) => w.id))}>
                  <CheckCheck />
                  全选
                </button>
                {selected.length === 2 && (
                  <button className="compare-trigger" onClick={() => compare(true)}>
                    <Columns2 />
                    对比
                  </button>
                )}
                {!!selected.length && (
                  <>
                    <button onClick={() => bulk('edit', { favorite: page !== 2 })}>
                      <Heart />
                      {page === 2 ? '取消收藏' : '收藏'}
                    </button>
                    {personal.length === selected.length && (
                      <>
                        <button onClick={() => setTagging(!tagging)}>
                          <Tag />
                          标签
                        </button>
                        <button onClick={() => backup(personal).catch((e) => notify(errorText(e)))}>
                          <Archive />
                          导出
                        </button>
                        <button className="red" onClick={() => trash(personal)}>
                          <Trash2 />
                          删除
                        </button>
                        {tagging && (
                          <form
                            className="popover tag-form"
                            onSubmit={(e) => {
                              e.preventDefault()
                              if (tagList(tagInput).length) void bulk('tag', { tags: tagList(tagInput) })
                            }}
                          >
                            <input
                              autoFocus
                              placeholder="添加标签，以逗号分隔"
                              value={tagInput}
                              onChange={(e) => setTagInput(e.target.value)}
                            />
                            <button className="primary">添加</button>
                          </form>
                        )}
                      </>
                    )}
                  </>
                )}
                <Close close={() => pick(null)} />
              </div>
            )}
            <BackToTop quiet={quiet} />
            {drag && (
              <div className="drop-overlay">
                <UploadCloud />
                松开以添加作品
              </div>
            )}
            {album && variants.length > 0 && (
              <Album
                character={album.character}
                works={variants}
                total={allVariants.length}
                expand={() => setAlbum({ ...album, all: true })}
                add={() => edit({ character: album.character })}
                close={() => setAlbum(null)}
              />
            )}
            {view && viewerWorks.length > 0 && (
              <Viewer
                key={view.id}
                start={view.id}
                works={viewerWorks}
                addVariant={(character) => edit({ character })}
                openAlbum={
                  album
                    ? undefined
                    : (character) => {
                        viewSet(null)
                        setAlbum({ character, all: true })
                      }
                }
                close={() => viewSet(null)}
                edit={(w) => edit({ work: w })}
                reuse={(w) => {
                  viewSet(null)
                  const group = styleLibrary.find(s => s.works.some(member => member.id === w.id))
                  drawFrom({ style_id: group?.id || w.style_id || '', style_name: group?.name || w.style_name, style_prompt: w.style_prompt, negative_prompt: w.negative_prompt, positive_prompt: '' })
                }}
                trash={(id) => trash([id])}
              />
            )}
            {draft && (
              <Editor
                draft={draft}
                close={() => edit(null)}
                saved={(added) => {
                  if (draft.generated) {
                    draft.generated.done(added)
                  } else if (!draft.work) {
                    viewSet(null)
                    if (draft.character && added.every((w) => characterOf(w) === draft.character)) {
                      setAlbum({ character: draft.character, all: true })
                    } else {
                      go(0)
                      setSort(0)
                    }
                  }
                  edit(null)
                }}
              />
            )}
            {comparing && selected.length === 2 && (
              <Compare works={selected.map((id) => byId.get(id)!)} close={() => compare(false)} />
            )}
            {organizing && <OrganizeStyles close={() => organize(false)}/>}
            {styleEditor && <StylePresetForm style={styleEditor.style} close={() => setStyleEditor(null)} saved={async () => { await refresh(); if (style) go(1) }} />}
            {settings && (
              <Suspense fallback={null}>
                <Preferences
                  {...settingsProps}
                  showTrash={settings === 'trash'}
                  close={() => setSettings(null)}
                />
              </Suspense>
            )}
            {confirmExit && (
              <Confirm
                ok="退出工作模式"
                text="退出后，之前隐藏的作品和提示词将重新显示。"
                no={() => setConfirmExit(false)}
                yes={() => { setConfirmExit(false); void switchMode() }}
              />
            )}
            {toast && (
              <Toast
                key={toast.id}
                message={toast.message}
                undo={toast.undo}
                dismiss={() => setToast(null)}
              />
            )}
          </div>
          <PromptMenu />
          {snapshot.revision !== '' && <FloatingComposer dictionary={page === 3} />}
        </MotionConfig>
      </DictionaryProvider></AssemblyProvider>
    </AppContext.Provider>
  )
}
// Keep scroll updates out of Gallery: crossing the threshold must not redraw every tile.
function BackToTop({ quiet }: { quiet: boolean }) {
  const [visible, setVisible] = useState(window.scrollY > 850)
  useEffect(() => {
    const update = () => setVisible(window.scrollY > 850)
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [])
  if (!visible) return null
  return (
    <button
      className="icon to-top"
      aria-label="回到顶部"
      onClick={() => window.scrollTo({ top: 0, behavior: quiet ? 'instant' : 'smooth' })}
    >
      <ChevronUp />
    </button>
  )
}
function Toast({ message, undo, dismiss }: { message: string; undo?: () => void; dismiss: () => void }) {
  const [layer, setLayer] = useState<Element>(document.body)
  useLayoutEffect(() => {
    const roots = document.querySelectorAll('dialog[open] .toast-layer')
    setLayer(roots[roots.length - 1] || document.body)
  }, [])
  return createPortal(
    <div className="toast" role="status">
      {message}
      {undo && (
        <button
          onClick={() => {
            dismiss()
            undo()
          }}
        >
          <Undo2 />
          撤销
        </button>
      )}
    </div>,
    layer
  )
}
createRoot(document.getElementById('root')!).render(<App />)
