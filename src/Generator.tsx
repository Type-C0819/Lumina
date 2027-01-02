import { StyleBinding, useStyleSuggestion } from './StyleVariants'
import { Select } from './Select'
import { StudioOutput } from './StudioOutput'
import { merged, Collect, type Slot, type Prompts } from './assembly'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import './studio.css'
import {
  Box,
  Palette,
  ScanFace,
  CircleMinus,
  Grid2X2,
  Image as Picture,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Maximize,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  ImagePlus,
  LoaderCircle,
  Minus,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  WandSparkles,
  X,
} from 'lucide-react'
import {
  api,
  CopyButton,
  image,
  useKey,
  ImageActions,
  Modal,
  styleKey,
  type Fields,
  type Snapshot,
  type Style,
  type Work,
  useGallery,
} from './core'
import type { Draft as EditorDraft } from './Editor'
import { HistoryStrip, GenerationHistory } from './GenerationHistory'
import { Lexicon, type PromptField } from './Lexicon'

import { Services, modelName, emptyConfig, type GeneratorConfig } from './Services'
export type StudioDraft = Partial<Fields> & {
  size?: string
  steps?: string
  scale?: string
  count?: number
  advanced?: boolean
  review?: { id: string; focus: number | null; single: boolean; chosen: number[] }
}
type PromptAsset = {
  id: string
  name: string
  kind: string
  positive_prompt: string
  negative_prompt: string
}
export function suggestStyleName(prompt: string) {
  const clean = prompt.trim()
  if (!clean) return ''
  const artist = clean.match(/(?:^|[,，\s])artist\s*:\s*([^,，;；\n]+)/i)?.[1]?.trim()
  if (artist) return `Artist · ${artist.replaceAll('_', ' ').slice(0, 70)}`
  const parts = clean
    .split(/[,，;；\n]+/)
    .map((item) => item.trim().replaceAll('_', ' '))
    .filter(Boolean)
  return parts.slice(0, 3).join(' · ').slice(0, 90) || clean.slice(0, 90)
}

