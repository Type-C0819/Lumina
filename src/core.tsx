import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ClipboardCopy, Copy, Download, Heart, LoaderCircle, X } from 'lucide-react'
import { motion } from 'motion/react'

export const blank = {
  title: '',
  character_name: '',
  style_id: '',
  style_independent: false,
  style_name: '',
  style_prompt: '',
  positive_prompt: '',
  negative_prompt: '',
  tags: [] as string[],
  model: '',
  seed: '',
  params: '',
  notes: '',
  favorite: false,
  featured: false,
  focus: 50,
}
export type Fields = typeof blank
export type Work = Fields & {
  id: string
  width: number
  height: number
  size: number
  ext: string
  created_at: string
  deleted_at?: string
  display_ratio?: number
  source: 'demo' | 'bot' | 'local' | 'generated'
  original_name: string
  colors: string[]
  rank?: number
}
export type Style = { id?: string; implicit?: boolean; independent?: boolean; name: string; prompt: string; negative_prompt?: string; works: Work[] }
const styleTextKey = (text = '') => text.trim().replace(/\r\n?/g, '\n')
export const recipeKey = (s: Pick<Style, 'prompt' | 'negative_prompt'>) =>
  `${styleTextKey(s.prompt)}\u0000${styleTextKey(s.negative_prompt)}`
export const styleKey = (s: Style) => s.id || recipeKey(s)
export function recipes(style: Style) {
  const items = new Map<string, { prompt: string; negative_prompt: string; works: Work[] }>()
  for (const work of style.works) {
    const recipe = { prompt: work.style_prompt, negative_prompt: work.negative_prompt }
    const key = recipeKey(recipe)
    if (!items.has(key)) items.set(key, { ...recipe, works: [] })
    items.get(key)!.works.push(work)
  }
  return items
}
export type Snapshot = {
  work_mode: boolean
  download_dir: string
  works: Work[]
  demo: 'auto' | 'show' | 'hide'
  revision: string
  bot: boolean
  path: string
  styles?: Style[]
}
export type Notice = (message: string, undo?: () => void) => void
export const image = (w: Work, kind = 'thumb') => `/local/image/${w.id}/${kind}`
export const bytes = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : n < 1024 ** 3
        ? `${(n / 1024 ** 2).toFixed(1)} MB`
        : `${(n / 1024 ** 3).toFixed(2)} GB`
export const date = (s: string) =>
  new Date(s)
    .toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    .replaceAll('/', '.')
