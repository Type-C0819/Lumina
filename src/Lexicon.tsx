import { Select } from './Select'
import {
  useAssembly,
  appendPrompts,
  collect,
  emptyMix,
  materialize,
  renderSlot,
  slots,
  type Mix,
  type Piece,
  type Prompts,
} from './assembly'
import { Modal } from './core'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import {
  ArrowUpRight,
  BookMarked,
  BookOpen,
  Bookmark,
  Boxes,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CirclePlus,
  ArrowDown,
  ArrowUp,
  Clapperboard,
  Eye,
  FolderOpen,
  Layers,
  Library,
  ListFilter,
  LoaderCircle,
  Palette,
  PanelRight,
  PanelRightClose,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  Search,
  SearchX,
  SlidersHorizontal,
  Tags,
  UserRound,
  X,
} from 'lucide-react'
import { api, Close, CopyButton, errorText, useGallery, useKey, usePref } from './core'

const sources = [
  ['', '全部词条', Library],
  ['saved', '我的书签', Bookmark],
  ['book', '提示词法典', BookOpen],
  ['adult', '成人向', Eye],
  ['general', '通用标签', Tags],
  ['character', '角色', UserRound],
  ['artist', '画师', Palette],
  ['series', '作品', Clapperboard],
  ['meta', '元标签', SlidersHorizontal],
] as const
const targets = { style_prompt: '风格', positive_prompt: '正面', negative_prompt: '负面' }
export type PromptField = keyof typeof targets
type Source = (typeof sources)[number][0]
type Info = {
  total: number
  counts: Record<string, number>
  versions: Record<string, number>
  sections: Record<string, number>
  adult_sections: Record<string, number>
  updated: string
}
type Term = {
  uid: string
  kind: Source
  title: string
  prompt: string
  work: string
  aliases: string
  section: string
  version: string
}
type Results = { total: number; items: Term[] }
type Props = {
  target?: PromptField
  apply: (parts: Prompts) => void
  shared?: boolean
  close?: () => void
}
const count = (n: number) => n.toLocaleString('en-US')
const pageSize = 30
const personalKinds = [
  ['character', '原创角色'],
  ['pose', '姿势'],
  ['action', '动作'],
  ['scene', '场景'],
  ['outfit', '服装'],
  ['expression', '表情'],
  ['prop', '道具'],
  ['custom', '其他'],
] as const
type PersonalKind = (typeof personalKinds)[number][0]
type PersonalPrompt = {
  slot?: PromptField
  id: string
  name: string
  kind: PersonalKind
  positive_prompt: string
  negative_prompt: string
  aliases: string
  notes: string
}
const emptyPersonal: Omit<PersonalPrompt, 'id'> = {
  name: '',
  kind: 'custom',
  positive_prompt: '',
  negative_prompt: '',
  aliases: '',
  notes: '',
}

