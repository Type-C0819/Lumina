import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { BookOpen, Check, CheckCircle2, ChevronDown, CircleAlert, Eye, EyeOff, History, ImagePlus, KeyRound, LoaderCircle, Minus, Plus, RefreshCw, Search, Settings2, ShieldCheck, SlidersHorizontal, Sparkles, Trash2, WandSparkles, X } from 'lucide-react'
import { api, ImageActions, Modal, styleKey, type Fields, type Snapshot, type Style, type Work, useGallery } from './core'
import type { Draft as EditorDraft } from './Editor'
import { GenerationHistory } from './GenerationHistory'
import { Lexicon, appendPrompts, type PromptField } from './Lexicon'

import {Services,emptyConfig,type GeneratorConfig} from './Services'
type Draft = Partial<Fields> & { size?: string; steps?: string; scale?: string }
type PromptAsset = { id: string; name: string; kind: string; positive_prompt: string; negative_prompt: string }
const label = (kind: string) => ({ character: '原创角色', pose: '姿势', action: '动作', scene: '场景', outfit: '服装', expression: '表情', prop: '道具', custom: '其他' })[kind] || kind

export function suggestStyleName(prompt: string) {
  const clean = prompt.trim()
  if (!clean) return ''
  const artist = clean.match(/(?:^|[,，\s])artist\s*:\s*([^,，;；\n]+)/i)?.[1]?.trim()
  if (artist) return `Artist · ${artist.replaceAll('_', ' ').slice(0, 70)}`
  const parts = clean.split(/[,，;；\n]+/).map((item) => item.trim().replaceAll('_', ' ')).filter(Boolean)
  return parts.slice(0, 3).join(' · ').slice(0, 90) || clean.slice(0, 90)
}

export function StylePresetForm({ style, close, saved }: { style?: Style; close: () => void; saved: () => void | Promise<void> }) {
  const { notify } = useGallery()
  const [name, setName] = useState(style?.name || '')
  const [prompt, setPrompt] = useState(style?.prompt || '')
  const [negative, setNegative] = useState(style?.negative_prompt || '')
  const [busy, setBusy] = useState(false)
  async function remove() {
    if (!style?.id || busy || !window.confirm(`删除画风预设「${style.name}」？历史图片不会被删除。`)) return
    setBusy(true)
    try { await api(`styles/${style.id}`, undefined, 'DELETE'); notify('画风预设已删除'); await saved(); close() }
    catch (error) { notify(error instanceof Error ? error.message : '删除失败') }
    finally { setBusy(false) }
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      await api(style?.id ? `styles/${style.id}` : 'styles', { name: name.trim() || suggestStyleName(prompt), prompt, negative_prompt: negative }, style?.id ? 'PUT' : 'POST')
      notify(style?.id ? '画风已更新' : '画风已保存')
      await saved()
      close()
    } catch (error) {
      notify(error instanceof Error ? error.message : '画风保存失败')
    } finally { setBusy(false) }
  }
  return (
    <Modal cls="style-editor" label={style ? '编辑画风' : '新增画风'} close={close}>
      <form className="style-form" onSubmit={(e) => void submit(e)}>
        <div className="spread"><h2>{style ? '编辑画风' : '新增画风'}</h2><button className="icon" type="button" onClick={close}><X/></button></div>
        <label>画风名称<div className="style-name-row"><input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="可手动命名，也能本地自动建议"/><button type="button" className="soft" onClick={() => setName(suggestStyleName(prompt))}><Sparkles/>自动取名</button></div></label>
        <label>风格正向提示词<textarea required rows={5} maxLength={30000} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="完整粘贴画风正向提示词"/></label>
        <label>画风反向提示词<textarea rows={5} maxLength={30000} value={negative} onChange={(e) => setNegative(e.target.value)} placeholder="完整粘贴该画风对应的反向提示词；不会拆分或分析"/></label>
        <p>正向和反向提示词作为同一套画风完整保存。使用时会一起带入生图入口。</p>
        <div className="spread"><button className="primary" disabled={busy}>{busy ? '保存中…' : '保存画风'}</button>{style?.id && <button type="button" className="red" disabled={busy} onClick={() => void remove()}><Trash2/>删除预设</button>}</div>
      </form>
    </Modal>
  )
}

