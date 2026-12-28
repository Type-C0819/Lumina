import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleMinus, Copy, Layers, Palette, ScanFace } from 'lucide-react'
import { useAssembly, slots, titles, type Slot } from './assembly'
import { useGallery } from './core'
import './prompt-menu.css'

const icons = { style_prompt: Palette, positive_prompt: ScanFace, negative_prompt: CircleMinus }
type SelectionMenu = { text: string; slot: Slot; host: HTMLElement; x: number; y: number }

// Only opt-in prompt surfaces may replace the browser's context menu. Never read a
// different input's selection, or include labels/controls from an adjacent field.
function readPrompt(target: EventTarget | null) {
  if (!(target instanceof Element)) return
  const el = target.closest<HTMLElement>('[data-prompt-slot]')
  const slot = slots.find((k) => k === el?.dataset.promptSlot)
  if (!el || !slot) return
  let text: string
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    if (el !== document.activeElement || el.selectionStart == null || el.selectionEnd == null) return
    text = el.value.slice(el.selectionStart, el.selectionEnd)
  } else {
    const range = window.getSelection()
    if (!range || range.isCollapsed || !el.contains(range.anchorNode) || !el.contains(range.focusNode))
      return
    text = range.toString()
  }
  if (text.trim())
    return {
      slot,
      text: text.trim(),
      host: (el.closest('dialog[open]') as HTMLDialogElement) || document.body,
    }
}

export function PromptMenu() {
  const { add, focus } = useAssembly()
  const { notify } = useGallery()
  const [menu, setMenu] = useState<SelectionMenu | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [active, highlight] = useState(0)
  function insert(text: string, slot: Slot) {
    focus(slot)
    add({ [slot]: text }, undefined, `已追加到组装器 · ${titles[slot]}`)
    setMenu(null)
  }
  useEffect(() => {
    function context(e: MouseEvent) {
      const selection = readPrompt(e.target)
      if (!selection || e.defaultPrevented) return
      e.preventDefault()
      if (e.ctrlKey) return insert(selection.text, selection.slot)
      highlight(0)
      setMenu({ ...selection, x: e.clientX, y: e.clientY })
    }
    window.addEventListener('contextmenu', context)
    return () => window.removeEventListener('contextmenu', context)
  }, [add, focus])
  useLayoutEffect(() => {
    const node = ref.current
    if (!menu || !node) return
    node.style.left = Math.max(8, Math.min(menu.x, innerWidth - node.offsetWidth - 8)) + 'px'
    node.style.top = Math.max(8, Math.min(menu.y, innerHeight - node.offsetHeight - 8)) + 'px'
    const close = () => setMenu(null)
    const outside = (e: Event) => {
      if (!node.contains(e.target as Node)) close()
    }
    // Keep focus (and the selection) in the original textarea until the user acts.
    function key(e: KeyboardEvent) {
      if (e.key === 'Tab') return close()
      if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) return close()
      e.preventDefault()
      e.stopImmediatePropagation()
      const items = node!.querySelectorAll('button')
      if (e.key === 'Escape') close()
      else if (e.key === 'Enter') node!.querySelector<HTMLButtonElement>('[data-active="true"]')?.click()
      else highlight((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    menu.host.addEventListener('close', close)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      menu.host.removeEventListener('close', close)
    }
  }, [menu])
  if (!menu) return null
  async function copy(text: string) {
    setMenu(null)
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制选中文字')
    } catch {
      notify('无法访问剪贴板，请按 Ctrl + C 复制')
    }
  }
  const item = (i: number) => ({
    role: 'menuitem',
    'data-active': active === i,
    onMouseMove: () => highlight(i),
  })
  return createPortal(
    <div
      className="prompt-menu"
      role="menu"
      aria-label="选中提示词"
      ref={ref}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button {...item(0)} onClick={() => insert(menu.text, menu.slot)} title="Ctrl + 右键直接追加">
        <Layers />
        加入组装器 <small>{titles[menu.slot]}</small>
      </button>
      <hr />
      {slots.map((k, i) => {
        const Icon = icons[k]
        return (
          <button {...item(i + 1)} key={k} className={k} onClick={() => insert(menu.text, k)}>
            <Icon />
            加入{titles[k]}
          </button>
        )
      })}
      <hr />
      <button {...item(slots.length + 1)} onClick={() => void copy(menu.text)}>
        <Copy />
        复制选中文字
      </button>
    </div>,
    menu.host
  )
}