function PersonalLibrary({
  target,
  add,
  apply,
}: {
  target?: PromptField
  add: (fields: Prompts, title: string) => void
  apply: Props['apply']
}) {
  const { notify, snapshot } = useGallery()
  const [items, setItems] = useState<PersonalPrompt[]>([])
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<PersonalPrompt | Omit<PersonalPrompt, 'id'> | null>(null)
  // New entries contain only a subject prompt. Preserve old routing and paired text on edit.
  const original = draft && 'id' in draft ? items.find((entry) => entry.id === draft.id) : undefined
  const legacy =
    !!original &&
    (!!original.negative_prompt || (!!original.slot && original.slot !== 'positive_prompt'))
  const [busy, setBusy] = useState(false)
  const load = async (q = query) => {
    try {
      setItems(await api<PersonalPrompt[]>('personal-prompts?q=' + encodeURIComponent(q)))
    } catch (e) {
      notify(errorText(e))
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void load(query), query ? 140 : 0)
    return () => clearTimeout(timer)
  }, [query, snapshot.revision])
  async function save() {
    if (!draft || busy) return
    setBusy(true)
    try {
      const isEdit = 'id' in draft
      await api(
        isEdit ? `personal-prompts/${draft.id}` : 'personal-prompts',
        draft,
        isEdit ? 'PUT' : 'POST'
      )
      setDraft(null)
      await load()
      notify(isEdit ? '词条已更新' : '已加入我的词库')
    } catch (e) {
      notify(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  async function remove(item: PersonalPrompt) {
    if (!window.confirm(`删除「${item.name}」？`)) return
    try {
      await api(`personal-prompts/${item.id}`, undefined, 'DELETE')
      await load()
      notify('词条已删除')
    } catch (e) {
      notify(errorText(e))
    }
  }
  function contents(item: PersonalPrompt) {
    const key = item.slot || 'positive_prompt'
    const fields: Prompts = { [key]: item.positive_prompt }
    if (item.negative_prompt)
      fields.negative_prompt = appendPrompts(fields.negative_prompt || '', [item.negative_prompt])
    return fields
  }
  return (
    <div className="personal-library">
      <div className="personal-toolbar">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索我的角色、动作、姿势…"
          aria-label="搜索我的词库"
        />
        <button className="primary" onClick={() => setDraft({ ...emptyPersonal })}>
          <Plus />
          新增词条
        </button>
      </div>
      {draft && (
        <Modal
          cls="entry-dialog"
          label={'id' in draft ? '编辑词条' : '新增词条'}
          close={() => setDraft(null)}
        >
          <form
            className="personal-form"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <div className="spread">
              <h3>{'id' in draft ? '编辑词条' : '新增我的词条'}</h3>
              <button
                type="button"
                aria-label="关闭词条编辑"
                className="icon"
                onClick={() => setDraft(null)}
              >
                <X />
              </button>
            </div>
            <div className="personal-form-grid">
              <label>
                名称
                <input
                  required
                  maxLength={160}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="例如：原创角色名 / 回眸动作"
                />
              </label>
              <label>
                分类
                <Select
                  label="分类"
                  value={draft.kind}
                  onChange={(kind) => setDraft({ ...draft, kind })}
                  options={personalKinds.map(([value, label]) => ({ value, label }))}
                />
              </label>
            </div>
            {(!legacy || original?.positive_prompt || !original?.negative_prompt) && (
              <div className="entry-prompt">
                <label htmlFor="entry-positive">
                  {draft.slot === 'style_prompt'
                    ? '风格提示词（旧词条）'
                    : draft.slot === 'negative_prompt'
                      ? '反向提示词（旧词条）'
                      : '正向提示词'}
                </label>
                <CopyButton title="复制词条提示词" text={draft.positive_prompt} />
                <button
                  type="button"
                  className="icon"
                  title="清空词条提示词"
                  disabled={!draft.positive_prompt}
                  onClick={() => setDraft({ ...draft, positive_prompt: '' })}
                >
                  <Trash2 />
                </button>
                <textarea
                  id="entry-positive"
                  required={!legacy}
                  rows={legacy ? 3 : 5}
                  maxLength={30000}
                  placeholder="填写角色特征、动作、场景等，加入组合时会追加到主体正向词"
                  data-prompt-slot={draft.slot || 'positive_prompt'}
                  value={draft.positive_prompt}
                  onChange={(e) => setDraft({ ...draft, positive_prompt: e.target.value })}
                />
              </div>
            )}
            {legacy && original?.negative_prompt && (
              <label>
                绑定反向词（旧词条）
                <textarea
                  rows={3}
                  maxLength={30000}
                  data-prompt-slot="negative_prompt"
                  value={draft.negative_prompt}
                  onChange={(e) => setDraft({ ...draft, negative_prompt: e.target.value })}
                />
              </label>
            )}
            <label>
              别名
              <input
                maxLength={1000}
                value={draft.aliases}
                onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                placeholder="可选，用逗号分隔"
              />
            </label>
            <label>
              备注
              <textarea
                rows={2}
                maxLength={4000}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              />
            </label>
            <div className="entry-actions">
              <button type="button" className="soft" onClick={() => setDraft(null)}>
                取消
              </button>
              <button
                className="primary"
                disabled={
                  busy ||
                  !draft.name.trim() ||
                  !(draft.positive_prompt.trim() || draft.negative_prompt.trim())
                }
              >
                {busy ? '保存中…' : '保存到我的词库'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {items.length ? (
        <div className="personal-list">
          {items.map((item) => (
            <article className="personal-item" key={item.id}>
              <div className="spread">
                <div>
                  <b>{item.name}</b>
                  <small>
                    {personalKinds.find(([key]) => key === item.kind)?.[1]}
                    {item.aliases ? ` · ${item.aliases}` : ''}
                  </small>
                </div>
                <span className="personal-item-actions">
                  <button className="icon" title="编辑" onClick={() => setDraft(item)}>
                    <Pencil />
                  </button>
                  <button className="icon red" title="删除" onClick={() => void remove(item)}>
                    <Trash2 />
                  </button>
                </span>
              </div>
              {item.positive_prompt && (
                <p data-prompt-slot={item.slot || 'positive_prompt'}>{item.positive_prompt}</p>
              )}
              {item.negative_prompt && (
                <p className="personal-negative">
                  负面：<span data-prompt-slot="negative_prompt">{item.negative_prompt}</span>
                </p>
              )}
              {item.notes && <small>{item.notes}</small>}
              <div className="personal-insert">
                <button className="soft" onClick={() => add(contents(item), item.name)}>
                  <CirclePlus />
                  {target ? '加入组合' : '加入组装器'}
                </button>
                <Select
                  label="指定加入槽位"
                  placeholder="指定槽位"
                  options={slots.map((value) => ({ value, label: targets[value] }))}
                  onChange={(slot) => {
                    add(
                      {
                        [slot]:
                          (slot === 'negative_prompt' ? item.negative_prompt : item.positive_prompt) ||
                          item.positive_prompt ||
                          item.negative_prompt,
                      },
                      item.name
                    )
                  }}
                />
                {target && (
                  <button
                    className="link"
                    onClick={() =>
                      apply({
                        [target]:
                          (target === 'negative_prompt' ? item.negative_prompt : item.positive_prompt) ||
                          item.positive_prompt ||
                          item.negative_prompt,
                      })
                    }
                  >
                    直接追加到{targets[target]}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="dict-message">
          <BookMarked />
          <p>
            {query ? '没有匹配的自定义词条' : '这里还没有词条。把常用角色、姿势、动作或场景保存下来吧。'}
          </p>
        </div>
      )}
    </div>
  )
}
const adultCount = (info: Info) => Object.values(info.adult_sections).reduce((a, b) => a + b, 0)

// Keep bookmarks in sync between the main dictionary and a nested editor picker.
function useDictionary() {
  const [saved, setSaved] = usePref<string[]>('bookmarks', [])
  const [info, setInfo] = useState<Info>()
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState('')
  const { notify } = useGallery()
  async function load(sync = false) {
    if (loading) return
    setLoading(true)
    setFailure('')
    try {
      const result = await api<Info>(sync ? 'lexicon/sync' : 'lexicon', sync ? {} : undefined)
      setInfo(result)
      if (sync) notify(`已同步 ${count(result.total)} 条提示词`)
    } catch (e) {
      if (info) notify(errorText(e))
      else setFailure(errorText(e))
    } finally {
      setLoading(false)
    }
  }
  return { saved, setSaved, info, loading, failure, load }
}
const DictionaryContext = createContext<ReturnType<typeof useDictionary>>(null!)
export function DictionaryProvider({ children }: { children: ReactNode }) {
  return <DictionaryContext.Provider value={useDictionary()}>{children}</DictionaryContext.Provider>
}

function CategoryMenu({
  info,
  section,
  adult,
  select,
}: {
  info: Info
  section: string
  adult?: boolean
  select: (s: string) => void
}) {
  const [filter, setFilter] = useState('')
  const paths = useMemo(() => {
    const roots = new Map<string, number>()
    const sections = Object.entries(info.sections).filter(([key]) => {
      const root = key.split(' > ')[0]
      return !adult || Object.hasOwn(info.adult_sections, root)
    })
    for (const [key, n] of sections) {
      const root = key.split(' > ')[0]
      roots.set(root, (roots.get(root) || 0) + n)
    }
    return [...roots].flatMap(([root, n]) => [
      [root, n] as const,
      ...sections.filter(([k]) => k.startsWith(root + ' > ')),
    ])
  }, [info, adult])
  const list = paths.filter(([k]) => k.toLowerCase().includes(filter.toLowerCase().trim()))
  return (
    <div className="dict-pop category-menu">
      <input
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="筛选法典目录"
        aria-label="筛选法典目录"
      />
      <div className="category-scroll">
        <button aria-pressed={!section} onClick={() => select('')}>
          {adult ? '全部成人向分类' : '全部分类'}
          <small>{count(adult ? adultCount(info) : info.counts.book)}</small>
        </button>
        {list.map(([key, n]) => (
          <button
            className={key.includes(' > ') ? 'child' : ''}
            key={key}
            aria-pressed={section === key}
            onClick={() => select(key)}
          >
            <span>{key.replaceAll(' > ', ' / ')}</span>
            <small>{count(n)}</small>
          </button>
        ))}
        {!list.length && <small>没有匹配的分类</small>}
      </div>
    </div>
  )
}

function Composer({
  mix,
  field,
  setField,
  shared,
  toggle,
  move,
  clear,
  apply,
  target,
}: Props & {
  mix: Mix
  field: PromptField
  setField: (key: PromptField) => void
  toggle: (t: Piece) => void
  move: (index: number, delta: number) => void
  clear: () => void
}) {
  const selected = mix[field]
  const [expanded, expand] = useState(false)
  const assembly = useAssembly()
  const { nai, setNai } = assembly
  const value = renderSlot(selected, nai)
  const ready = slots.filter((k) => mix[k].length)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    if (!confirm) return
    const timer = setTimeout(() => setConfirm(false), 3000)
    return () => clearTimeout(timer)
  }, [confirm])
  return (
    <aside className={'composer dict-panel' + (expanded ? ' expanded' : '')}>
      <div className="compose-head spread">
        <h3>
          <Layers />
          提示词组合 <small>{slots.reduce((n, k) => n + mix[k].length, 0)}</small>
        </h3>
        {selected.length > 0 && (
          <button
            className="link clear-combo"
            onClick={() => {
              if (confirm) {
                clear()
                setConfirm(false)
              } else setConfirm(true)
            }}
          >
            {confirm ? '确认清空' : '清空'}
          </button>
        )}
        <button className="link expand-combo" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? '收起' : '展开'}
          {expanded ? <ChevronDown /> : <ChevronUp />}
        </button>
      </div>
      <div className="compose-inside">
        <div className="dict-toggle slot-switch">
          {slots.map((k) => (
            <button key={k} aria-pressed={field === k} onClick={() => setField(k)}>
              {targets[k]} {mix[k].length}
            </button>
          ))}
        </div>
        {selected.length ? (
          <div className="combo-chips">
            {selected.map((t, i) => (
              <motion.div
                key={t.uid}
                layout="position"
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
              >
                <span title={t.title}>{t.title}</span>
                {selected.length > 1 && (
                  <>
                    <button title={'上移 ' + t.title} disabled={!i} onClick={() => move(i, -1)}>
                      <ArrowUp />
                    </button>
                    <button
                      title={'下移 ' + t.title}
                      disabled={i === selected.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </>
                )}
                <button title={'移除 ' + t.title} onClick={() => toggle(t)}>
                  <X />
                </button>
              </motion.div>
            ))}
          </div>
        ) : (
          <div className="combo-empty">
            <span>
              <Boxes />
            </span>
            <p>
              点词条旁的 <Plus /> 加入组合
            </p>
            <small>可以跨分类选词，按加入顺序拼接</small>
          </div>
        )}
        <div className="format-line spread">
          <b>输出格式</b>
          <div className="dict-toggle">
            {['原文', 'NAI'].map((s, i) => (
              <button key={s} aria-pressed={nai === !!i} onClick={() => setNai(!!i)}>
                {s}
              </button>
            ))}
          </div>
        </div>
        <small className="format-hint">
          {nai ? '画师加 artist:，常规标签下划线转空格' : '保留原始标签、配方权重与换行'}
        </small>
        {value && (
          <div className="combo-output" data-prompt-slot={field} tabIndex={0}>
            {value}
          </div>
        )}
        {target && !shared && (
          <div className="pick-bridge">
            <button
              onClick={() => apply(materialize(assembly.mix, nai))}
              disabled={!slots.some((k) => assembly.mix[k].length)}
            >
              填入当前方案
            </button>
            <button disabled={!ready.length} onClick={() => assembly.add(materialize(mix, nai))}>
              收进组装器
            </button>
          </div>
        )}
      </div>
      <div className="compose-actions">
        <CopyButton cls="subtle" label="复制" title="复制组合" text={value} />
        <button
          className="primary"
          disabled={!ready.length && !shared}
          onClick={() => apply(materialize(mix, nai))}
        >
          {shared ? '完成组装' : ready.length > 1 ? '分栏填入' : `追加到${targets[ready[0] || field]}`}
          <ArrowUpRight />
        </button>
      </div>
    </aside>
  )
}

export function Lexicon({ target, apply, close, shared }: Props) {
  const { notify, snapshot } = useGallery()
  const { saved, setSaved, loading, info, load, failure } = useContext(DictionaryContext)
  const assembly = useAssembly()
  // Modal lookups start with a clean selection: never inject the whole saved plan implicitly.
  const [local, setLocal] = useState<Mix>(emptyMix),
    [active, activate] = useState<PromptField>(target || 'positive_prompt')
  const isolated = target && !shared
  const mix = isolated ? local : assembly.mix,
    setMix = isolated ? setLocal : assembly.setMix
  const field = isolated ? active : assembly.field,
    setField = isolated ? activate : assembly.focus
  const selected = mix[field]
  function setSelected(value: Piece[] | ((items: Piece[]) => Piece[])) {
    setMix({ ...mix, [field]: typeof value === 'function' ? value(selected) : value })
  }
  function add(fields: Prompts, title: string) {
    setMix(collect(mix, fields, title))
    setField(slots.find((k) => fields[k]) || field)
    notify(isolated ? '已加入提示词组合' : '已加入组装器')
  }
  const [scope, setScope] = useState<Source>('')
  const [section, setSection] = useState('')
  const [version, setVersion] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<Results>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [menu, setMenu] = useState('')
  const [personalTab, setPersonalTab] = useState(false)
  const [detail, show] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const filters = useRef<HTMLDivElement>(null)
  const savedFilter = scope === 'saved' ? saved : undefined
  const reset = (next: Source) => {
    setScope(next)
    setSection('')
    setVersion('')
    setMenu('')
    setPage(0)
  }
  function term(value: string) {
    setQuery(value)
    setPage(0)
  }
  function toggle(t: Piece) {
    if (!target)
      notify(
        selected.some((i) => i.uid === t.uid) ? '已从组装器移除' : `已加入组装器 · ${targets[field]}`
      )
    setSelected((items) =>
      items.some((i) => i.uid === t.uid) ? items.filter((i) => i.uid !== t.uid) : [...items, t]
    )
  }
  function move(index: number, delta: number) {
    setSelected((items) => {
      const next = index + delta
      if (next < 0 || next >= items.length) return items
      const copy = [...items]
      ;[copy[index], copy[next]] = [copy[next], copy[index]]
      return copy
    })
  }
  function bookmark(t: Term) {
    if (saved.includes(t.uid)) setSaved(saved.filter((k) => k !== t.uid))
    else if (saved.length < 10000) setSaved([t.uid, ...saved])
    else notify('书签已达 10,000 条上限')
  }
  useEffect(() => {
    if (!info && !loading) void load()
    if (target) requestAnimationFrame(() => search.current?.focus())
  }, [])
  useEffect(() => {
    if (!info) return
    let current = true
    setPending(true)
    setError('')
    show('')
    const timer = setTimeout(
      async () => {
        try {
          const next = await api<Results>('lexicon/search', {
            query,
            kind: scope === 'saved' ? '' : scope,
            section,
            version,
            offset: page * pageSize,
            limit: pageSize,
            saved: savedFilter,
          })
          if (!current) return
          if (page && !next.items.length) {
            setPage(Math.max(0, Math.ceil(next.total / pageSize) - 1))
            return
          }
          setResult(next)
          scroll.current?.scrollTo(0, 0)
        } catch (e) {
          if (current) setError(errorText(e))
        } finally {
          if (current) setPending(false)
        }
      },
      query ? 165 : 0
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [info, query, scope, section, version, page, savedFilter])
  useEffect(() => {
    if (!menu) return
    function outside(e: PointerEvent) {
      if (!filters.current?.contains(e.target as Node)) setMenu('')
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [menu])
  useKey((e) => {
    if (
      !search.current ||
      search.current.closest('dialog') !== document.querySelector('dialog[open]:last-of-type') ||
      e.isComposing
    )
      return
    if (e.key === 'Escape' && menu) {
      e.preventDefault()
      setMenu('')
      search.current.focus()
      return
    }
    if (e.key === 'Escape' && !target) {
      if (query) term('')
      else if (detail) show('')
      else reset('')
      return
    }
    if (
      (e.key === '/' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) ||
      ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')
    ) {
      e.preventDefault()
      setMenu('')
      search.current.focus()
      search.current.select()
    }
  })
  const total = result?.total || 0
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const isBook = scope === 'book' || scope === 'adult'
  const sectionLabel = section || (scope === 'adult' ? '全部成人向分类' : '全部分类')
  const hasTags = !info || info.total > info.counts.book
  const sourceName = sources.find(([k]) => k === scope)![1]
  const listing = (
    <div className="source-list">
      {sources.map(([key, name, Icon]) => {
        if (snapshot.work_mode && key === 'adult') return null
        if (!hasTags && !['', 'saved', 'book', 'adult'].includes(key)) return null
        const amount =
          key === 'saved'
            ? snapshot.work_mode
              ? undefined
              : saved.length
            : key === 'adult'
              ? info && adultCount(info)
              : !key
                ? info?.total
                : info?.counts[key]
        return (
          <div key={key}>
            {key === 'book' && <h4>Grimoire</h4>}
            {key === 'general' && <h4>Danbooru</h4>}
            <button aria-pressed={scope === key} aria-label={name} onClick={() => reset(key)}>
              <Icon />
              {name}
              {amount !== undefined && <small>{count(amount)}</small>}
            </button>
          </div>
        )
      })}
    </div>
  )
  // Only the modal picker needs its own selection and explicit apply action.
  const composer = target && (
    <Composer
      mix={mix}
      field={field}
      setField={setField}
      shared={shared}
      target={target}
      apply={apply}
      clear={() => setSelected([])}
      toggle={toggle}
      move={move}
    />
  )
  const sync = (
    <button
      className="sync-dict"
      title={
        info ? '上次同步：' + new Date(info.updated).toLocaleString('zh-CN') : '从本地词典文件建立索引'
      }
      onClick={() => void load(true)}
      disabled={loading}
    >
      <RefreshCw className={loading ? 'spin' : ''} />
      {loading ? '同步中…' : '同步词典'}
    </button>
  )
  return (
    <section className={'lexicon ' + (target ? 'lex-picker' : 'lex-page')}>
      <div className="dict-banner">
        <div className="dict-title">
          <h2>
            {target ? (
              <>
                <BookOpen />
                提示词典
              </>
            ) : (
              '提示词典'
            )}
          </h2>
          {target ? (
            <span>{targets[target]}提示词</span>
          ) : (
            <span>{info ? `本地收录 ${count(info.total)} 条` : '本地词库'}</span>
          )}
          {target && close && <Close close={close} />}
        </div>
        <div className="dict-library-tabs">
          <button className={!personalTab ? 'active' : ''} onClick={() => setPersonalTab(false)}>
            公共法典
          </button>
          <button className={personalTab ? 'active' : ''} onClick={() => setPersonalTab(true)}>
            我的词库
          </button>
          {!target && (
            <div className="dict-assembly">
              <button
                aria-label="打开组装器"
                aria-expanded={assembly.mode === 'full' || assembly.mode === 'dock'}
                title={
                  assembly.mode === 'full' || assembly.mode === 'dock' ? '收起面板' : '打开完整组装器'
                }
                onClick={() =>
                  assembly.open(
                    assembly.mode === 'closed' || assembly.mode === 'quick' ? 'full' : 'closed'
                  )
                }
              >
                <Layers />
                <span>组装器</span>
                <b>{slots.reduce((n, k) => n + mix[k].length, 0)}</b>
              </button>
              {!personalTab && (
                <Select
                  label="选词目标"
                  value={field}
                  options={slots.map((value) => ({
                    value,
                    label: value === 'positive_prompt' ? '主体' : targets[value],
                  }))}
                  onChange={setField}
                />
              )}
              <button
                className="dict-pin"
                aria-label="固定组装器到侧边"
                aria-pressed={assembly.mode === 'dock'}
                title={assembly.mode === 'dock' ? '收起侧栏' : '固定到侧边'}
                onClick={() => assembly.open(assembly.mode === 'dock' ? 'closed' : 'dock')}
              >
                {assembly.mode === 'dock' ? <PanelRightClose /> : <PanelRight />}
              </button>
            </div>
          )}
        </div>
        {!personalTab && (
          <div className="dict-search">
            {pending ? <LoaderCircle className="spin" /> : <Search />}
            <input
              ref={search}
              value={query}
              maxLength={200}
              onChange={(e) => term(e.target.value)}
              aria-label="搜索提示词典"
              placeholder="搜索中文、英文标签、角色别名或提示词…"
            />
            {query ? (
              <button
                className="icon"
                aria-label="清空查词"
                onClick={() => {
                  term('')
                  search.current?.focus()
                }}
              >
                <X />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </div>
        )}
        {!personalTab && !target && (
          <div className="dict-examples">
            <span>试试</span>
            {(hasTags ? ['动画画风', '蓝瞳', '初音未来', 'watercolor'] : ['动画画风', 'watercolor']).map(
              (t) => (
                <button
                  key={t}
                  onClick={() => {
                    reset('')
                    term(t)
                  }}
                >
                  {t}
                </button>
              )
            )}
          </div>
        )}
        {!personalTab && !target && sync}
      </div>
      {personalTab ? (
        <div className="dict-workspace private-layout">
          <PersonalLibrary target={shared ? undefined : target} add={add} apply={apply} />
          {composer}
        </div>
      ) : info ? (
        <div className="dict-workspace">
          <aside className="dict-sources dict-panel">{listing}</aside>
          <div className="dict-results dict-panel">
            <div className="dict-tools" ref={filters}>
              <div className="result-heading">
                <h3>{query ? '搜索结果' : sourceName}</h3>
                <small>{count(total)}</small>
              </div>
              <button
                className="source-switch dict-tool"
                aria-label="词典来源"
                onClick={() => setMenu(menu === 'source' ? '' : 'source')}
              >
                <ListFilter />
                {sourceName}
                <ChevronDown />
              </button>
              {menu === 'source' && <div className="dict-pop source-menu">{listing}</div>}
              {isBook && (
                <>
                  <button
                    className="dict-tool catalog-tool"
                    title={sectionLabel}
                    onClick={() => setMenu(menu === 'section' ? '' : 'section')}
                  >
                    <FolderOpen />
                    <span>{sectionLabel.split(' > ').at(-1)}</span>
                    <ChevronDown />
                  </button>
                  {menu === 'section' && (
                    <CategoryMenu
                      info={info}
                      section={section}
                      adult={scope === 'adult'}
                      select={(s) => {
                        setSection(s)
                        setPage(0)
                        setMenu('')
                      }}
                    />
                  )}
                  <button
                    className="dict-tool version-tool"
                    onClick={() => setMenu(menu === 'version' ? '' : 'version')}
                  >
                    {version ? 'V' + version : '全部版本'}
                    <ChevronDown />
                  </button>
                  {menu === 'version' && (
                    <div className="dict-pop version-menu">
                      {['', ...Object.keys(info.versions)].map((v) => (
                        <button
                          key={v}
                          aria-pressed={version === v}
                          onClick={() => {
                            setVersion(v)
                            setPage(0)
                            setMenu('')
                          }}
                        >
                          {v ? 'V' + v : '全部版本'}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
              {!isBook && <small className="dict-hint">点击词条查看详情</small>}
            </div>
            <div className="dict-scroll" inert={pending} aria-busy={pending} ref={scroll}>
              {error ? (
                <div className="dict-message">
                  <p>{error}</p>
                  <button className="soft" onClick={() => void load()}>
                    重新加载
                  </button>
                </div>
              ) : !total ? (
                <div className="dict-message">
                  {pending ? (
                    <LoaderCircle className="spin" />
                  ) : (
                    <>
                      <SearchX />
                      <p>
                        {scope === 'saved' && !saved.length
                          ? '点词条旁的书签，留住常用的提示词'
                          : '没有找到匹配的词条'}
                      </p>
                      <button
                        className="soft"
                        onClick={() => {
                          reset('')
                          term('')
                        }}
                      >
                        浏览全部词条
                      </button>
                    </>
                  )}
                </div>
              ) : (
                result?.items.map((t) => {
                  const inMix = selected.some((i) => i.uid === t.uid),
                    marked = saved.includes(t.uid),
                    open = detail === t.uid
                  const [, name, Icon] = sources.find(([k]) => k === t.kind)!
                  return (
                    <article
                      key={t.uid}
                      className={'dict-row ' + (open ? 'opened ' : '') + (inMix ? 'in-mix' : '')}
                    >
                      <div className="dict-summary">
                        <button
                          className="term-main"
                          aria-expanded={open}
                          onClick={() => show(open ? '' : t.uid)}
                        >
                          <span className={'term-badge ' + t.kind}>
                            <Icon />
                          </span>
                          <span className="term-description">
                            <span className="term-line">
                              <b>{t.title}</b>
                              <em>{t.version ? 'V' + t.version : name}</em>
                            </span>
                            <small>
                              {t.section ? (
                                `${t.section.replaceAll(' > ', ' / ')}　·　${count(t.prompt.length)} 字符`
                              ) : (
                                <>
                                  <span data-prompt-slot={field}>{t.prompt}</span>
                                  {t.work ? '　·　' + t.work : ''}
                                </>
                              )}
                            </small>
                          </span>
                        </button>
                        <div className="term-actions">
                          <button
                            className="icon mark-term"
                            title={marked ? '移除书签' : '添加书签'}
                            aria-pressed={marked}
                            onClick={() => bookmark(t)}
                          >
                            <Bookmark fill={marked ? 'currentColor' : 'none'} />
                          </button>
                          <CopyButton text={t.prompt} title="复制原文" />
                          <button
                            className="icon pick-term"
                            title={inMix ? '从组合移除' : '加入组合'}
                            aria-pressed={inMix}
                            onClick={() => toggle(t)}
                          >
                            {inMix ? <Check /> : <Plus />}
                          </button>
                        </div>
                      </div>
                      {open && (
                        <motion.div
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="dict-detail"
                        >
                          <b>{t.title}</b>
                          {t.section && <small>{t.section}</small>}
                          {t.work && <small>出自：{t.work}</small>}
                          {t.aliases && <small>别名：{t.aliases}</small>}
                          <div tabIndex={0} data-prompt-slot={field}>
                            {t.prompt}
                          </div>
                          {target && (
                            <button
                              className="link"
                              onClick={() => {
                                if (shared) {
                                  add({ [field]: t.prompt }, t.title)
                                  close?.()
                                } else apply({ [target]: t.prompt })
                              }}
                            >
                              <CirclePlus />
                              直接追加原文
                            </button>
                          )}
                        </motion.div>
                      )}
                    </article>
                  )
                })
              )}
            </div>
            <div className="dict-pagination">
              <small>
                {!total
                  ? '0 条'
                  : `${count(page * pageSize + 1)} – ${count(Math.min(total, (page + 1) * pageSize))} / ${count(total)} 条`}
              </small>
              <button
                className="icon"
                disabled={!page || pending}
                onClick={() => setPage(page - 1)}
                title="上一页"
              >
                <ChevronLeft />
              </button>
              <span>
                {count(page + 1)} / {count(pages)}
              </span>
              <button
                className="icon"
                disabled={page + 1 >= pages || pending}
                onClick={() => setPage(page + 1)}
                title="下一页"
              >
                <ChevronRight />
              </button>
            </div>
          </div>
          {composer}
        </div>
      ) : (
        <div className="dict-message">
          {failure ? (
            <>
              <BookMarked />
              <p>{failure}</p>
              <button className="soft" onClick={() => void load(true)}>
                重新同步
              </button>
            </>
          ) : (
            <>
              <LoaderCircle className="spin" />
              <p>正在载入本地词典…</p>
            </>
          )}
        </div>
      )}
    </section>
  )
}
