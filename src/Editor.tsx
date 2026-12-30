import { StyleBinding, useStyleSuggestion } from './StyleVariants'
import { SplitDialog, SplitStatus, pair, recognize, splitPair, type Split, type Pair, type Preview } from './PromptSplit'
import { merged } from './assembly'
import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronDown,
  ImagePlus,
  LoaderCircle,
  Plus,
  Sparkles,
  SwatchBook,
  X,
  Layers,
  ScanText,
} from 'lucide-react'
import {
  api,
  blank,
  characterOf,
  Close,
  Confirm,
  CopyButton,
  errorText,
  form,
  groupStyles,
  styleKey,
  image,
  Modal,
  tagList,
  useGallery,
  type Fields,
  type Work,
  type Style,
} from './core'
import { Lexicon, type PromptField } from './Lexicon'
import { suggestStyleName } from './Generator'

export type Draft = {
  character?: string
  work?: Work
  files?: File[]
  style?: Style
  template?: Work
  prompts?: Partial<Pick<Fields, PromptField>>
  generated?: {
    items: { url: string; fields: Partial<Fields>; archive: (values: Fields) => Promise<Work> }[]
    done: (works: Work[]) => void
  }
}
type Entry = {
  key: string
  file?: File
  url: string
  fields: Fields
  tagText: string
  // A generated label is only a fallback, never an explicit choice of style.
  suggestedName?: string
  nameEdited?: boolean
  literalCharacter?: boolean
  loading?: boolean
  read?: boolean
  split?: Split
  applied?: boolean
  adjusted?: boolean
  undoSplit?: Pair
  touched?: Partial<Record<keyof Fields, boolean>>
  error?: string
  archive?: (values: Fields) => Promise<Work>
}
// Unbound names from the studio and prompt splitter are suggestions, not user edits.
function recognizedFields<T extends Pair & { style_independent?: boolean }>(
  fields: T,
  keepName = false
) {
  if (keepName || fields.style_id || fields.style_independent || !fields.style_name)
    return { fields, suggestedName: undefined }
  return { fields: { ...fields, style_name: '' }, suggestedName: fields.style_name }
}

const initial = (d: Draft): Entry => {
  const f = { ...blank, character_name: d.character || '' }
  if (d.template) {
    const { style_name, style_prompt, positive_prompt, negative_prompt, model, params } = d.template
    Object.assign(f, { style_id: d.template.style_id || '', style_independent: !!d.template.style_independent, style_name, style_prompt, positive_prompt, negative_prompt, model, params })
  }
  if (d.work)
    for (const k of Object.keys(blank) as (keyof Fields)[])
      Object.assign(f, { [k]: d.work[k] ?? blank[k] })
  if (d.prompts) Object.assign(f, d.prompts)
  if (d.style) {
    f.style_id = d.style.id || ''
    f.negative_prompt = d.style.negative_prompt || ''
    f.style_prompt = d.style.prompt
    f.style_name = d.style.name
  }
  return {
    key: 'start',
    url: d.work ? image(d.work, 'original') : '',
    fields: f,
    tagText: f.tags.join('，'),
  }
}
type CharacterMatch = { name: string; suggestions: string[] }

function useCharacterMatches(entries: Entry[], original?: Work) {
  const { snapshot } = useGallery()
  const inputs = entries.map(({ fields, literalCharacter }) => ({
    name: fields.character_name.trim(),
    auto: !literalCharacter && fields.character_name.trim() !== original?.character_name,
  }))
  // Only refresh when names change. Ignore late responses while the user edits
  // another field or switches between batch entries.
  const query = inputs.some((item) => item.name && item.auto)
    ? JSON.stringify({ entries: inputs, exclude_id: original?.id })
    : ''
  const [preview, setPreview] = useState<{ query: string; matches?: CharacterMatch[] }>()
  useEffect(() => {
    if (!query) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const matches = await api<CharacterMatch[]>('characters/match', JSON.parse(query))
        if (active) setPreview({ query, matches })
      } catch {
        if (active) setPreview({ query })
      }
    }, 140)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, snapshot.revision])
  const ready = !!query && preview?.query === query
  return {
    matches:
      (ready && preview.matches) || inputs.map(({ name }) => ({ name, suggestions: [] as string[] })),
    checking: !!query && !ready,
    failed: ready && !preview.matches,
  }
}