export function StylePresetForm({
  style,
  close,
  saved,
}: {
  style?: Style
  close: () => void
  saved: (item?: Style) => void | Promise<void>
}) {
  const { notify } = useGallery()
  const [name, setName] = useState(style?.name || '')
  const [prompt, setPrompt] = useState(style?.prompt || '')
  const [negative, setNegative] = useState(style?.negative_prompt || '')
  const [busy, setBusy] = useState(false)
  async function remove() {
    if (!style?.id || busy || !window.confirm(`删除画风预设「${style.name}」？历史图片不会被删除。`))
      return
    setBusy(true)
    try {
      await api(`styles/${style.id}`, undefined, 'DELETE')
      notify('画风预设已删除')
      await saved()
      close()
    } catch (error) {
      notify(error instanceof Error ? error.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const item = await api<Style>(
        style?.id ? `styles/${style.id}` : 'styles',
        { name: name.trim() || suggestStyleName(prompt), prompt, negative_prompt: negative, separate: !!style && !style.id },
        style?.id ? 'PUT' : 'POST'
      )
      notify(style?.id ? '画风已更新' : '画风已保存')
      await saved(item)
      close()
    } catch (error) {
      notify(error instanceof Error ? error.message : '画风保存失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal cls="style-editor" label={style?.id ? '编辑画风' : style ? '另存为新画风' : '新增画风'} close={close}>
      <form className="style-form" onSubmit={(e) => void submit(e)}>
        <div className="spread">
          <h2>{style?.id ? '编辑画风' : style ? '另存为新画风' : '新增画风'}</h2>
          <button className="icon" type="button" onClick={close}>
            <X />
          </button>
        </div>
        <div className="style-identity">
          <div className="style-preview">
            {style?.works[0] ? (
              <img alt="画风封面" src={image(style.works[0])} />
            ) : (
              <>
                <Picture />
                暂无预览
              </>
            )}
          </div>
          <div>
            <label>
              画风名称
              <div className="style-name-row">
                <input
                  value={name}
                  maxLength={120}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="可手动命名，也能本地自动建议"
                />
                <button type="button" className="soft" onClick={() => setName(suggestStyleName(prompt))}>
                  <Sparkles />
                  自动取名
                </button>
              </div>
            </label>
            <p>
              {style?.works.length
                ? '在作品详情中可将其他作品设为封面。'
                : '首幅使用这个画风并保存到画廊的作品将自动成为封面。'}
            </p>
          </div>
        </div>
        <label>
          风格正向提示词
          <textarea
            required
            rows={5}
            maxLength={30000}
            data-prompt-slot="style_prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="完整粘贴画风正向提示词"
          />
        </label>
        <label>
          画风反向提示词
          <textarea
            rows={5}
            maxLength={30000}
            data-prompt-slot="negative_prompt"
            value={negative}
            onChange={(e) => setNegative(e.target.value)}
            placeholder="完整粘贴该画风对应的反向提示词；不会拆分或分析"
          />
        </label>
        <div className="spread style-save">
          <button className="primary" disabled={busy}>
            {busy ? '保存中…' : '保存画风'}
          </button>
          {style?.id && !style.implicit && (
            <button type="button" className="red" disabled={busy} onClick={() => void remove()}>
              <Trash2 />
              删除预设
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}

type Choice = { value: string; label: string; detail?: string; meta?: string }
type Preview = {
  index: number
  seed?: number | string | null
  selected: boolean
  history_id?: string | null
  ext?: string
  archived?: boolean
}
type PreviewResult = { preview_id: string; previews: Omit<Preview, 'selected'>[] }
type Transfer = { state: 'running'; elapsed: number; received: number | null }
type StudioStatus =
  | { state: 'idle' }
  | Transfer
  | { state: 'failed' | 'hidden'; detail: string }
  | ({ state: 'ready' } & PreviewResult)

export function Generator({
  snapshot,
  draft,
  setDraft,
  edit,
}: {
  snapshot: Snapshot
  draft: StudioDraft
  setDraft: (v: StudioDraft | ((old: StudioDraft) => StudioDraft)) => void
  edit: (draft: EditorDraft) => void
}) {
  const { notify, refresh } = useGallery()
  const [savingStyle, saveStyle] = useState(false)
  const [historyOpen, setHistoryOpen] = useState<string | null>(null)
  const [single, solo] = useState(draft.review?.single ?? false),
    [zoom, magnify] = useState(1)
  const [meta, metadata] = useState<Partial<Fields>>({})
  const [switching, switchingTo] = useState(false)
  async function activate(id: string) {
    switchingTo(true)
    try {
      updateService(await api<GeneratorConfig>(`generator/profiles/${id}/activate`, {}))
      notify('已切换生图服务')
    } catch (e) {
      notify((e as Error).message)
    } finally {
      switchingTo(false)
    }
  }
  const [config, setConfig] = useState<GeneratorConfig>(emptyConfig)
  const [loadingConfig, setLoadingConfig] = useState(true)
  const { model, protocol } = config
  function updateService(next: GeneratorConfig) {
    setConfig(next)
    if (next.protocol === 'novelai') {
      setScale((x) => String(Math.min(10, Number(x) || 5)))
      setSize((x) => (x === 'auto' ? '1024x1024' : x))
    }
  }
  function bind<K extends keyof StudioDraft>(field: K, fallback: NonNullable<StudioDraft[K]>) {
    type T = NonNullable<StudioDraft[K]>
    const change = (v: T | ((prev: T) => T)) =>
      setDraft((d) => ({ ...d, [field]: typeof v === 'function' ? v((d[field] ?? fallback) as T) : v }))
    return [(draft[field] ?? fallback) as T, change] as const
  }
  const [styleId, setStyleId] = bind('style_id', ''),
    [independent, setIndependent] = bind('style_independent', false),
    [styleName, setStyleName] = bind('style_name', ''),
    [stylePrompt, setStylePrompt] = bind('style_prompt', ''),
    [positive, setPositive] = bind('positive_prompt', ''),
    [negative, setNegative] = bind('negative_prompt', ''),
    [character, setCharacter] = bind('character_name', '')
  const [size, setSize] = bind('size', '1024x1024'),
    [count, setCount] = bind('count', 1),
    [seed, setSeed] = bind('seed', ''),
    [steps, setSteps] = bind('steps', '28'),
    [scale, setScale] = bind('scale', '5'),
    [advanced, setAdvanced] = bind('advanced', false)
  const [actionBusy, setBusy] = useState(false)
  const [watch, setWatch] = useState<'recover' | 'submit' | null>('recover')
  const [transfer, setTransfer] = useState<Transfer | null>(null)
  const [hiddenPreview, setHiddenPreview] = useState('')
  const [generationError, setGenerationError] = useState('')
  const busy = actionBusy || watch !== null
  const [previewId, setPreviewId] = useState('')
  const [previews, setPreviews] = useState<Preview[]>([])
  const [focusedPreviewIndex, setFocusedPreviewIndex] = useState<number | null>(null)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const previewRef = useRef<HTMLElement>(null)
  const [picker, setPicker] = useState<PromptField | null>(null)
  const [assets, setAssets] = useState<PromptAsset[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => {
    if (!previewId) return
    let valid = true
    metadata({})
    api<Partial<Fields>>(`generator/previews/${previewId}`)
      .then((data) => {
        if (valid) metadata(data)
      })
      .catch(() => {})
    return () => {
      valid = false
    }
  }, [previewId])
  useEffect(() => {
    if (previewId)
      setDraft((d) => ({
        ...d,
        review: {
          id: previewId,
          focus: focusedPreviewIndex,
          chosen: previews.filter((p) => p.selected).map((p) => p.index),
          single,
        },
      }))
  }, [previewId, focusedPreviewIndex, previews, single])
  useEffect(() => magnify(1), [focusedPreviewIndex, lightboxOpen])
  useKey((e) => {
    if (e.target instanceof Element && e.target.closest('.mix-editor,.mix-dial,.mix-anchor')) return
    if (
      e.ctrlKey &&
      !e.isComposing &&
      e.key === 'Enter' &&
      !document.querySelector('dialog[open]') &&
      !e.repeat
    ) {
      e.preventDefault()
      document.querySelector<HTMLButtonElement>('.studio-generate')?.click()
    }
  })

  function showPreviews(result: PreviewResult) {
    setPreviewId(result.preview_id)
    const prior = draft.review?.id === result.preview_id ? draft.review : null
    solo(prior?.single ?? false)
    setPreviews(
      result.previews.map((item) => ({
        ...item,
        selected: !item.archived && (!prior || prior.chosen.includes(item.index)),
      }))
    )
    setFocusedPreviewIndex(prior?.focus ?? result.previews[0]?.index ?? null)
    setGenerationError('')
  }

  // Only GET is repeated. While our POST is open it owns the final result;
  // a reopened page (or a dropped POST response) can pick it up by status.
  useEffect(() => {
    if (!watch) return
    let stopped = false
    let timer: number
    async function check() {
      try {
        const status = await api<StudioStatus>('generator/status')
        if (stopped) return
        if (status.state === 'running') {
          setTransfer(status)
        } else if (watch === 'recover') {
          if (status.state === 'ready') showPreviews(status)
          if (status.state === 'hidden') setHiddenPreview(status.detail)
          if (status.state === 'failed') setGenerationError(status.detail)
          setWatch(null)
          return
        }
      } catch {
        if (stopped) return
        if (watch === 'recover') {
          setGenerationError('无法查询上次生图结果。请确认画廊服务仍在运行，然后重新打开工坊。')
          setWatch(null)
          return
        }
      }
      timer = window.setTimeout(check, 2000)
    }
    timer = window.setTimeout(check, watch === 'submit' ? 1500 : 0)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [watch])

  useEffect(() => {
    api<GeneratorConfig>('generator/config')
      .then((value) => {
        updateService(value)
      })
      .catch((error) => notify(error instanceof Error ? error.message : '读取生图配置失败'))
      .finally(() => setLoadingConfig(false))
    api<PromptAsset[]>('personal-prompts')
      .then(setAssets)
      .catch(() => {})
  }, [])
  const styles = useMemo(() => {
    const byId = new Map<string, Style>()
    for (const item of snapshot.styles || []) {
      if (!item.prompt.trim()) continue
      const key = styleKey(item)
      byId.set(key, item)
    }
    return [...byId.values()].sort(
      (a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.prompt.localeCompare(b.prompt)
    )
  }, [snapshot.styles])
  const knownCharacters = useMemo(
    () =>
      [
        ...new Set([
          ...snapshot.works
            .filter((work) => !work.deleted_at)
            .map((work) => work.character_name.trim())
            .filter(Boolean),
          ...assets.filter((item) => item.kind === 'character').map((item) => item.name),
        ]),
      ].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [snapshot.works, assets]
  )
  const styleOptions = useMemo<Choice[]>(() => {
    const names = new Map<string, number>()
    for (const item of styles) {
      const name = item.name || suggestStyleName(item.prompt) || '未命名画风'
      names.set(name, (names.get(name) || 0) + 1)
    }
    const seenLabels = new Map<string, number>()
    return styles.map((item, index) => {
      const name = item.name || suggestStyleName(item.prompt) || '未命名画风'
      const snippet = (text: string, max: number) =>
        text.trim().replace(/\s+/g, ' ').slice(0, max) || '空'
      const duplicateName = (names.get(name) || 0) > 1
      const labelBase = duplicateName
        ? `${name} · ${snippet(item.prompt, 28)}${item.negative_prompt?.trim() ? ` · 负向：${snippet(item.negative_prompt, 18)}` : ''}`
        : name
      const occurrence = (seenLabels.get(labelBase) || 0) + 1
      seenLabels.set(labelBase, occurrence)
      return {
        value: item.id || `style-${index}`,
        label: occurrence > 1 ? `${labelBase} · 版本 ${occurrence}` : labelBase,
        detail: item.prompt,
        meta: `${item.negative_prompt?.trim() ? '正反向成套' : '未设反向词'}${item.works?.length ? ` · ${item.works.length} 幅作品` : ' · 预设'}`,
      }
    })
  }, [styles])
  const characterOptions = useMemo<Choice[]>(
    () =>
      knownCharacters.map((value) => ({
        value,
        label: value,
        detail:
          assets.find((item) => item.kind === 'character' && item.name === value)?.positive_prompt ||
          '来自画廊角色或我的词库',
      })),
    [knownCharacters, assets]
  )

  async function generate() {
    if (busy || switching || loadingConfig) return
    if (previews.some((p) => !p.history_id && !p.archived)) {
      notify('部分候选图没有历史副本，请先保存或手动结束预览')
      return
    }
    if (!ready) {
      setSettingsOpen(true)
      return
    }
    if (
      generationError &&
      !window.confirm('上一次请求未取得候选图，但上游可能已经扣费。确定要发起新的付费请求吗？')
    )
      return
    setGenerationError('')
    setTransfer(null)
    setBusy(true)
    let submitted = false
    try {
      submitted = true
      setWatch('submit')
      const result = await api<PreviewResult>('generator/generate', {
        previous_preview: previewId,
        profile_id: config.active,
        model,
        style_id: styles[selectedStyleId]?.id || '',
        style_independent: independent,
        style_name: styles[selectedStyleId]?.name || styleName,
        style_prompt: stylePrompt,
        positive_prompt: positive,
        negative_prompt: negative,
        character_name: character,
        size,
        n: count,
        seed,
        steps: steps ? Number(steps) : null,
        scale: scale ? Number(scale) : null,
      })
      showPreviews(result)
      setWatch(null)
      notify(`候选图已生成 · ${result.previews.length} 张尚未保存到画廊`)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('工作模式下已拦截')) {
        setWatch(null)
        notify(error.message)
        return
      }
      setPreviews([])
      setPreviewId('')
      notify(error instanceof Error ? error.message : '提交失败')
      setGenerationError(error instanceof Error ? error.message : '未收到生图结果')
      if (submitted) setWatch('recover')
    } finally {
      setBusy(false)
    }
  }
  async function savePreviews() {
    if (!previewId || !previews.some((item) => item.selected) || busy) return
    setBusy(true)
    try {
      // Read the original request, not the composer the user may have edited since.
      const metadata = await api<Partial<Fields>>(`generator/previews/${previewId}`)
      edit({
        generated: {
          items: previews
            .filter((p) => p.selected)
            .map((p) => ({
              url: `/local/image/generator-preview/${previewId}/${p.index}`,
              fields: { ...metadata, seed: String(p.seed ?? metadata.seed ?? '') },
              archive: async (fields) => {
                const result = await api<{ works: Work[] }>('generator/save', {
                  preview_id: previewId,
                  selected_indices: [p.index],
                  fields,
                  finish: false,
                })
                setPreviews((items) =>
                  items.map((item) =>
                    item.index === p.index ? { ...item, selected: false, archived: true } : item
                  )
                )
                return result.works[0]
              },
            })),
          done: () => {
            // Never release the only copy of an unselected candidate if recording failed.
            if (previews.some((p) => !p.selected && !p.archived && !p.history_id)) return
            void releasePreviews(true)
          },
        },
      })
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存候选图失败')
    } finally {
      setBusy(false)
    }
  }
  async function releasePreviews(saved = false) {
    if (!previewId || busy) return
    if (
      !saved &&
      previews.some((p) => !p.archived && !p.history_id) &&
      !window.confirm('有候选图未保存在历史中，结束预览后将无法找回。确定结束吗？')
    )
      return
    setBusy(true)
    try {
      await api(`generator/previews/${previewId}`, undefined, 'DELETE')
      setPreviewId('')
      setPreviews([])
      setFocusedPreviewIndex(null)
      setLightboxOpen(false)
      if (!saved) notify(allRecorded ? '已结束预览，可从生图历史找回' : '已结束预览')
    } catch (error) {
      notify(error instanceof Error ? error.message : '结束预览失败')
    } finally {
      setBusy(false)
    }
  }
  function chooseStyle(value: string) {
    const style = styles.find((item, index) => (item.id || `style-${index}`) === value)
    setIndependent(false)
    setStyleId(style?.id || '')
    if (!style) {
      setStyleName('')
      setStylePrompt('')
      setNegative('')
      return
    }
    setStyleName(style.name)
    setStylePrompt(style.prompt)
    setNegative(style.negative_prompt || '')
  }
  function chooseCharacter(value: string) {
    const asset = assets.find((item) => item.kind === 'character' && item.name === value)
    const patch = merged(draft, asset ?? {})
    if (!patch) return notify('组合超过 30,000 字符')
    setDraft({ ...draft, ...patch, character_name: value })
  }
  function addPrompt(incoming: Prompts) {
    const patch = merged(draft, incoming)
    if (!patch) {
      notify('组合超过 30,000 字符')
      return
    }
    setDraft({ ...draft, ...patch })
    setPicker(null)
    notify('已追加到提示词')
  }
  const profile = config.profiles?.find((p) => p.id === config.active)
  const summary = (() => {
    try {
      const p = JSON.parse(meta.params || '{}')
      return [meta.model, p.size, p.steps && `Steps ${p.steps}`, p.scale != null ? `CFG ${p.scale}` : '']
        .filter(Boolean)
        .join(' · ')
    } catch {
      return meta.params
    }
  })()
  const selectedStyleId = styleId && !independent ? styles.findIndex(item => item.id === styleId) : -1
  const suggestion = useStyleSuggestion(draft, styles[selectedStyleId])
  const selectedStyleValue =
    selectedStyleId >= 0 ? styles[selectedStyleId].id || `style-${selectedStyleId}` : ''
  const selectedCount = previews.filter((item) => item.selected).length
  const focusedPreview = previews.find((item) => item.index === focusedPreviewIndex) || previews[0]
  const focusedPosition = focusedPreview
    ? previews.findIndex((item) => item.index === focusedPreview.index)
    : -1
  const allRecorded = previews.every((item) => !!item.history_id)
  const previewActions = focusedPreview && (
    <ImageActions
      src={`/local/image/generator-preview/${previewId}/${focusedPreview.index}`}
      target={{ kind: 'preview', id: previewId, index: focusedPreview.index }}
      filename={`Lumina-${previewId.slice(0, 8)}-${focusedPreview.index + 1}.${focusedPreview.ext || 'png'}`}
    />
  )
  const ready = config.api_key_configured && !!model.trim() && !!config.base_url.trim()

  useEffect(() => {
    if (previews.length && window.matchMedia('(max-width: 800px)').matches) {
      requestAnimationFrame(() =>
        previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      )
    }
  }, [previews.length])

  function togglePreview(index: number) {
    setPreviews((current) =>
      current.map((item) => (item.index === index ? { ...item, selected: !item.selected } : item))
    )
  }
  function moveFocusedPreview(direction: number) {
    if (previews.length < 2 || focusedPosition < 0) return
    const next = (focusedPosition + direction + previews.length) % previews.length
    setFocusedPreviewIndex(previews[next].index)
  }

  return (
    <section className="generator-page">
      <aside className="studio-composer">
        <div className="draft-scroll">
          <div className="lab-head">
            <h1>生图工坊</h1>
            <Collect fields={draft} label="收进组装器" title="收进组装器" />
            <button
              onClick={() => {
                if (confirm('重置本次提示词与生成参数？不影响预览和历史。'))
                  setDraft({ review: draft.review })
              }}
            >
              <RotateCcw />
              重置
            </button>
          </div>
          <div className="studio-prompt-tools">
            <SearchPicker
              label="绑定画风"
              value={selectedStyleValue}
              valueLabel={styles[selectedStyleId]?.name || '选择画风预设'}
              options={styleOptions}
              emptyLabel="不使用画风"
              placeholder="搜索画风名称或提示词…"
              onChange={chooseStyle}
              kind="style"
              thumb={styles[selectedStyleId]?.works?.[0] && image(styles[selectedStyleId].works[0])}
            />
            <SearchPicker
              label="角色"
              value={character}
              valueLabel={character || '选择角色（可选）'}
              options={characterOptions}
              emptyLabel="不指定角色"
              placeholder="搜索角色…"
              thumb={(() => {
                const w = snapshot.works.find(
                  (w) => character && w.character_name === character && !w.deleted_at
                )
                return w && image(w)
              })()}
              onChange={chooseCharacter}
            />
          </div>
          <StyleBinding key={styleId} style={styles[selectedStyleId]} suggestion={suggestion} fields={draft}
            patch={patch => setDraft(d => ({...d,...patch}))} saveAs={() => saveStyle(true)}/>
          {savingStyle && <StylePresetForm
            style={{ name: (styleName.slice(0, 114) || '新画风') + ' · 变体', prompt: stylePrompt, negative_prompt: negative, works: [] }}
            close={() => saveStyle(false)}
            saved={async item => {
              if (!item) return
              await refresh()
              setDraft(d => ({...d, style_id:item.id, style_independent:false, style_name:item.name, style_prompt:item.prompt, negative_prompt:item.negative_prompt}))
            }}
          />}
          <div className="studio-prompt-stack">
            <PromptArea
              slot="style_prompt"
              label="风格正向词"
              caption={styles[selectedStyleId]?.name || styleName || '画面质感、艺术家与渲染方式'}
              value={stylePrompt}
              onChange={(value) => {
                setStylePrompt(value)
                if (!value.trim() && !styleId) setStyleName('')
              }}
              restore={() => {
                setStyleId(styleId)
                setStylePrompt(stylePrompt)
                setStyleName(styleName)
              }}
              onBlur={() => {
                if (!styleName.trim() && stylePrompt.trim()) setStyleName(suggestStyleName(stylePrompt))
              }}
              open={() => setPicker('style_prompt')}
              placeholder="把整段风格词放在这里；选择画风会同时带入绑定反向词。"
              accent="lavender"
            />
            <PromptArea
              slot="positive_prompt"
              label="主体正向词"
              caption="角色细节、姿势、动作、场景与构图"
              value={positive}
              onChange={setPositive}
              open={() => setPicker('positive_prompt')}
              placeholder="描述这张图里具体要出现什么。"
              accent="peach"
            />
            <PromptArea
              slot="negative_prompt"
              label="反向词"
              caption="不希望出现在画面里的内容"
              value={negative}
              onChange={setNegative}
              open={() => setPicker('negative_prompt')}
              placeholder="写入需要排除的内容，或从画风成套带入。"
              accent="rose"
            />
          </div>
          <div className="studio-controls">
            <div className="lab-head">
              <h2>生成设置</h2>
              <button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
                <SlidersHorizontal />
                高级参数
                <ChevronDown />
              </button>
            </div>
            <div className="svc-row">
              <button
                className="studio-service-chip"
                disabled={loadingConfig || switching}
                onClick={() => setSettingsOpen(true)}
              >
                <Box />
                <strong>{modelName(model) || '选择模型'}</strong>
                <small>
                  {ready
                    ? protocol === 'novelai'
                      ? 'NovelAI 中转已配置'
                      : '图片服务已配置'
                    : '连接图片服务'}
                </small>
                <Settings2 />
              </button>
            </div>
            {config.profiles && config.profiles.length > 1 && (
              <label className="quick-service">
                当前服务
                <Select
                  label="当前服务"
                  value={profile?.id}
                  disabled={switching || busy}
                  options={config.profiles.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={activate}
                />
              </label>
            )}
            <StudioOutput
              size={size}
              setSize={setSize}
              allowAuto={protocol === 'openai'}
              count={count}
              setCount={setCount}
            />
            {advanced && (
              <div className="studio-advanced-fields">
                <label>
                  随机种子
                  <input
                    value={seed}
                    onChange={(e) => setSeed(e.target.value)}
                    inputMode="numeric"
                    placeholder="留空则随机"
                  />
                </label>
                <label>
                  采样步数
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={steps}
                    onChange={(e) => setSteps(e.target.value)}
                  />
                </label>
                <label>
                  CFG / Scale
                  <input
                    type="number"
                    min={0}
                    max={protocol === 'novelai' ? 10 : 100}
                    step={0.5}
                    value={scale}
                    onChange={(e) => setScale(e.target.value)}
                  />
                </label>
              </div>
            )}
          </div>
        </div>
        <div className="studio-submit">
          <button
            className="studio-generate"
            aria-label="开始生成候选图"
            title="仅在确认后存入画廊，上游可能扣费"
            disabled={
              busy ||
              switching ||
              loadingConfig ||
              !!hiddenPreview ||
              (!positive.trim() && !stylePrompt.trim())
            }
            onClick={generate}
          >
            <WandSparkles />
            {busy ? '请稍候…' : `生成 ${count} 张`}
            <kbd>Ctrl ↵</kbd>
          </button>
        </div>
      </aside>
      <section className="studio-preview-panel" ref={previewRef} aria-label="候选预览" aria-busy={busy}>
        <div className="studio-preview-heading">
          <div>
            <h2>
              本次生成 <small>{previews.length} 张</small>
            </h2>
            {!!previews.length && (
              <small>{allRecorded ? '已记入生图历史' : '部分图片未记入历史，请及时保存'}</small>
            )}
          </div>
          {previews.length > 1 && (
            <div className="view-mode">
              <button aria-pressed={!single} onClick={() => solo(false)}>
                <Grid2X2 />
                多图对比
              </button>
              <button aria-pressed={single} onClick={() => solo(true)}>
                <Picture />
                单图
              </button>
            </div>
          )}
          {!!previews.length && (
            <div>
              <button disabled={busy} onClick={() => releasePreviews()}>
                结束预览
              </button>
              <button
                className="save-batch"
                aria-label={`保存选中 · ${selectedCount}`}
                disabled={busy || !selectedCount}
                onClick={savePreviews}
              >
                <ImagePlus />
                存入画廊 {selectedCount}
              </button>
            </div>
          )}
        </div>
        {focusedPreview && previewId && watch !== 'submit' ? (
          <>
            <div className={`studio-preview-stage batch-${single ? 1 : previews.length}`}>
              {(single ? [focusedPreview] : previews).map((p) => (
                <div
                  className="result-cell"
                  data-picked={p.selected}
                  key={p.index}
                  onMouseEnter={() => setFocusedPreviewIndex(p.index)}
                >
                  <button
                    className="studio-preview-image-trigger"
                    aria-label={`放大查看候选图 ${p.index + 1}`}
                    onClick={() => {
                      setFocusedPreviewIndex(p.index)
                      setLightboxOpen(true)
                    }}
                  >
                    <img
                      src={`/local/image/generator-preview/${previewId}/${p.index}`}
                      alt={`候选图片 ${p.index + 1}`}
                    />
                  </button>
                  <button
                    className="focus-result"
                    aria-label={`查看候选图 ${p.index + 1}`}
                    onClick={() => {
                      setFocusedPreviewIndex(p.index)
                      solo(true)
                    }}
                  >
                    0{p.index + 1}
                  </button>
                  <button
                    disabled={p.archived}
                    className="keep-result"
                    aria-label={
                      p.archived
                        ? '已入画廊'
                        : `${p.selected ? '取消保留' : '保留'}候选图 ${p.index + 1}`
                    }
                    aria-pressed={p.selected}
                    onClick={() => togglePreview(p.index)}
                  >
                    {p.archived ? '已保存' : p.selected ? <Check /> : <Plus />}
                  </button>
                  {p.index === focusedPreview.index && (
                    <div className="result-meta">
                      <span className="studio-preview-seed">Seed {p.seed ?? '—'}</span>
                      {previewActions}
                    </div>
                  )}
                </div>
              ))}
              {single && previews.length > 1 && (
                <>
                  <button className="flip" title="上一张" onClick={() => moveFocusedPreview(-1)}>
                    <ChevronLeft />
                  </button>
                  <button className="flip right" title="下一张" onClick={() => moveFocusedPreview(1)}>
                    <ChevronRight />
                  </button>
                </>
              )}
            </div>
            <div className="studio-details">{summary}</div>
          </>
        ) : busy ? (
          <div className="studio-preview-empty is-loading" role="status">
            <LoaderCircle className="spin" />
            <b>
              {transfer
                ? transfer.received === null
                  ? '等待图片服务响应'
                  : '正在接收返回数据'
                : watch === 'recover'
                  ? '正在查询上次任务'
                  : '正在提交生图请求'}
            </b>
            {transfer && (
              <span>
                已用 {transfer.elapsed} 秒
                {transfer.received !== null && ` · 已收到 ${transfer.received.toLocaleString()} 字节`}
              </span>
            )}
            <span>请保持画廊服务运行。重新打开工坊可查看本次结果，不必再次提交。</span>
          </div>
        ) : hiddenPreview ? (
          <div className="studio-preview-empty" role="status">
            <span>{hiddenPreview}</span>
          </div>
        ) : generationError ? (
          <div className="studio-preview-empty is-error" role="alert">
            <CircleAlert />
            <b>未取得候选图</b>
            <span>{generationError}</span>
            <span>请先核对上游的请求和扣费记录，避免重复付费。</span>
          </div>
        ) : (
          <div className="studio-preview-empty">
            <ImagePlus />
            <b>预览区已就绪</b>
            <span>填写提示词开始生成，或从下方的生图历史恢复灵感。</span>
          </div>
        )}

        <HistoryStrip batch={previewId} refresh={historyOpen === null} open={setHistoryOpen} />
      </section>
      {historyOpen !== null && (
        <GenerationHistory
          initial={historyOpen}
          previewId={previewId}
          edit={edit}
          close={() => setHistoryOpen(null)}
          archived={(id) =>
            setPreviews((items) =>
              items.map((p) => (p.history_id === id ? { ...p, selected: false, archived: true } : p))
            )
          }
          removed={(id) =>
            setPreviews((items) =>
              items.map((p) => (p.history_id === id ? { ...p, history_id: null } : p))
            )
          }
          reuse={(fields, params) => {
            if (params) {
              try {
                const p = JSON.parse(fields.params || '{}')
                setSeed(fields.seed || '')
                if (p.steps) setSteps(String(p.steps))
                if (p.scale != null) setScale(String(p.scale))
                if (p.size && !(protocol === 'novelai' && p.size === 'auto')) setSize(p.size)
                if (p.n) setCount(p.n)
                setAdvanced(true)
                setHistoryOpen(null)
                notify('已复用生成参数，当前服务与模型不变')
              } catch {
                notify('历史参数无法解析')
              }
              return
            }

            setIndependent(!!fields.style_independent)
            setStyleId(fields.style_id || '')
            setStyleName(fields.style_name || '')
            setStylePrompt(fields.style_prompt || '')
            setPositive(fields.positive_prompt || '')
            setNegative(fields.negative_prompt || '')
            setCharacter(fields.character_name || '')
            setHistoryOpen(null)
            notify('已带入提示词，未发起生图请求')
          }}
        />
      )}
      {lightboxOpen && focusedPreview && previewId && (
        <Modal
          cls="studio-lightbox-backdrop"
          label={`放大预览候选图 ${focusedPosition + 1}`}
          close={() => setLightboxOpen(false)}
        >
          <section className="studio-lightbox">
            <header>
              <div>
                <span className="studio-step">FULL-SIZE PREVIEW</span>
                <b>
                  候选图 {String(focusedPosition + 1).padStart(2, '0')} /{' '}
                  {String(previews.length).padStart(2, '0')}
                </b>
                {focusedPreview.seed != null && <small>Seed {focusedPreview.seed}</small>}
              </div>
              {previewActions}
              <button title="缩小" onClick={() => magnify(Math.max(0.5, zoom - 0.25))}>
                <Minus />
              </button>
              <button title="还原缩放" onClick={() => magnify(1)}>
                {zoom * 100}%
              </button>
              <button title="放大" onClick={() => magnify(Math.min(5, zoom + 0.25))}>
                <Plus />
              </button>
              <button
                title="全屏"
                onClick={async (e) => {
                  const section = e.currentTarget.closest('section')
                  try {
                    if (document.fullscreenElement) await document.exitFullscreen()
                    else await section?.requestFullscreen()
                  } catch {
                    notify('无法进入全屏，请使用上方缩放按钮')
                  }
                }}
              >
                <Maximize />
              </button>
              <button
                type="button"
                className="icon"
                aria-label="关闭放大预览"
                onClick={() => setLightboxOpen(false)}
              >
                <X />
              </button>
            </header>
            <div
              className="studio-lightbox-image"
              style={{ overflow: 'auto', placeItems: 'safe center' }}
            >
              <img
                style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
                src={`/local/image/generator-preview/${previewId}/${focusedPreview.index}`}
                alt={`放大查看候选图片 ${focusedPosition + 1}`}
              />
            </div>
            <footer>
              {previews.length > 1 ? (
                <>
                  <button
                    type="button"
                    className="studio-lightbox-nav"
                    onClick={() => moveFocusedPreview(-1)}
                  >
                    ← 上一张
                  </button>
                  <span>
                    可用按钮切换 · {focusedPosition + 1} / {previews.length}
                  </span>
                  <button
                    type="button"
                    className="studio-lightbox-nav"
                    onClick={() => moveFocusedPreview(1)}
                  >
                    下一张 →
                  </button>
                </>
              ) : (
                <span>ESC 或点击关闭按钮返回工坊</span>
              )}
            </footer>
          </section>
        </Modal>
      )}
      {settingsOpen && (
        <Services config={config} update={updateService} close={() => setSettingsOpen(false)} />
      )}
      {picker && (
        <Modal cls="dict-picker" label="提示词典" close={() => setPicker(null)}>
          <Lexicon target={picker} close={() => setPicker(null)} apply={addPrompt} />
        </Modal>
      )}
    </section>
  )
}

function SearchPicker({
  thumb,
  label,
  value,
  valueLabel,
  options,
  emptyLabel,
  placeholder,
  onChange,
  kind,
  allowCustom,
}: {
  thumb?: string
  label: string
  value: string
  valueLabel: string
  options: Choice[]
  emptyLabel: string
  placeholder: string
  onChange: (value: string) => void
  kind?: 'style'
  allowCustom?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const filtered = options.filter((option) =>
    `${option.label} ${option.detail || ''} ${option.meta || ''}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase())
  )
  return (
    <div className={`studio-picker ${kind === 'style' ? 'style-picker' : ''}`} ref={root}>
      <span className="studio-picker-label">{label}</span>
      <button
        type="button"
        className={`studio-picker-trigger ${open ? 'is-open' : ''} ${value ? 'has-value' : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current)
          setQuery('')
        }}
      >
        <span className="picker-trigger-icon">
          {thumb ? (
            <img src={thumb} alt="" />
          ) : kind === 'style' ? (
            <Sparkles />
          ) : (
            <span className="picker-letter">人</span>
          )}
        </span>
        <span className="picker-trigger-copy">
          <small>{label}</small>
          <b>{valueLabel}</b>
        </span>
        <ChevronDown className={open ? 'turned' : ''} />
      </button>
      {open && (
        <div className="studio-picker-popover">
          <div className="picker-search">
            <Search />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={placeholder}
            />
          </div>
          <div className="picker-options" role="listbox" aria-label={label}>
            <button
              type="button"
              className="picker-option picker-empty"
              role="option"
              aria-selected={!value}
              onClick={() => {
                onChange('')
                setOpen(false)
              }}
            >
              <span>
                <b>{emptyLabel}</b>
                <small>当前不使用此项</small>
              </span>
              {!value && <Check />}
            </button>
            {filtered.length === 0 && <p className="picker-no-results">没有匹配项</p>}
            {filtered.map((option) => (
              <button
                type="button"
                key={option.value}
                className={`picker-option ${value === option.value ? 'is-current' : ''}`}
                role="option"
                aria-selected={value === option.value}
                onClick={() => {
                  onChange(option.value)
                  setOpen(false)
                }}
              >
                <span>
                  <b>{option.label}</b>
                  <small>{kind === 'style' ? option.detail : option.detail?.slice(0, 100)}</small>
                  {option.meta && <em>{option.meta}</em>}
                </span>
                {value === option.value && <Check />}
              </button>
            ))}
          </div>
          <div className="picker-footer">
            {allowCustom && query.trim() && !options.some((item) => item.value === query.trim()) ? (
              <button
                type="button"
                onClick={() => {
                  onChange(query.trim())
                  setOpen(false)
                }}
              >
                使用自定义模型 ID：{query.trim()}
              </button>
            ) : options.length ? (
              `${options.length} 个选项 · 搜索名称或提示词`
            ) : (
              '还没有可选内容'
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function PromptArea({
  slot,
  label,
  caption,
  value,
  onChange,
  open,
  placeholder,
  onBlur,
  restore,
  accent,
}: {
  label: string
  caption: string
  value: string
  onChange: (value: string) => void
  open: () => void
  placeholder?: string
  onBlur?: () => void
  restore?: () => void
  slot: Slot
  accent: 'lavender' | 'peach' | 'rose'
}) {
  const { notify } = useGallery()
  return (
    <div className={'prompt-field ' + accent}>
      <div className="lab-head">
        <b title={caption}>
          {accent === 'lavender' ? <Palette /> : accent === 'rose' ? <CircleMinus /> : <ScanFace />}
          {label}
        </b>
        <span>
          <CopyButton title={`复制${label}`} text={value} />
          <button
            title={`清空${label}`}
            disabled={!value}
            onClick={() => {
              onChange('')
              notify(`已清空${label}`, restore ?? (() => onChange(value)))
            }}
          >
            <Trash2 />
          </button>
          <button className="prompt-library-button" aria-label={`查法典 · ${label}`} onClick={open}>
            <BookOpen />
            词库
          </button>
        </span>
      </div>
      <textarea
        data-prompt-slot={slot}
        value={value}
        aria-label={label}
        maxLength={30000}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
      />
    </div>
  )
}