type Choice = { value: string; label: string; detail?: string; meta?: string }
type Preview = { index: number; seed?: number | string | null; selected: boolean; history_id?: string | null; ext?: string; archived?: boolean }
type PreviewResult = { preview_id: string; previews: Omit<Preview, 'selected'>[] }
type Transfer = { state: 'running'; elapsed: number; received: number | null }
type StudioStatus = { state: 'idle' } | Transfer | { state: 'failed' | 'hidden'; detail: string } | ({ state: 'ready' } & PreviewResult)

export function Generator({ snapshot, draft, goGallery, edit }: { snapshot: Snapshot; draft?: Draft; goGallery: () => void; edit: (draft: EditorDraft) => void }) {
  const { notify } = useGallery()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [config, setConfig] = useState<GeneratorConfig>(emptyConfig)
  const {model,protocol}=config
  function updateService(next:GeneratorConfig){setConfig(next);if(next.protocol==='novelai'){setScale(x=>String(Math.min(10,Number(x)||5)));setSize(x=>x==='auto'?'1024x1024':x)}}
  const [styleName, setStyleName] = useState(draft?.style_name || '')
  const [stylePrompt, setStylePrompt] = useState(draft?.style_prompt || '')
  const [positive, setPositive] = useState('')
  const [negative, setNegative] = useState(draft?.negative_prompt || '')
  const [character, setCharacter] = useState('')
  const [size, setSize] = useState('1024x1024')
  const [count, setCount] = useState(1)
  const [seed, setSeed] = useState('')
  const [steps, setSteps] = useState('28')
  const [scale, setScale] = useState('5')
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
  const [advanced, setAdvanced] = useState(false)

  function showPreviews(result: PreviewResult) {
    setPreviewId(result.preview_id)
    setPreviews(result.previews.map((item) => ({ ...item, selected: !item.archived })))
    setFocusedPreviewIndex(result.previews[0]?.index ?? null)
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
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [watch])

  useEffect(() => {
    api<GeneratorConfig>('generator/config').then((value) => {
      updateService(value)
    }).catch((error) => notify(error instanceof Error ? error.message : '读取生图配置失败'))
    api<PromptAsset[]>('personal-prompts').then(setAssets).catch(() => {})
  }, [])
  const styles = useMemo(() => {
    const byPair = new Map<string, Style>()
    for (const item of snapshot.styles || []) {
      if (!item.prompt.trim()) continue
      const key = styleKey(item)
      const current = byPair.get(key)
      if (!current || (!current.id && item.id)) byPair.set(key, item)
    }
    return [...byPair.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.prompt.localeCompare(b.prompt))
  }, [snapshot.styles])
  const knownCharacters = useMemo(() => [...new Set([
    ...snapshot.works.filter((work) => !work.deleted_at).map((work) => work.character_name.trim()).filter(Boolean),
    ...assets.filter((item) => item.kind === 'character').map((item) => item.name),
  ])].sort((a, b) => a.localeCompare(b, 'zh-CN')), [snapshot.works, assets])
  const styleOptions = useMemo<Choice[]>(() => {
    const names = new Map<string, number>()
    for (const item of styles) {
      const name = item.name || suggestStyleName(item.prompt) || '未命名画风'
      names.set(name, (names.get(name) || 0) + 1)
    }
    const seenLabels = new Map<string, number>()
    return styles.map((item, index) => {
      const name = item.name || suggestStyleName(item.prompt) || '未命名画风'
      const snippet = (text: string, max: number) => text.trim().replace(/\s+/g, ' ').slice(0, max) || '空'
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
  const characterOptions = useMemo<Choice[]>(() => knownCharacters.map((value) => ({
    value,
    label: value,
    detail: assets.find((item) => item.kind === 'character' && item.name === value)?.positive_prompt || '来自画廊角色或我的词库',
  })), [knownCharacters, assets])

  async function generate() {
    if (busy || previews.length) return
    if (!config.api_key_configured || !model.trim()) { setSettingsOpen(true); return }
    if (generationError && !window.confirm('上一次请求未取得候选图，但上游可能已经扣费。确定要发起新的付费请求吗？')) return
    setGenerationError('')
    setTransfer(null)
    setBusy(true)
    let submitted = false
    try {
      submitted = true
      setWatch('submit')
      const result = await api<PreviewResult>('generator/generate', {
        profile_id:config.active, model, style_name: styleName, style_prompt: stylePrompt, positive_prompt: positive,
        negative_prompt: negative, character_name: character, size, n: count,
        seed, steps: steps ? Number(steps) : null, scale: scale ? Number(scale) : null,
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
      setGenerationError(error instanceof Error ? error.message : '未收到生图结果')
      if (submitted) setWatch('recover')
    }
    finally { setBusy(false) }
  }
  async function savePreviews() {
    if (!previewId || !previews.some((item) => item.selected) || busy) return
    setBusy(true)
    try {
      // Read the original request, not the composer the user may have edited since.
      const metadata = await api<Partial<Fields>>(`generator/previews/${previewId}`)
      edit({ generated: {
        items: previews.filter((p) => p.selected).map((p) => ({
          url: `/local/image/generator-preview/${previewId}/${p.index}`,
          fields: { ...metadata, seed: String(p.seed ?? metadata.seed ?? '') },
          archive: async (fields) => {
            const result = await api<{ works: Work[] }>('generator/save', {
              preview_id: previewId, selected_indices: [p.index], fields, finish: false,
            })
            setPreviews((items) => items.map((item) => item.index === p.index ? { ...item, selected: false, archived: true } : item))
            return result.works[0]
          },
        })),
        done: () => {
          // Never release the only copy of an unselected candidate if recording failed.
          if (previews.some((p) => !p.selected && !p.archived && !p.history_id)) return
          void releasePreviews(true)
        },
      } })
    } catch (error) { notify(error instanceof Error ? error.message : '保存候选图失败') }
    finally { setBusy(false) }
  }
  async function releasePreviews(saved = false) {
    if (!previewId || busy) return
    if (!saved && previews.some((p) => !p.archived && !p.history_id) && !window.confirm('有候选图未保存在历史中，结束预览后将无法找回。确定结束吗？')) return
    setBusy(true)
    try {
      await api(`generator/previews/${previewId}`, undefined, 'DELETE')
      setPreviewId(''); setPreviews([]); setFocusedPreviewIndex(null); setLightboxOpen(false)
      if (!saved) notify(allRecorded ? '已结束预览，可从生图历史找回' : '已结束预览')
    } catch (error) { notify(error instanceof Error ? error.message : '结束预览失败') }
    finally { setBusy(false) }
  }
  function chooseStyle(value: string) {
    const style = styles.find((item, index) => (item.id || `style-${index}`) === value)
    if (!style) { setStyleName(''); setStylePrompt(''); setNegative(''); return }
    setStyleName(style.name); setStylePrompt(style.prompt); setNegative(style.negative_prompt || '')
  }
  function chooseCharacter(value: string) {
    setCharacter(value)
    const asset = assets.find((item) => item.kind === 'character' && item.name === value)
    if (asset?.positive_prompt) setPositive((current) => appendPrompts(current, [asset.positive_prompt]))
    if (asset?.negative_prompt) setNegative((current) => appendPrompts(current, [asset.negative_prompt]))
  }
  function addPrompt(field: PromptField, parts: string[]) {
    if (field === 'style_prompt') setStylePrompt((current) => appendPrompts(current, parts))
    else if (field === 'negative_prompt') setNegative((current) => appendPrompts(current, parts))
    else setPositive((current) => appendPrompts(current, parts))
  }
  const selectedKey = styleKey({ prompt: stylePrompt, negative_prompt: negative })
  const selectedStyleId = styles.findIndex((item) => item.name === styleName && styleKey(item) === selectedKey)
  const selectedStyleValue = selectedStyleId >= 0 ? (styles[selectedStyleId].id || `style-${selectedStyleId}`) : ''
  const selectedCount = previews.filter((item) => item.selected).length
  const focusedPreview = previews.find((item) => item.index === focusedPreviewIndex) || previews[0]
  const focusedPosition = focusedPreview ? previews.findIndex((item) => item.index === focusedPreview.index) : -1
  const allRecorded = previews.every((item) => !!item.history_id)
  const previewActions = focusedPreview && <ImageActions
    src={`/local/image/generator-preview/${previewId}/${focusedPreview.index}`}
    filename={`Lumina-${previewId.slice(0, 8)}-${focusedPreview.index + 1}.${focusedPreview.ext || 'png'}`}
  />
  const ready = config.api_key_configured && !!model.trim()

  useEffect(() => {
    if (previews.length && window.matchMedia('(max-width: 1240px)').matches) {
      requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    }
  }, [previews.length])

  function togglePreview(index: number) {
    setPreviews((current) => current.map((item) => item.index === index ? { ...item, selected: !item.selected } : item))
  }
  function moveFocusedPreview(direction: number) {
    if (previews.length < 2 || focusedPosition < 0) return
    const next = (focusedPosition + direction + previews.length) % previews.length
    setFocusedPreviewIndex(previews[next].index)
  }

  return (
    <section className="generator-page">
      <header className="studio-heading">
        <div className="studio-brand"><span className="studio-mark"><WandSparkles /></span><div><span className="studio-eyebrow">LUMINA · CREATIVE STUDIO</span><h1>生图工坊</h1><p>把画风、角色与灵感编排成一张候选图。</p></div></div>
        <div className="studio-heading-actions">
          <button type="button" className={`studio-service-chip ${ready ? 'is-ready' : 'is-unready'}`} onClick={() => setSettingsOpen(true)}><span className="service-dot"/><span><b>{ready ? (protocol === 'novelai' ? 'NovelAI 中转已连接' : '图片服务已配置') : '连接图片服务'}</b><small>{ready ? model : '设置 API 地址与密钥'}</small></span><Settings2 /></button>
          <button type="button" className="studio-gallery-link" onClick={() => setHistoryOpen(true)}><History/>生图历史</button>
          <button type="button" className="studio-gallery-link" onClick={goGallery}><ImagePlus/>打开画廊</button>
        </div>
      </header>

      <div className={`studio-workspace ${previews.length ? 'has-previews' : ''}`}>
        <section className="studio-panel studio-composer">
          <div className="studio-section-head"><div><span className="studio-step">01 / PROMPT</span><h2>提示词编排</h2><p>风格与主体分层写入，历史作品不会混进主体词。</p></div><span className="studio-library-count"><BookOpen/> {assets.length} 条我的词条</span></div>
          <div className="studio-prompt-tools">
            <SearchPicker label="绑定画风" value={selectedStyleValue} valueLabel={styleName || '选择画风预设'} options={styleOptions} emptyLabel="不使用画风" placeholder="搜索画风名称或提示词…" onChange={chooseStyle} kind="style"/>
            <SearchPicker label="角色" value={character} valueLabel={character || '选择角色（可选）'} options={characterOptions} emptyLabel="不指定角色" placeholder="搜索角色…" onChange={chooseCharacter}/>
          </div>
          <div className="studio-prompt-stack">
            <PromptArea label="风格正向词" caption={styleName || '画面质感、艺术家与渲染方式'} value={stylePrompt} onChange={setStylePrompt} onBlur={() => { if (!styleName.trim() && stylePrompt.trim()) setStyleName(suggestStyleName(stylePrompt)) }} open={() => setPicker('style_prompt')} placeholder="把整段风格词放在这里；选择画风会同时带入绑定反向词。" accent="lavender"/>
            <PromptArea label="主体正向词" caption="角色细节、姿势、动作、场景与构图" value={positive} onChange={setPositive} open={() => setPicker('positive_prompt')} placeholder="描述这张图里具体要出现什么。" accent="peach"/>
            <PromptArea label="反向词" caption="不希望出现在画面里的内容" value={negative} onChange={setNegative} open={() => setPicker('negative_prompt')} placeholder="写入需要排除的内容，或从画风成套带入。" accent="rose"/>
          </div>
          <div className="studio-prompt-foot"><span><ShieldCheck/>提示词只保存在本机</span><span>风格词与主体词会分开归档</span></div>
        </section>

        <section className="studio-panel studio-preview-panel" ref={previewRef} aria-label="候选预览" aria-busy={busy}>
          <div className="studio-preview-heading">
            <div><span className="studio-step">02 / PREVIEW</span><h2>产物预览 <span>{previews.length || (busy ? '…' : '—')}</span></h2>
              <p>{previews.length ? (allRecorded ? '已记入生图历史，勾选后可填写标题并存入画廊。' : '部分图片未记入历史，请及时保存。') : busy ? '候选图完成后会显示在这里。' : '最近 100 张候选图自动保存在本机生图历史中。'}</p>
            </div>
            {previews.length > 0 && <div className="studio-preview-actions">
              <button type="button" className="studio-discard" disabled={busy} onClick={() => void releasePreviews()}>结束预览</button>
              <button type="button" className="studio-save-selected" disabled={busy || selectedCount === 0} onClick={() => void savePreviews()}><CheckCircle2/>保存选中 · {selectedCount}</button>
            </div>}
          </div>
          {focusedPreview && previewId ? <>
            <div className="studio-preview-stage">
              {previewActions}
              <button type="button" className="studio-preview-image-trigger" onClick={() => setLightboxOpen(true)} aria-label={`放大查看候选图 ${focusedPosition + 1}`} title="点击放大查看">
                <img src={`/local/image/generator-preview/${previewId}/${focusedPreview.index}`} alt={`候选图片 ${focusedPosition + 1}`}/>
                <span className="studio-zoom-hint"><Eye/>点击放大查看</span>
              </button>
              <button type="button" className={`studio-preview-select ${focusedPreview.selected ? 'is-selected' : ''}`}
                disabled={focusedPreview.archived} aria-pressed={focusedPreview.selected}
                aria-label={focusedPreview.archived ? '已入画廊' : focusedPreview.selected ? '取消保留当前候选' : '保留当前候选'}
                onClick={() => togglePreview(focusedPreview.index)}>
                {focusedPreview.selected || focusedPreview.archived ? <Check/> : <Plus/>}
                <span>{focusedPreview.archived ? '已入画廊' : focusedPreview.selected ? '已选中保存' : '不保存此图'}</span>
              </button>
              <span className="studio-preview-seed">{focusedPreview.seed != null ? `SEED · ${focusedPreview.seed}` : `候选 ${String(focusedPosition + 1).padStart(2, '0')}`}</span>
            </div>
            {previews.length > 1 && <div className="studio-preview-thumbs" aria-label="切换候选图片">
              {previews.map((item, i) => <div key={`${previewId}-${item.index}`} className={`studio-preview-thumb ${item.index === focusedPreview.index ? 'is-active' : ''} ${item.selected ? 'is-selected' : ''}`}>
                <button type="button" className="studio-thumb-open" aria-label={`查看候选图 ${i + 1}`} aria-pressed={item.index === focusedPreview.index} onClick={() => setFocusedPreviewIndex(item.index)}>
                  <img src={`/local/image/generator-preview/${previewId}/${item.index}`} alt=""/><span>{String(i + 1).padStart(2, '0')}</span>
                </button>
                <button type="button" className="studio-thumb-select" disabled={item.archived}
                  aria-label={item.archived ? '已入画廊' : item.selected ? `取消保留候选图 ${i + 1}` : `保留候选图 ${i + 1}`}
                  aria-pressed={item.selected} onClick={() => togglePreview(item.index)}>
                  {item.selected || item.archived ? <Check/> : <Plus/>}
                </button>
              </div>)}
            </div>}
          </> : busy ? (
            <div className="studio-preview-empty is-loading" role="status">
              <LoaderCircle className="spin"/>
              <b>{transfer ? (transfer.received === null ? '等待图片服务响应' : '正在接收返回数据') : watch === 'recover' ? '正在查询上次任务' : '正在提交生图请求'}</b>
              {transfer && <span>已用 {transfer.elapsed} 秒{transfer.received !== null && ` · 已收到 ${transfer.received.toLocaleString()} 字节`}</span>}
              <span>请保持画廊服务运行。重新打开工坊可查看本次结果，不必再次提交。</span>
            </div>
          ) : hiddenPreview ? (
            <div className="studio-preview-empty" role="status"><span>{hiddenPreview}</span></div>
          ) : generationError ? (
            <div className="studio-preview-empty is-error" role="alert">
              <CircleAlert/><b>未取得候选图</b><span>{generationError}</span>
              <span>请先核对上游的请求和扣费记录，避免重复付费。</span>
            </div>
          ) : <div className="studio-preview-empty"><ImagePlus/><b>预览区已就绪</b><span>填写左侧提示词并点击右侧「开始生成候选图」。</span></div>}
        </section>

        <aside className="studio-panel studio-controls">
          <div className="studio-section-head"><div><span className="studio-step">03 / SETTINGS</span><h2>生成设置</h2><p>先选构图与张数，生成后再逐张决定。</p></div><span className="settings-orbit"><SlidersHorizontal/></span></div>
          <div className="studio-selected-model"><span className="model-glyph">✦</span><div><small>当前模型</small><b>{model || '尚未选择模型'}</b></div><button type="button" onClick={() => setSettingsOpen(true)} aria-label="更改模型">更改</button></div>
          <div className="studio-field-title"><b>画面比例</b><span>{size === 'auto' ? '自动' : size.replace('x', ' × ')}</span></div>
          <div className="studio-ratios">
            {[
              ['1024x1024', '1:1', '方形'], ['832x1216', '2:3', '人像'], ['1216x832', '3:2', '横幅'],
              ['768x1344', '9:16', '长图'], ['1344x768', '16:9', '宽屏'], ['auto', 'AUTO', '自动'],
            ].map(([value, ratio, name]) => <button type="button" key={value} disabled={value === 'auto' && protocol === 'novelai'} title={value === 'auto' && protocol === 'novelai' ? 'NovelAI 中转需要指定尺寸' : undefined} aria-pressed={size === value} className={size === value ? 'is-active' : ''} onClick={() => setSize(value)}><span className={`ratio-shape ${value === 'auto' ? 'ratio-auto' : value.includes('x') && Number(value.split('x')[0]) > Number(value.split('x')[1]) ? 'ratio-wide' : value === '1024x1024' ? 'ratio-square' : 'ratio-tall'}`}/><b>{ratio}</b><small>{name}</small></button>)}
          </div>
          <div className="studio-field-title studio-count-head"><b>候选张数</b><span>最多 4 张</span></div>
          <div className="studio-stepper"><span>本次生成</span><div><button type="button" aria-label="减少张数" disabled={count <= 1} onClick={() => setCount((n) => Math.max(1, n - 1))}><Minus/></button><strong>{String(count).padStart(2, '0')}</strong><button type="button" aria-label="增加张数" disabled={count >= 4} onClick={() => setCount((n) => Math.min(4, n + 1))}><Plus/></button></div></div>
          <button type="button" className="studio-advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced((value) => !value)}><span><SlidersHorizontal/>高级参数</span><span>{advanced ? '收起' : 'Seed · Steps · CFG'}<ChevronDown className={advanced ? 'turned' : ''}/></span></button>
          {advanced && <div className="studio-advanced-fields"><label>随机种子<input value={seed} onChange={(e) => setSeed(e.target.value)} inputMode="numeric" placeholder="留空则随机"/></label><label>采样步数<input type="number" min={1} max={200} value={steps} onChange={(e) => setSteps(e.target.value)}/></label><label>CFG / Scale<input type="number" min={0} max={protocol === 'novelai' ? 10 : 100} step={0.5} value={scale} onChange={(e) => setScale(e.target.value)}/></label></div>}
          <div className="studio-generate-wrap"><button type="button" className="studio-generate" disabled={busy || !!hiddenPreview || previews.length > 0 || !positive.trim() && !stylePrompt.trim()} onClick={() => void generate()}>{busy ? <LoaderCircle className="spin"/> : <WandSparkles/>}<span>{busy ? '正在生成候选图…' : previews.length ? '请先处理候选图' : '开始生成候选图'}</span><span className="generate-arrow">↗</span></button><small>{!ready ? '需要先连接图片服务；点击右上角配置。' : '结果先供你预览，不会自动写入画廊。上游可能会扣除额度。'}</small></div>
        </aside>
      </div>

      {historyOpen && <GenerationHistory previewId={previewId} edit={edit} close={() => setHistoryOpen(false)}
        archived={(id) => setPreviews((items) => items.map((p) => p.history_id === id ? { ...p, selected: false, archived: true } : p))}
        removed={(id) => setPreviews((items) => items.map((p) => p.history_id === id ? { ...p, history_id: null } : p))}
        reuse={(fields) => {
          setStyleName(fields.style_name || ''); setStylePrompt(fields.style_prompt || '')
          setPositive(fields.positive_prompt || ''); setNegative(fields.negative_prompt || '')
          setCharacter(fields.character_name || ''); setHistoryOpen(false)
          notify('已带入提示词，未发起生图请求')
        }} />}
      {lightboxOpen && focusedPreview && previewId && <Modal cls="studio-lightbox-backdrop" label={`放大预览候选图 ${focusedPosition + 1}`} close={() => setLightboxOpen(false)}>
        <section className="studio-lightbox">
          <header><div><span className="studio-step">FULL-SIZE PREVIEW</span><b>候选图 {String(focusedPosition + 1).padStart(2, '0')} / {String(previews.length).padStart(2, '0')}</b>{focusedPreview.seed != null && <small>Seed {focusedPreview.seed}</small>}</div>{previewActions}<button type="button" className="icon" aria-label="关闭放大预览" onClick={() => setLightboxOpen(false)}><X/></button></header>
          <div className="studio-lightbox-image"><img src={`/local/image/generator-preview/${previewId}/${focusedPreview.index}`} alt={`放大查看候选图片 ${focusedPosition + 1}`}/></div>
          <footer>{previews.length > 1 ? <><button type="button" className="studio-lightbox-nav" onClick={() => moveFocusedPreview(-1)}>← 上一张</button><span>可用按钮切换 · {focusedPosition + 1} / {previews.length}</span><button type="button" className="studio-lightbox-nav" onClick={() => moveFocusedPreview(1)}>下一张 →</button></> : <span>ESC 或点击关闭按钮返回工坊</span>}</footer>
        </section>
      </Modal>}
      {settingsOpen && <Services config={config} update={updateService} close={()=>setSettingsOpen(false)}/>}
      {picker && <Modal cls="dict-picker" label="提示词典" close={() => setPicker(null)}><Lexicon target={picker} close={() => setPicker(null)} apply={addPrompt}/></Modal>}
    </section>
  )
}

function SearchPicker({ label, value, valueLabel, options, emptyLabel, placeholder, onChange, kind, allowCustom }: { label: string; value: string; valueLabel: string; options: Choice[]; emptyLabel: string; placeholder: string; onChange: (value: string) => void; kind?: 'style'; allowCustom?: boolean }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const filtered = options.filter((option) => `${option.label} ${option.detail || ''} ${option.meta || ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <div className={`studio-picker ${kind === 'style' ? 'style-picker' : ''}`} ref={root}>
    <span className="studio-picker-label">{label}</span>
    <button type="button" className={`studio-picker-trigger ${open ? 'is-open' : ''} ${value ? 'has-value' : ''}`} aria-expanded={open} onClick={() => { setOpen((current) => !current); setQuery('') }}><span className="picker-trigger-icon">{kind === 'style' ? <Sparkles/> : <span className="picker-letter">人</span>}</span><span className="picker-trigger-copy"><small>{label}</small><b>{valueLabel}</b></span><ChevronDown className={open ? 'turned' : ''}/></button>
    {open && <div className="studio-picker-popover"><div className="picker-search"><Search/><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder}/></div><div className="picker-options" role="listbox" aria-label={label}><button type="button" className="picker-option picker-empty" role="option" aria-selected={!value} onClick={() => { onChange(''); setOpen(false) }}><span><b>{emptyLabel}</b><small>当前不使用此项</small></span>{!value && <Check/>}</button>{filtered.length === 0 && <p className="picker-no-results">没有匹配项</p>}{filtered.map((option) => <button type="button" key={option.value} className={`picker-option ${value === option.value ? 'is-current' : ''}`} role="option" aria-selected={value === option.value} onClick={() => { onChange(option.value); setOpen(false) }}><span><b>{option.label}</b><small>{kind === 'style' ? option.detail : option.detail?.slice(0, 100)}</small>{option.meta && <em>{option.meta}</em>}</span>{value === option.value && <Check/>}</button>)}</div><div className="picker-footer">{allowCustom && query.trim() && !options.some((item) => item.value === query.trim()) ? <button type="button" onClick={() => { onChange(query.trim()); setOpen(false) }}>使用自定义模型 ID：{query.trim()}</button> : options.length ? `${options.length} 个选项 · 搜索名称或提示词` : '还没有可选内容'}</div></div>}
  </div>
}

function PromptArea({ label, caption, value, onChange, open, placeholder, onBlur, accent }: { label: string; caption: string; value: string; onChange: (value: string) => void; open: () => void; placeholder?: string; onBlur?: () => void; accent: 'lavender' | 'peach' | 'rose' }) {
  return <div className={`studio-prompt-card accent-${accent}`}><div className="studio-prompt-card-head"><label><b>{label}</b><small>{caption}</small></label><button type="button" className="prompt-library-button" onClick={open}><BookOpen/>法典 / 我的词库</button></div><textarea aria-label={label} rows={3} maxLength={30000} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={placeholder}/><div className="prompt-card-foot"><span>{value.length ? `${value.length.toLocaleString()} 字符` : '尚未填写'}</span><span className="prompt-accent-dot"/></div></div>
}