const prompts = [
  ['style_prompt', '风格提示词', '把决定画风的关键词单独留在这里'],
  ['positive_prompt', '正面提示词', '主体、构图、光线与画面描述…'],
  ['negative_prompt', '负面提示词', '不希望出现在画面中的内容…'],
] as const

const promptParts = (text: string) =>
  text
    .split(/[,，;；\r\n]+/)
    .map((part) => part.trim())
    .filter(Boolean)
const promptKey = (text: string) =>
  promptParts(text)
    .map((part) => part.toLocaleLowerCase().replace(/\s+/g, ' '))
    .join('\u001f')
function fillPreview(entry: Entry, preview: Preview, split: Split, styles: Style[]): Entry {
  const { history, fields } = preview
  const source = { ...fields, ...history }
  // Typing only a name while metadata is loading must not block prompt extraction.
  const protectedPair = (['positive_prompt', 'style_prompt', 'style_id'] as const)
    .some(k => entry.fields[k] || entry.touched?.[k]) || (!!entry.fields.style_name && !entry.nameEdited)
  const filled = Object.fromEntries(Object.entries(source).filter(([key]) => {
    const k = key as keyof Fields
    if (entry.touched?.[k]) return false
    if (k === 'focus') return entry.fields.focus === 50
    if (protectedPair && (k === 'style_independent' || k === 'style_id' || k === 'style_name' || k === 'style_prompt')) return false
    return !entry.fields[k]
  }))
  const values = { ...entry.fields, ...filled }
  const read = !!history || Object.keys(fields).some(k => k !== 'focus')
  const applied = !!split.auto && !protectedPair
  if (applied) {
    Object.assign(values, splitPair(split))
    if (values.style_id && !styles.some(s => s.id === values.style_id)) values.style_id = ''
  } else if (protectedPair && !entry.fields.positive_prompt && !entry.touched?.positive_prompt) {
    // A preset may already be selected when dropping an image. Remove only a
    // proven duplicate, never a different style or a manually entered subject.
    if (split.auto && entry.fields.style_prompt && promptKey(entry.fields.style_prompt) === promptKey(splitPair(split).style_prompt)) {
      values.positive_prompt = splitPair(split).positive_prompt
    }
  }
  if (entry.nameEdited) values.style_name = entry.fields.style_name
  return {
    ...entry,
    ...(protectedPair ? { fields: values } : recognizedFields(values, entry.nameEdited)),
    read, loading: false, applied,
    split: split.raw && !protectedPair ? split : undefined,
    undoSplit: applied && values.style_prompt && Array.from(split.raw).length <= 30000 ? pair({ positive_prompt: split.raw }) : undefined,
  }
}
export function Editor({
  draft,
  close,
  saved,
}: {
  draft: Draft
  close: () => void
  saved: (added: Work[]) => void
}) {
  const { snapshot, refresh, notify } = useGallery()
  const editing = !!draft.work
  const generated = !!draft.generated
  const importing = !editing && !generated
  const [entries, set] = useState<Entry[]>(() => draft.generated?.items.map(({ url, fields, archive }) => ({
    key: url, url, archive,
    ...recognizedFields({ ...blank, ...fields, title: '' }),
    tagText: fields.tags?.join('，') || '',
  })) ?? [initial(draft)])
  const [idx, select] = useState(0)
  const entry = entries[idx] || entries[0]
  const v = entry.fields
  const tags = tagList(entry.tagText)
  const isNsfw = (tag: string) => tag.normalize('NFKC').toLowerCase() === 'nsfw'
  const markedPrivate = tags.some(isNsfw)
  const title = v.title.trim()
  const sameTitles = entries.every((e) => e.fields.title.trim() === title)
  const { matches, checking, failed: matchFailed } = useCharacterMatches(entries, draft.work)
  const { name: character, suggestions } = matches[idx] || matches[0]
  const completed = character !== v.character_name.trim()
  const count = character
    ? snapshot.works.filter(
        (w) => !w.deleted_at && w.id !== draft.work?.id && characterOf(w) === character
      ).length + matches.filter((m) => m.name === character).length
    : 0
  const [extended, extend] = useState(false),
    [lexTarget, setLexTarget] = useState<PromptField | null>(null),
    [picker, setPicker] = useState(false),
    [dirty, mark] = useState(false),
    [confirm, ask] = useState(''),
    [progress, saving] = useState(-1),
    [over, hover] = useState(false)
  const [linkOnly, setLinkOnly] = useState(false)
  const [review, setReview] = useState<Split | null>(null)
  const [rechecking, setRechecking] = useState(false)
  const busy = progress >= 0 || rechecking
  const pending = entries.some((e) => e.loading)
  const input = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const urls = useRef(new Set<string>())
  const body = useRef<HTMLDivElement>(null)
  const styles = snapshot.styles?.length ? snapshot.styles : groupStyles(snapshot.works.filter((w) => !w.deleted_at))
  const boundStyle = v.style_independent ? undefined : v.style_id
    ? styles.find(s => s.id === v.style_id)
    : draft.work && styles.find(s => s.id && !s.independent && s.works.some(w => w.id === draft.work!.id))
  const suggestion = useStyleSuggestion(v, boundStyle)
  // Derive the preview without binding an ID or touching the prompt-split undo state.
  const matchedName = !editing && !v.style_id && suggestion?.auto ? suggestion.name : ''
  const displayName = entry.nameEdited
    ? v.style_name
    : v.style_name || matchedName || entry.suggestedName || ''
  const allTags = [...new Set(snapshot.works.filter((w) => !w.deleted_at).flatMap((w) => w.tags))]
  const patch = (changes: Partial<Fields>, extra: Partial<Entry> = {}) => {
    mark(true)
    const keys = Object.keys(changes)
    const editsPair = keys.some(k => ['style_prompt', 'positive_prompt', 'style_id'].includes(k))
    set((list) => list.map((e) => e.key !== entry.key ? e : {
      ...e,
      fields: { ...e.fields, ...changes },
      ...('style_prompt' in changes || 'style_name' in changes ? { suggestedName: undefined } : {}),
      touched: { ...e.touched, ...Object.fromEntries(keys.map(k => [k, true])) },
      ...(editsPair ? { applied: false, undoSplit: undefined, adjusted: true } : {}),
      ...extra,
    }))
  }
  function undoSplit() {
    if (!entry.undoSplit) return
    const previous = entry.undoSplit
    patch(
      { ...previous, style_name: entry.nameEdited ? v.style_name : previous.style_name },
      { applied: false, adjusted: false, undoSplit: undefined }
    )
  }
  function setCharacter(name: string, literalCharacter = false) {
    patch({ character_name: name }, { literalCharacter })
  }
  function remove(item: Entry) {
    if (item.url) {
      URL.revokeObjectURL(item.url)
      urls.current.delete(item.url)
    }
    const rest = entries.filter((e) => e.key !== item.key)
    set(rest.length ? rest : [initial(draft)])
    select(Math.max(0, Math.min(idx, rest.length - 1)))
    mark(!!rest.length)
  }
  async function read(items: Entry[]) {
    const previews = new Map<string, Preview>()
    for (const item of items) {
      if (!urls.current.has(item.key)) continue
      try {
        const result = await api<Preview>('preview?recognize=true', form(item.file!))
        if (urls.current.has(item.key)) previews.set(item.key, result)
      } catch (e) {
        set(list => list.map(row => row.key === item.key ? { ...row, loading: false, error: errorText(e) } : row))
      }
    }
    const keys = [...previews.keys()].filter(key => urls.current.has(key))
    if (!keys.length) return
    const splits = await recognize(keys.map(key => previews.get(key)!))
    set(list => list.map(e => {
      const i = keys.indexOf(e.key)
      return i === -1 ? e : fillPreview(e, previews.get(e.key)!, splits[i], styles)
    }))
  }
  async function recheck() {
    if (!draft.work || busy) return
    setRechecking(true)
    try {
      const preview = await api<Preview>(`works/${draft.work.id}/prompt-preview`)
      const current = !preview.fields.positive_prompt && !preview.history
      if (current) {
        if (!v.positive_prompt) return notify('原图中没有可供分割的正向提示词')
        if (v.style_prompt && !v.positive_prompt.includes(v.style_prompt)) preview.history = v
        else preview.fields = { positive_prompt: v.positive_prompt, negative_prompt: v.negative_prompt }
      }
      const [info] = await recognize([preview])
      if (current && info.reason === 'history') info.reason = 'manual'
      if (info.raw) setReview({ ...info, current })
      else notify('未找到正向提示词')
    } catch (error) {
      notify(errorText(error))
    } finally {
      setRechecking(false)
    }
  }
  function add(files: File[]) {
    if (busy || !importing) return
    const keep = entries.filter((e) => e.file)
    const valid = files
      .filter(
        (f) => /^image\/(jpeg|png|webp|gif)$/i.test(f.type) || /\.(jpe?g|png|webp|gif)$/i.test(f.name)
      )
      .slice(0, Math.max(0, 100 - keep.length))
    if (valid.length < files.length) notify('仅支持 PNG、JPEG、WebP、GIF，每批最多 100 张')
    if (!valid.length) return
    const items = valid.map((file, i) => {
      const base = keep.length ? initial(draft) : entries[0]
      const url = URL.createObjectURL(file)
      urls.current.add(url)
      return {
        ...base,
        key: url,
        url,
        file,
        loading: true,
        fields: {
          ...base.fields,
          title:
            base.fields.title && i === 0
              ? base.fields.title
              : file.name.replace(/\.[^.]+$/, '').slice(0, 240),
        },
      }
    })
    set([...keep, ...items])
    mark(true)
    select(keep.length)
    void read(items)
  }
  useEffect(() => {
    if (generated) titleInput.current?.focus()
    if (draft.files) add(draft.files)
    return () => {
      urls.current.forEach((u) => URL.revokeObjectURL(u))
      urls.current.clear()
    }
  }, [])
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (importing && !lexTarget && !review && e.clipboardData?.files.length) {
        e.preventDefault()
        add(Array.from(e.clipboardData.files))
      }
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  })
  function quit() {
    if (!busy) dirty ? ask('exit') : close()
  }
  async function save() {
    if (importing && !entry.file) {
      input.current?.click()
      return
    }
    if (busy || pending || checking) return
    const missing = entries.findIndex((item) => !item.fields.title.trim())
    if (generated && missing !== -1) {
      select(missing)
      titleInput.current?.focus()
      notify(entries.length > 1 ? `请填写第 ${missing + 1} 张的作品标题，或使用「统一标题」` : '请填写作品标题')
      return
    }
    saving(0)
    const failed: Entry[] = []
    const added: Work[] = []
    try {
      for (const [i, item] of entries.entries()) {
        // Resolve character names against the original batch. Style matching runs
        // at insertion even for entries never opened or saved before debounce.
        const fields = {
          ...item.fields, tags: tagList(item.tagText), character_name: matches[i].name,
          ...(!editing && item.suggestedName && { suggested_style_name: item.suggestedName }),
        }
        try {
          if (editing) {
            await api('change', { action: 'edit', ids: [draft.work!.id], fields, character_auto: false })
          } else if (item.archive) {
            added.push(await item.archive(fields))
          } else {
            const data = form(item.file!, fields)
            data.set('character_auto', 'false')
            added.push(await api<Work>('works', data))
          }
        } catch (e) {
          failed.push({ ...item, error: errorText(e) })
        }
        saving(i + 1)
      }
      await refresh()
      if (failed.length) {
        set(failed)
        select(0)
        notify(`${entries.length - failed.length} 幅已保存，${failed.length} 幅未保存`)
        return
      }
      saved(added)
      notify(editing ? '作品信息已更新' : `已添加 ${entries.length} 幅作品`)
    } catch (e) {
      notify(errorText(e))
    } finally {
      saving(-1)
    }
  }
  const applyAll = () => {
    set((list) =>
      list.map((e) => ({
        ...e,
        tagText: entry.tagText,
        suggestedName: entry.suggestedName,
        nameEdited: entry.nameEdited,
        split: undefined, undoSplit: undefined, applied: false,
        fields: {
          ...e.fields,
          style_id: v.style_id,
          style_independent: v.style_independent,
          style_name: v.style_name,
          style_prompt: v.style_prompt,
          negative_prompt: v.negative_prompt,
          positive_prompt: v.positive_prompt,
          model: v.model,
        },
      }))
    )
    ask('')
    notify('已应用到本批全部作品')
  }
  return (
    <Modal cls="editor" label={editing ? '编辑作品' : '添加作品'} close={quit}>
      <div className="modal-top">
        <h2>
          {editing ? '编辑作品' : '添加作品'}
          {entries.length > 1 && (
            <span className="count">
              {idx + 1} / {entries.length}
            </span>
          )}
        </h2>
        <Close close={quit} />
      </div>
      <div
        className="editor-body"
        ref={body}
        onDragOver={(e) => {
          if (importing) {
            e.preventDefault()
            hover(true)
          }
        }}
        onDragLeave={(e) => {
          if (!body.current?.contains(e.relatedTarget as Node)) hover(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          hover(false)
          add(Array.from(e.dataTransfer.files))
        }}
      >
        <div className={'file-side ' + (over ? 'over' : '')}>
          <input
            hidden
            multiple
            type="file"
            ref={input}
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => {
              add(Array.from(e.target.files || []))
              e.target.value = ''
            }}
          />
          {entry.url ? (
            <>
              <div className="file-preview">
                <img src={entry.url} alt="预览" />
                {importing && !busy && (
                  <button
                    className="glass icon"
                    title="移除这张图片"
                    aria-label="移除这张图片"
                    onClick={() => remove(entry)}
                  >
                    <X />
                  </button>
                )}
              </div>
              {(importing || entries.length > 1) && (
                <div className="film">
                  {importing && <button className="more" title="继续添加" onClick={() => input.current?.click()}>
                    <Plus />
                  </button>}
                  {entries.map((e, i) => (
                    <button
                      key={e.key}
                      className={(entry === e ? 'current ' : '') + (e.error ? 'invalid' : '')}
                      disabled={busy}
                      onClick={() => {
                        select(i)
                        setPicker(false)
                      }}
                    >
                      <img src={e.url} alt={e.file?.name || `待保存图片 ${i + 1}`} />
                    </button>
                  ))}
                </div>
              )}
              {entry.error ? (
                <p className="error">{entry.error}</p>
              ) : generated ? (
                <p><Sparkles />已带入生成信息，请{entries.length > 1 ? '逐张填写或统一设置' : '填写'}作品标题</p>
              ) : entry.loading ? (
                <p>
                  <LoaderCircle className="spin" />
                  读取图片信息…
                </p>
              ) : entry.read ? (
                <p>
                  <ScanText />
                  {entry.split?.reason === 'history' ? '已匹配本机生图记录' : '已从图片读取生成信息，请核对'}
                </p>
              ) : draft.template ? (
                <p>
                  <Sparkles />
                  已沿用《{draft.template.title}》的提示词
                </p>
              ) : importing ? (
                <p><ScanText />未检测到生成元数据，可手动填写</p>
              ) : null}
            </>
          ) : (
            <button className="drop" onClick={() => input.current?.click()}>
              <span>
                <ImagePlus />
              </span>
              <b>将图片拖到这里</b>
              {draft.template && <small>已沿用原作品的三段提示词</small>}
              <em>选择文件</em>
              <small>
                或按 Ctrl + V 粘贴图片
                <br />
                PNG、JPEG、WebP、GIF · 单张至多 50 MB
              </small>
            </button>
          )}
        </div>
        <div className="fields">
          <fieldset disabled={busy}>
            <div className="field">
              <div className="spread">
                <label htmlFor="work-title">作品标题</label>
                {entries.length > 1 && (
                  <button className="link" disabled={!title || sameTitles} onClick={() => ask('title')}>
                    <Layers /> 统一标题
                  </button>
                )}
              </div>
              <input
                id="work-title"
                ref={titleInput}
                required={generated}
                maxLength={240}
                value={v.title}
                onChange={(e) => patch({ title: e.target.value })}
                placeholder={generated ? '给这张图起个名字（必填）' : '给作品起个名字，留空使用文件名'}
              />
            </div>
            <div className="field character-field">
              <div className="spread">
                <label htmlFor="character-name">角色名</label>
                {draft.work && !character && !draft.work.character_name && (
                  <button className="link" onClick={() => setCharacter(draft.work!.title)}>
                    填入原标题
                  </button>
                )}
                {entries.length > 1 && (
                  <button
                    className="link"
                    disabled={!character || checking || matches.every((m) => m.name === character)}
                    onClick={() => ask('character')}
                  >
                    <Layers /> 统一角色
                  </button>
                )}
              </div>
              <input
                id="character-name"
                maxLength={240}
                autoComplete="off"
                value={v.character_name}
                onChange={(e) => setCharacter(e.target.value)}
                placeholder="输入全名或部分名字，留空则单独展示"
              />
              {matchFailed ? (
                <small role="status">暂时无法匹配，保存时将使用输入的角色名。</small>
              ) : !checking && (completed || count > 1) ? (
                <small className="character-hint" role="status">
                  <Layers />
                  <span>
                    {completed && `将补全为「${character}」 · `}角色收纳 · {count} 幅
                  </span>
                  {completed && (
                    <button className="link" onClick={() => setCharacter(v.character_name, true)}>
                      保留原输入
                    </button>
                  )}
                </small>
              ) : null}
              {suggestions.length > 0 && (
                <>
                  <small role="status">选择已有角色，或保留输入的名字：</small>
                  <div className="suggestions">
                    {suggestions.map((name) => (
                      <button key={name} onClick={() => setCharacter(name, true)}>
                        {name}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            {entry.split && (
              <SplitStatus data={entry.split} applied={!!entry.applied} adjusted={entry.adjusted}
                open={() => setReview(entry.split!)}
                undo={entry.undoSplit ? undoSplit : undefined} />
            )}
            {v.style_prompt.trim().length >= 10 && v.positive_prompt.includes(v.style_prompt.trim()) && (
              <small className="duplicate-style">正面提示词中也含有整段画风，请核对是否重复。</small>
            )}
            <div className="field relative">
              <div className="spread">
                <label htmlFor="style-name">画风名称</label>
                {editing && <button type="button" className="link recheck" onClick={recheck}><ScanText />重新识别</button>}
                <button disabled={!styles.length} className="link" onClick={() => {setLinkOnly(!!v.style_prompt.trim() || !!v.negative_prompt.trim()); setPicker(!picker)}}>
                  <SwatchBook />
                  从画风库选择
                  <ChevronDown />
                </button>
              </div>
              <input
                id="style-name"
                maxLength={120}
                value={displayName}
                onInput={(e) => patch({ style_name: e.currentTarget.value }, { nameEdited: true })}
                onBlur={() => {
                  if (entry.nameEdited && !v.style_name.trim()) patch({ style_name: '' }, { nameEdited: false })
                }}
                placeholder="例如：日系水彩"
              />
              <StyleBinding
                key={entry.key + v.style_id}
                style={boundStyle}
                suggestion={suggestion}
                fields={v}
                patch={patch}
              />
              {picker && (
                <div className="popover styles-menu">
                  <div className="spread">
                    <b>使用已有画风</b>
                    <Close close={() => setPicker(false)} />
                  </div>
                  <div className="link-mode">
                    <button type="button" aria-pressed={linkOnly} onClick={() => setLinkOnly(true)}>仅关联 · 保留原词</button>
                    <button type="button" aria-pressed={!linkOnly} onClick={() => setLinkOnly(false)}>使用配方 · 替换正反词</button>
                  </div>
                  {styles.map((s) => (
                    <button
                      key={styleKey(s)}
                      onClick={() => {
                        patch({ style_id: s.id || '', style_independent: false, style_name: s.name,
                          ...(!linkOnly && {style_prompt: s.prompt, negative_prompt: s.negative_prompt || ''}) })
                        setPicker(false)
                      }}
                    >
                      {s.works[0] ? <img src={image(s.works[0])} alt="" /> : <span className="style-picker-placeholder"><Sparkles /></span>}
                      <span>
                        <b>{s.name}</b>
                        <small>{s.prompt}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {prompts.map(([key, label, ph]) => (
              <div className="field" key={key}>
                <div className="spread">
                  <label htmlFor={key}>
                    {key === 'style_prompt' && <Sparkles />}
                    {label}
                  </label>
                  <span className="prompt-actions">
                    <button
                      type="button"
                      className="link prompt-dictionary"
                      aria-label={label + '查词'}
                      disabled={pending}
                      onClick={() => setLexTarget(key)}
                    >
                      <BookOpen />
                      查词
                    </button>
                    {v[key] && <CopyButton text={v[key]} title={'复制' + label} />}
                  </span>
                </div>
                <textarea
                  data-prompt-slot={key}
                  id={key}
                  maxLength={30000}
                  rows={key === 'positive_prompt' ? 4 : 3}
                  value={v[key]}
                  placeholder={ph}
                  onBlur={(e) => {
                    if (key !== 'style_prompt' || entry.nameEdited || entry.suggestedName || v.style_name) return
                    if (!e.target.value.trim()) return
                    const name = suggestStyleName(e.target.value)
                    if (editing) patch({ style_name: name })
                    else patch({}, { suggestedName: name })
                  }}
                  onChange={(e) => {
                    const value = e.target.value
                    patch({ [key]: value })
                  }}
                />
              </div>
            ))}
            <label>
              标签
              <input
                value={entry.tagText}
                onChange={(e) => patch({}, { tagText: e.target.value })}
                placeholder="用逗号分隔，如：夜景，插画"
              />
            </label>
            {!!allTags.length && (
              <div className="suggestions">
                {allTags
                  .filter((t) => !isNsfw(t) && !tags.includes(t))
                  .slice(0, 6)
                  .map((t) => (
                    <button
                      key={t}
                      onClick={() => patch({}, { tagText: [...tagList(entry.tagText), t].join('，') })}
                    >
                      + {t}
                    </button>
                  ))}
              </div>
            )}
            <div className="flags">
              <button
                className={v.favorite ? 'active' : ''}
                onClick={() => patch({ favorite: !v.favorite })}
              >
                <i>{v.favorite && <Check />}</i>加入收藏
              </button>
              <button
                className={v.featured ? 'active' : ''}
                onClick={() => patch({ featured: !v.featured })}
              >
                <i>{v.featured && <Check />}</i>设为首页精选
              </button>
              <button
                className={markedPrivate ? 'active' : ''}
                aria-pressed={markedPrivate}
                title="添加或移除 NSFW 标签。工作模式也会自动检查作品资料。"
                onClick={() => {
                  const next = markedPrivate ? tags.filter((t) => !isNsfw(t)) : [...tags, 'NSFW']
                  patch({}, { tagText: next.join('，') })
                }}
              >
                <i>{markedPrivate && <Check />}</i>工作模式隐藏
              </button>
            </div>
            {v.featured && (
              <div className="crop">
                <img
                  src={entry.url || undefined}
                  alt="精选横幅预览"
                  onLoad={(e) => {
                    const im = e.currentTarget
                    im.style.aspectRatio = im.naturalWidth / im.naturalHeight < 1.25 ? '2.97' : '4.15'
                  }}
                  style={{ objectPosition: `center ${v.focus}%` }}
                />
                <label>
                  横幅位置
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={v.focus}
                    onChange={(e) => patch({ focus: +e.target.value })}
                  />
                </label>
              </div>
            )}
            <button
              className="spread disclosure"
              aria-expanded={extended}
              onClick={() => extend(!extended)}
            >
              模型、种子与其他参数 <ChevronDown />
            </button>
            {extended && (
              <>
                <div className="pair">
                  <label>
                    模型
                    <input
                      value={v.model}
                      maxLength={240}
                      onChange={(e) => patch({ model: e.target.value })}
                    />
                  </label>
                  <label>
                    Seed
                    <input
                      value={v.seed}
                      maxLength={240}
                      onChange={(e) => patch({ seed: e.target.value })}
                    />
                  </label>
                </div>
                <label>
                  生成参数
                  <textarea
                    rows={3}
                    maxLength={16000}
                    value={v.params}
                    onChange={(e) => patch({ params: e.target.value })}
                    placeholder="采样器、步数、CFG…"
                  />
                </label>
                <label>
                  创作笔记
                  <textarea
                    maxLength={16000}
                    value={v.notes}
                    onChange={(e) => patch({ notes: e.target.value })}
                  />
                </label>
              </>
            )}
          </fieldset>
        </div>
      </div>
      <footer className="modal-foot">
        {entries.length > 1 && (
          <button className="link batch" disabled={busy || pending} onClick={() => ask('apply')}>
            <Layers />
            批量套用
          </button>
        )}
        <button className="subtle" onClick={quit} disabled={busy}>
          取消
        </button>
        <button className="primary" disabled={pending || busy || checking} onClick={save}>
          {rechecking ? '正在识别…' : busy ? (
            <>
              <LoaderCircle className="spin" />
              {progress} / {entries.length}
            </>
          ) : editing ? (
            '保存修改'
          ) : entries.length > 1 ? (
            `保存 ${entries.length} 幅`
          ) : (
            '保存作品'
          )}
        </button>
      </footer>
      {review && (
        <SplitDialog data={review} close={() => setReview(null)} apply={(next, at, reverse) => {
          const reset = !next.style_prompt && next.positive_prompt === review.raw
          const original = at === review.at && reverse === !!review.reverse
          const split: Split = original || reset ? review : {
            raw: review.raw, offsets: review.offsets, at, reverse, reason: 'manual',
          }
          if (next.style_id && !styles.some(s => s.id === next.style_id)) next.style_id = ''
          if ((boundStyle && (editing || entry.touched?.style_id)) || v.style_independent) {
            next.style_id = v.style_id
            next.style_name = v.style_name
          }
          if (entry.nameEdited) next.style_name = v.style_name
          const { fields, suggestedName } = recognizedFields(
            next, editing || entry.nameEdited || v.style_independent
          )
          patch(fields, { undoSplit: pair(v), applied: !reset, adjusted: false, split, suggestedName })
          setReview(null)
        }} />
      )}
      {confirm === 'exit' && (
        <Confirm
          text="离开后，本次尚未保存的内容会丢失。"
          ok="放弃修改"
          no={() => ask('')}
          yes={close}
        />
      )}
      {confirm === 'character' && (
        <Confirm
          text={`将本批 ${entries.length} 幅作品的角色名统一为「${character}」。每幅的标题、画风和提示词保持不变。`}
          ok="统一为当前角色"
          no={() => ask('')}
          yes={() => {
            mark(true)
            set((list) =>
              list.map((e) => ({
                ...e,
                literalCharacter: true,
                fields: { ...e.fields, character_name: character },
              }))
            )
            ask('')
          }}
        />
      )}
      {confirm === 'title' && (
        <Confirm
          text={`将本批 ${entries.length} 幅作品的标题统一为「${title}」。每幅的画风、提示词和其他信息保持不变。`}
          ok="统一为当前标题"
          no={() => ask('')}
          yes={() => {
            mark(true)
            set((list) => list.map((e) => ({ ...e, fields: { ...e.fields, title } })))
            ask('')
          }}
        />
      )}
      {lexTarget && (
        <Modal cls="dict-picker" label="提示词典" close={() => setLexTarget(null)}>
          <Lexicon
            target={lexTarget}
            close={() => setLexTarget(null)}
            apply={(prompts)=>{
              const next=merged(entry.fields,prompts)
              if(!next){notify('组合超过提示词 30,000 字符的上限');return}
              patch(next);notify('已追加到作品提示词');setLexTarget(null)
            }}
          />
        </Modal>
      )}
      {confirm === 'apply' && (
        <Confirm
          text="使用当前作品的画风、三段提示词、标签和模型覆盖本批其他图片的对应字段。标题、角色名和种子保持不变。"
          ok="套用到全部"
          no={() => ask('')}
          yes={applyAll}
        />
      )}
    </Modal>
  )
}