// Matching happens on entry, not at render time: filtering or adding another
// character must never silently regroup previously saved works.
export const characterOf = (w: Work) => (w.source === 'demo' ? '' : w.character_name?.trim() || '')
export function groupCharacters(works: Work[]) {
  const groups = new Map<string, Work[]>()
  const cards: Work[][] = []
  for (const w of works) {
    const character = characterOf(w)
    const existing = character && groups.get(character)
    if (existing) existing.push(w)
    else {
      const card = [w]
      if (character) groups.set(character, card)
      cards.push(card)
    }
  }
  return cards
}
export function variantLabel(w: Work) {
  return (
    w.style_name ||
    w.style_prompt
      .split(/[，,;；\n]/, 1)[0]
      .trim()
      .slice(0, 60) ||
    w.original_name
  )
}
export function groupStyles(works: Work[]) {
  const groups = new Map<string, Style>()
  for (const w of works) {
    const prompt = w.style_prompt.trim()
    const negative_prompt = w.negative_prompt.trim()
    if (!prompt) continue
    const key = w.style_id || (w.style_independent ? w.id : recipeKey({ prompt, negative_prompt }))
    if (!groups.has(key)) groups.set(key, { id: w.style_id, name: w.style_name || w.title, prompt, negative_prompt, works: [] })
    const group = groups.get(key)!
    if ((!group.name || group.name === group.works[0]?.title) && w.style_name) group.name = w.style_name
    group.works.push(w)
  }
  return [...groups.values()]
}
export const tagList = (s: string) => [
  ...new Set(
    s
      .split(/[,，、\n]+/)
      .map((t) => t.trim())
      .filter(Boolean)
  ),
]
export function form(file: File, values?: Fields) {
  const fd = new FormData()
  fd.append('file', file)
  if (values)
    for (const [k, v] of Object.entries(values))
      fd.append(k, Array.isArray(v) ? JSON.stringify(v) : String(v))
  return fd
}
export async function request(path: string, data?: unknown, method?: 'GET' | 'POST' | 'PUT' | 'DELETE') {
  const isForm = data instanceof FormData
  let res: Response
  try {
    res = await fetch('/local/' + path, {
      headers: {
        'X-Lumina': 'gallery',
        ...(!isForm && data !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      method: method || (data === undefined ? 'GET' : 'POST'),
      body: isForm ? data : JSON.stringify(data),
    })
  } catch {
    throw Error('无法连接画廊服务，请确认启动窗口仍在运行')
  }
  if (!res.ok) {
    const e = await res.json().catch(() => ({}))
    throw Error(typeof e.detail === 'string' ? e.detail : '操作失败，请检查输入或磁盘空间')
  }
  return res
}
export async function api<T = unknown>(path: string, data?: unknown, method?: 'GET' | 'POST' | 'PUT' | 'DELETE'): Promise<T> {
  return (await request(path, data, method)).json()
}
export async function backup(ids?: string[]) {
  const { ticket } = await api<{ ticket: string }>('backup', ids || null)
  const a = document.createElement('a')
  a.href = '/local/download/' + ticket
  a.download = `Lumina-${new Date().toISOString().slice(0, 10)}.zip`
  a.click()
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请重试')
export const AppContext = createContext<{
  snapshot: Snapshot
  refresh: () => Promise<void>
  notify: Notice
  change: (ids: string[], action: string, fields?: Partial<Fields>) => Promise<boolean>
  open: (w: Work, collection?: Work[]) => void
  favorite: (w: Work) => void
  search: (s: string) => void
}>(null!)
export const useGallery = () => useContext(AppContext)
export function usePref<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem('lumina:' + key) ?? 'null') ?? initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {localStorage.setItem('lumina:' + key, JSON.stringify(value))}catch{window.dispatchEvent(new Event('lumina:storage-error'))}
  }, [value, key])
  return [value, set] as const
}
export function useKey(handler: (e: KeyboardEvent) => void) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const f = (e: KeyboardEvent) => ref.current(e)
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [])
}
export function CopyButton({
  text,
  label = '',
  title = '复制',
  cls = 'icon',
}: {
  text: string
  label?: string
  title?: string
  cls?: string
}) {
  const [copied, set] = useState(false)
  const { notify } = useGallery()
  return (
    <button
      className={cls + ' copy'}
      type="button"
      aria-label={title}
      title={title}
      disabled={!text}
      onClick={async (e) => {
        e.stopPropagation()
        try {
          await navigator.clipboard.writeText(text)
          set(true)
          setTimeout(() => set(false), 1600)
          notify('已复制到剪贴板')
        } catch {
          notify('无法访问剪贴板，请手动选中文字复制')
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {label && <span>{copied ? '已复制' : label}</span>}
    </button>
  )
}
// Use original pixels (not the cropped thumbnail, a URL, or prompt metadata).
// Clipboard image support is most portable with a single PNG representation.
async function clipboardPng(src: string) {
  const img = new Image()
  img.src = src
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法读取图片')
  ctx.drawImage(img, 0, 0)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error('无法转换图片'))), 'image/png')
  })
}

export function CopyImageButton({ src, cls = '' }: { src: string; cls?: string }) {
  const { notify } = useGallery()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(''), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])
  async function copy() {
    if (busy) return
    if (!navigator.clipboard?.write || !window.ClipboardItem) {
      notify('当前环境不支持复制图片，请下载原图')
      return
    }
    setBusy(true)
    try {
      // Start writing during the click gesture, even if image decoding is slow.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': clipboardPng(src) })])
      setCopied(src)
      notify('图片已复制，可按 Ctrl + V 粘贴')
    } catch {
      notify('复制图片失败，请检查剪贴板权限，或下载原图')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" className={`icon image-copy ${cls}`} title="复制图片" aria-label="复制图片"
      disabled={busy} onClick={(e) => { e.stopPropagation(); void copy() }}>
      {busy ? <LoaderCircle className="spin" /> : copied === src ? <Check /> : <ClipboardCopy />}
    </button>
  )
}

