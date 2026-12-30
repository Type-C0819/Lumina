import { createContext, useContext, useState, useEffect, type ReactNode } from 'react'
import { Layers } from 'lucide-react'
import { useGallery, usePref, type Fields, type ModalSurface } from './core'

export const slots = ['style_prompt', 'positive_prompt', 'negative_prompt'] as const
export type Slot = (typeof slots)[number]
export const titles: Record<Slot, string> = {
  style_prompt: '风格正向词',
  positive_prompt: '主体正向词',
  negative_prompt: '反向词',
}
export type Prompts = Partial<Pick<Fields, Slot | 'style_id' | 'style_independent'>>
export type Piece = {
  uid: string
  title: string
  prompt: string
  kind: string
  separator?: string
  styleId?: string
}
export type Mix = Record<Slot, Piece[]>
export const emptyMix = (): Mix => ({ style_prompt: [], positive_prompt: [], negative_prompt: [] })
export function rawPiece(prompt: string, title = prompt): Piece {
  return { uid: crypto.randomUUID(), title, prompt, kind: 'book' }
}
export function output(item: Piece, nai: boolean) {
  if (!nai || item.kind === 'book') return item.prompt
  if (item.kind === 'artist') return `artist:${item.prompt}`
  return item.prompt.length <= 3
    ? item.prompt
    : item.prompt.replace(/(?<=[\p{L}\d)])_(?=[\p{L}\d(])/gu, ' ')
}
export function appendPrompts(original: string, parts: string[]) {
  let text = original
  for (const part of parts) {
    if (!part.trim()) continue
    if (text.trim())
      text += /[,，]\s*$/.test(text) ? (/\s$/.test(text) ? '' : ' ') : /^[,，]/.test(part) ? '' : ', '
    text += part
  }
  return text
}
export function renderSlot(items: Piece[], nai: boolean) {
  return items.reduce((s, item) => {
    const t = output(item, nai)
    if (!s) return t
    return item.separator !== undefined ? s + item.separator + t : appendPrompts(s, [t])
  }, '')
}
// Split only top-level commas. Preserve exact delimiters and opaque weighted recipes.
export function tokenize(value: string): Piece[] {
  if (!value) return []
  if (value.includes('::')) return [rawPiece(value)]
  const parts: Piece[] = []
  let depth = 0,
    start = 0,
    separator: string | undefined
  for (let k = 0; k < value.length; k++) {
    const c = value[k]
    if (c === '\\') {
      k++
      continue
    }
    if ('([{<'.includes(c)) depth++
    else if (')]}>'.includes(c)) depth--
    if (depth < 0) return [rawPiece(value)]
    if (depth === 0 && (c === ',' || c === '，')) {
      const part = value.slice(start, k)
      if (!part.trim()) return [rawPiece(value)]
      parts.push({ ...rawPiece(part), separator })
      const offset = k
      while (/\s/.test(value[k + 1] || '')) k++
      separator = value.slice(offset, k + 1)
      start = k + 1
    }
  }
  if (depth || !value.slice(start).trim()) return [rawPiece(value)]
  parts.push({ ...rawPiece(value.slice(start)), separator })
  return parts
}
export function materialize(mix: Mix, nai: boolean) {
  const fields: Prompts = Object.fromEntries(slots.map((k) => [k, renderSlot(mix[k], nai)]))
  // A blend of different presets has no single owner.
  const ids = new Set(mix.style_prompt.map((piece) => piece.styleId).filter(Boolean))
  if (ids.size) fields.style_id = ids.size === 1 ? [...ids][0] : ''
  return fields
}
export function merged(current: Prompts, incoming: Prompts) {
  const patch: Prompts = {}
  for (const slot of slots) {
    const text = appendPrompts(current[slot] || '', [incoming[slot] || ''])
    if (text.length > 30000) return null
    if (incoming[slot]?.trim()) patch[slot] = text
  }
  if (patch.style_prompt && incoming.style_id !== undefined) {
    patch.style_independent = false
    patch.style_id = current.style_id && current.style_id !== incoming.style_id ? '' : incoming.style_id
  }
  return patch
}
export function collect(mix: Mix, fields: Prompts, title?: string) {
  const next = { ...mix }
  for (const k of slots) {
    const text = fields[k]
    if (!text?.trim()) continue
    const pieces = title ? [rawPiece(text, title)] : tokenize(text)
    if (k === 'style_prompt' && fields.style_id) {
      for (const piece of pieces) piece.styleId = fields.style_id
    }
    next[k] = [...mix[k], ...pieces]
  }
  return next
}
export type Layout = 'quick' | 'full'
export const orbDefaults = {
  enabled: true,
  hover: true,
  snap: true,
  fade: true,
  size: 48,
  opacity: 65,
  mode: 'last' as Layout | 'last',
  last: 'quick' as Layout,
  locked: false,
  placed: false,
  side: 'right',
  x: 0,
  y: 0.63,
  w: 462,
  h: 820,
  dx: 0,
  dy: 0,
}
export type Plan = { id: string; name: string; mix: Mix }
function useWorkspace(send: (fields: Prompts) => boolean) {
  const { snapshot, notify } = useGallery()
  const [prefs, savePrefs] = usePref('orb-v1', orbDefaults)
  const [plans, savePlans] = usePref<Plan[]>(`plans:${snapshot.path}:${snapshot.work_mode}`, [
    { id: 'initial', name: '未命名方案', mix: emptyMix() },
  ])
  const [id, choose] = usePref(`plan:${snapshot.path}:${snapshot.work_mode}`, 'initial')
  const [field, focus] = useState<Slot>('positive_prompt')
  const [nai, setNai] = usePref('naiFormat', false)
  const [mode, setMode] = useState<Layout | 'dock' | 'closed'>('closed')
  const [surface, setSurface] = useState<ModalSurface | null>(null)
  const [pulse, tick] = useState(0)
  const [storageError, warn] = useState(false)
  useEffect(() => {
    function full() {
      warn(true)
      notify('本地存储不可用，当前草稿仅保留在本次会话中')
    }
    window.addEventListener('lumina:storage-error', full)
    return () => window.removeEventListener('lumina:storage-error', full)
  }, [])
  const plan = plans.find((p) => p.id === id) || plans[0]
  function setMix(mix: Mix) {
    savePlans((ps) => ps.map((p) => (p.id === plan.id ? { ...p, mix } : p)))
    tick((v) => v + 1)
  }
  function add(fields: Prompts, title?: string, message?: string) {
    setMix(collect(plan.mix, fields, title))
    notify(message ?? `已加入「${plan.name}」`)
  }
  function open(next: typeof mode) {
    setMode(next)
    if (next === 'quick' || next === 'full') savePrefs((old) => ({ ...old, last: next }))
  }
  function submit(fields = materialize(plan.mix, nai)) {
    if (!send(fields)) return
    surface?.close()
    if (mode !== 'dock') open('closed')
  }
  return {
    surface,
    setSurface,
    prefs,
    savePrefs,
    mode,
    open,
    plans,
    plan,
    savePlans,
    choose,
    field,
    focus,
    nai,
    setNai,
    mix: plan.mix,
    setMix,
    add,
    submit,
    pulse,
    storageError,
  }
}
const Assembly = createContext<ReturnType<typeof useWorkspace>>(null!)
export function AssemblyProvider({
  children,
  send,
}: {
  children: ReactNode
  send: (fields: Prompts) => boolean
}) {
  const state = useWorkspace(send)
  return <Assembly.Provider value={state}>{children}</Assembly.Provider>
}
export const useAssembly = () => useContext(Assembly)
export function Collect({
  fields,
  label = '',
  title = '加入组装器',
  selected,
}: {
  fields: Prompts
  label?: string
  title?: string
  selected?: Slot
}) {
  const { add, focus } = useAssembly()
  return (
    <button
      type="button"
      className={label ? 'subtle collect-prompt' : 'icon collect-prompt'}
      aria-label={title}
      title={title}
      disabled={!slots.some((k) => fields[k]?.trim())}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation()
        if (selected) focus(selected)
        const selection = window.getSelection()
        const part = selection?.toString().trim()
        const section = e.currentTarget.closest('section.prompt,.history-info>div')
        if (
          selected &&
          part &&
          section?.contains(selection?.anchorNode || null) &&
          fields[selected]?.includes(part)
        )
          add({ [selected]: part })
        else add(fields)
      }}
    >
      <Layers />
      {label}
    </button>
  )
}
