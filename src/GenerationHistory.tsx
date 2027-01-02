import { Select } from './Select'
import { Collect, useAssembly } from './assembly'
import { useEffect, useId, useState, useRef } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  ChevronRight,
  History,
  ImagePlus,
  LoaderCircle,
  RotateCcw,
  Trash2,
  ZoomIn,
} from 'lucide-react'
import {
  api,
  Close,
  Confirm,
  CopyButton,
  errorText,
  ImageActions,
  Modal,
  useGallery,
  type Fields,
  type Work,
} from './core'
import type { Draft } from './Editor'

type Candidate = {
  id: string
  work_id: string | null
  created_at: string
  width: number
  height: number
  ext: string
  fields: Partial<Fields>
}
type Result = { items: Candidate[]; limit: number }
type Tab = 'recent' | 'saved'
const prompts = [
  ['positive_prompt', '主体'],
  ['style_prompt', '画风'],
  ['negative_prompt', '反向'],
] as const
const stamp = (date: string) =>
  new Date(date).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

export function GenerationHistory({
  initial,
  previewId,
  close,
  edit,
  reuse,
  removed,
  archived,
}: {
  initial?: string
  previewId: string
  close: () => void
  edit: (draft: Draft) => void
  reuse: (fields: Partial<Fields>, params?: boolean) => void
  removed: (id: string) => void
  archived: (id: string) => void
}) {
  const { setSurface } = useAssembly()
  const { snapshot, notify } = useGallery()
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>()
  const [selected, select] = useState(initial || '')
  const [zoom, setZoom] = useState(false)
  const [removeId, askRemove] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    let active = true
    api<Result>('generator/history')
      .then((data) => {
        if (active) {
          setResult(data)
          setError('')
        }
      })
      .catch((e) => {
        if (active) setError(errorText(e))
      })
    return () => {
      active = false
    }
  }, [snapshot.revision, revision, previewId])

  const saved: Candidate[] = snapshot.works
    .filter((w) => w.source === 'generated' && !w.deleted_at)
    .map((w) => ({ ...w, work_id: w.id, fields: w }))
  const recent = result?.items ?? []
  const activeTab = tab ?? (recent.length || !saved.length ? 'recent' : 'saved')
  const items = activeTab === 'recent' ? recent : saved
  const current = items.find((item) => item.id === selected) || items[0]
  function url(item: Candidate, kind: 'original' | 'thumb') {
    return activeTab === 'saved'
      ? `/local/image/${item.id}/${kind}`
      : `/local/image/generator-history/${item.id}/${kind}`
  }
  const titles = new Map(snapshot.works.filter((w) => !w.deleted_at).map((w) => [w.id, w.title]))
  const title = (item: Candidate) =>
    titles.get(item.work_id || '') ||
    item.fields.character_name ||
    item.fields.style_name ||
    '未命名候选图'
  const actions = current && (
    <ImageActions
      src={url(current, 'original')}
      target={{ kind: activeTab === 'saved' ? 'work' : 'history', id: current.id }}
      filename={`${titles.get(current.work_id || '') || 'Lumina-' + current.id.slice(0, 8)}.${current.ext}`}
    />
  )
  function archive(item: Candidate) {
    edit({
      generated: {
        items: [
          {
            url: url(item, 'original'),
            fields: item.fields,
            archive: (fields) => api<Work>(`generator/history/${item.id}/save`, fields),
          },
        ],
        done: () => {
          archived(item.id)
          reload((n) => n + 1)
        },
      },
    })
  }
  async function remove(key: string) {
    askRemove('')
    try {
      await api(`generator/history/${key}`, undefined, 'DELETE')
      removed(key)
      setResult((prev) => prev && { ...prev, items: prev.items.filter((item) => item.id !== key) })
      notify('已从生图历史删除')
    } catch (e) {
      notify(errorText(e))
    }
  }
  return (
    <Modal surface={setSurface} cls="generation-history" label="生图历史" close={close}>
      <header className="modal-top">
        <h2>
          <History />
          生图历史
        </h2>
        <div className="history-tabs">
          {(['recent', 'saved'] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={activeTab === key}
              onClick={() => {
                setTab(key)
                select('')
              }}
            >
              {key === 'recent' ? '最近生成' : '已入画廊'}
              <small>{key === 'recent' ? recent.length : saved.length}</small>
            </button>
          ))}
        </div>
        <Close close={close} />
      </header>
      {error && (
        <p className="history-message" role="alert">
          {error}
          <button className="link" onClick={() => reload((n) => n + 1)}>
            重新读取
          </button>
        </p>
      )}
      {!result && !error ? (
        <div className="history-message">
          <LoaderCircle className="spin" />
          正在读取历史
        </div>
      ) : !current ? (
        <div className="history-message">
          <History />
          {activeTab === 'recent'
            ? '还没有生成记录。新生成的候选图会自动留在这里。'
            : '还没有保存到画廊的生图作品。'}
        </div>
      ) : (
        <div className="history-body">
          <section className="history-rail">
            <p>
              {activeTab === 'recent'
                ? `本机保留最近 ${result?.limit ?? 100} 张候选图`
                : '仅显示已存入画廊的生图作品'}
            </p>
            <div className="history-grid" key={activeTab}>
              {items.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={current.id === item.id}
                  onClick={() => select(item.id)}
                  title={`${title(item)} · ${stamp(item.created_at)}`}
                  aria-label={`查看历史图片 ${index + 1} · ${title(item)}`}
                >
                  <img src={url(item, 'thumb')} loading="lazy" alt="" />
                  {item.work_id && activeTab === 'recent' && (
                    <span title="已入画廊">
                      <Check />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </section>
          <section className="history-detail" key={current.id}>
            <div className="history-art">
              <button aria-label="放大历史图片" type="button" onClick={() => setZoom(true)}>
                <img src={url(current, 'original')} alt={title(current)} />
                <ZoomIn />
              </button>
              {actions}
            </div>
            <div className="history-controls">
              <div>
                <h3>{title(current)}</h3>
                <small>
                  {stamp(current.created_at)} · {current.width} × {current.height}
                </small>
              </div>
              {activeTab === 'recent' && (
                <button
                  type="button"
                  className="icon red"
                  title="删除这条历史"
                  aria-label="删除这条历史"
                  onClick={() => askRemove(current.id)}
                >
                  <Trash2 />
                </button>
              )}
              <button className="subtle" type="button" onClick={() => reuse(current.fields)}>
                <RotateCcw />
                带回提示词
              </button>
              <button className="subtle" onClick={() => reuse(current.fields, true)}>
                复用参数
              </button>
              <Collect fields={current.fields} title="全部加入组装器" />
              {current.work_id ? (
                <span className="history-saved">
                  <Check />
                  已入画廊
                </span>
              ) : (
                <button className="primary" type="button" onClick={() => archive(current)}>
                  <ImagePlus />
                  保存到画廊
                </button>
              )}
            </div>
            <div className="history-info">
              <small>
                {[
                  current.fields.model,
                  current.fields.seed && `Seed ${current.fields.seed}`,
                  current.fields.params,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {prompts.map(
                ([key, name]) =>
                  current.fields[key] && (
                    <div key={key}>
                      <b>
                        {name}
                        <Collect
                          selected={key}
                          title={`${name}加入组装器`}
                          fields={{ [key]: current.fields[key], style_id: current.fields.style_id }}
                        />
                      </b>
                      <p data-prompt-slot={key}>{current.fields[key]}</p>
                      <CopyButton title={`复制${name}提示词`} text={current.fields[key]} />
                    </div>
                  )
              )}
            </div>
          </section>
        </div>
      )}
      {removeId && (
        <Confirm
          text="将删除这张候选图的本机历史和提示词，不影响已入画廊的作品。此操作无法撤销。"
          ok="删除历史"
          no={() => askRemove('')}
          yes={() => void remove(removeId)}
        />
      )}
      {zoom && current && (
        <Modal cls="studio-lightbox-backdrop" label="放大历史图片" close={() => setZoom(false)}>
          <section className="studio-lightbox">
            <header>
              <b>{title(current)}</b>
              {actions}
              <Close close={() => setZoom(false)} />
            </header>
            <div className="studio-lightbox-image">
              <img src={url(current, 'original')} alt="历史原图" />
            </div>
          </section>
        </Modal>
      )}
    </Modal>
  )
}

export function HistoryStrip({
  batch,
  refresh,
  open,
}: {
  batch: string
  refresh: boolean
  open: (id: string) => void
}) {
  const { snapshot } = useGallery()
  const [items, load] = useState<Candidate[]>([]),
    [failed, fail] = useState(false),
    [filter, choose] = useState('all')
  const [expanded, expand] = useState(false)
  const stripId = useId()
  const rail = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!refresh) return
    let live = true
    api<Result>('generator/history')
      .then((data) => {
        if (live) {
          load(data.items)
          fail(false)
        }
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [batch, refresh, snapshot.revision])
  useEffect(() => {
    rail.current?.scrollTo(0, 0)
  }, [batch, filter])
  useEffect(() => {
    const el = rail.current!
    function scroll(e: WheelEvent) {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth)
        return
      e.preventDefault()
      el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1)
    }
    el.addEventListener('wheel', scroll, { passive: false })
    return () => el.removeEventListener('wheel', scroll)
  }, [])
  const visible = items.filter((x) => filter === 'all' || !!x.work_id === (filter === 'saved'))
  const move = (n: number) =>
    rail.current?.scrollBy({ left: n * (rail.current.clientWidth * 0.8), behavior: 'smooth' })
  return (
    <section className="reel" data-expanded={expanded}>
      <div className="reel-toolbar">
        <button
          className="reel-title"
          aria-label="生图历史"
          title="打开生图历史详情"
          onClick={() => open('')}
        >
          <History />
          生图历史 <small>{expanded ? visible.length : items.length} 张</small>
        </button>
        {expanded && (
          <>
            <Select
              label="筛选生图历史"
              value={filter}
              onChange={choose}
              options={[
                { value: 'all', label: '全部记录' },
                { value: 'saved', label: '已入画廊' },
                { value: 'pending', label: '未入画廊' },
              ]}
            />
            <span className="reel-help">滚轮横向浏览</span>
            <button title="向左浏览历史" onClick={() => move(-1)}>
              <ChevronLeft />
            </button>
            <button title="向右浏览历史" onClick={() => move(1)}>
              <ChevronRight />
            </button>
          </>
        )}
        <button
          className="reel-toggle"
          aria-label={expanded ? '收起历史' : '展开历史'}
          title={expanded ? '收起历史' : '展开历史'}
          aria-controls={stripId}
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <span>{expanded ? '收起历史' : '展开历史'}</span>
          {expanded ? <ChevronDown /> : <ChevronUp />}
        </button>
      </div>
      <div id={stripId} className="reel-drawer" inert={!expanded}>
        <div className="filmstrip" ref={rail} aria-label="生图历史缩略图">
          {visible.map((item) => (
            <button
              key={item.id}
              title={stamp(item.created_at)}
              aria-label={`打开生成记录 · ${stamp(item.created_at)}`}
              onClick={() => open(item.id)}
            >
              <img loading="lazy" src={`/local/image/generator-history/${item.id}/thumb`} alt="" />
              {item.work_id && <Check />}
              {new Date(item.created_at).toLocaleString('zh-CN', {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </button>
          ))}
          {!visible.length && (
            <p>
              {failed
                ? '历史暂时无法读取，点击标题重试'
                : filter === 'all'
                  ? '最近 100 张候选图将自动保留在这里'
                  : '没有符合条件的记录'}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