type ImageTarget =
  | { kind: 'work' | 'history'; id: string }
  | { kind: 'preview'; id: string; index: number }

type DownloadProps = { src: string; target: ImageTarget; filename?: string }

export function DownloadImageButton({ src, target, filename }: DownloadProps) {
  const { snapshot, notify } = useGallery()
  const [busy, setBusy] = useState(false)
  const label = filename ? '保存到本地' : '下载原图'
  if (!snapshot.download_dir) {
    return (
      <a className="icon" href={src} download={filename ?? true} title={label} aria-label={label}>
        <Download />
      </a>
    )
  }
  async function save() {
    setBusy(true)
    try {
      const { name } = await api<{ name: string }>('save-image', target)
      notify(`图片已保存：${name}`)
    } catch (error) {
      notify(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      className="icon"
      type="button"
      title={`${label} · ${snapshot.download_dir}`}
      aria-label={label}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation()
        void save()
      }}
    >
      {busy ? <LoaderCircle className="spin" /> : <Download />}
    </button>
  )
}

export function ImageActions(props: DownloadProps) {
  return (
    <span className="image-actions">
      <CopyImageButton src={props.src} />
      <DownloadImageButton {...props} />
    </span>
  )
}

export function Like({ work, cls = '' }: { work: Work; cls?: string }) {
  const { favorite } = useGallery()
  const label = work.favorite ? '取消收藏' : '收藏'
  return (
    <button
      type="button"
      aria-pressed={work.favorite}
      aria-label={label}
      title={label}
      className={`icon like ${work.favorite ? 'liked' : ''} ${cls}`}
      onClick={(e) => {
        e.stopPropagation()
        favorite(work)
      }}
    >
      <Heart fill={work.favorite ? 'currentColor' : 'none'} />
    </button>
  )
}
export type ModalSurface = { dialog: HTMLDialogElement; close: () => void }
export function Modal({
  surface,
  close,
  children,
  cls = '',
  label,
}: {
  close: () => void
  children: ReactNode
  cls?: string
  label: string
  surface?: (target: ModalSurface | null) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  const click = useRef(false)
  useEffect(() => {
    const d = ref.current!
    const prev = document.activeElement as HTMLElement
    d.showModal()
    // Opt-in overlays must be descendants of the modal; everything outside is inert.
    surface?.({ dialog: d, close: () => dismiss.current() })
    return () => {
      surface?.(null)
      d.close()
      prev?.focus({ preventScroll: true })
    }
  }, [surface])
  return createPortal(
    <dialog
      className={'backdrop ' + cls}
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        // A nested dialog may be a React child even when portaled to document.body.
        e.stopPropagation()
        e.preventDefault()
        close()
      }}
      onPointerDown={(e) => (click.current = e.target === ref.current)}
      onClick={(e) => {
        if (click.current && e.target === ref.current) close()
      }}
    >
      <motion.div
        className="panel"
        initial={{ opacity: 0, y: 12, scale: 0.975 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.26, ease: [0.22, 0.9, 0.35, 1] }}
      >
        {children}
      </motion.div>
      <div className="toast-layer" />
    </dialog>,
    document.body
  )
}
export function Close({ close }: { close: () => void }) {
  return (
    <button type="button" aria-label="关闭" title="关闭 · Esc" className="icon close" onClick={close}>
      <X />
    </button>
  )
}
export function Confirm({
  text,
  yes,
  no,
  ok = '确认',
}: {
  text: string
  yes: () => void
  no: () => void
  ok?: string
}) {
  return (
    <Modal label="确认操作" cls="confirm" close={no}>
      <h2>{ok}？</h2>
      <p>{text}</p>
      <footer>
        <button className="subtle" onClick={no}>
          取消
        </button>
        <button className="danger" onClick={yes}>
          {ok}
        </button>
      </footer>
    </Modal>
  )
}
