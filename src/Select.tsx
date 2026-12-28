import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import './select.css'

type Choice<T> = { value: T; label: string; disabled?: boolean }

// Keep focus on the trigger, even in a form inside a native modal dialog.
export function Select<T extends string>({
  label,
  value,
  placeholder,
  options,
  disabled,
  onChange,
}: {
  label: string
  value?: T
  placeholder?: string
  options: Choice<T>[]
  disabled?: boolean
  onChange: (value: T) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [cursor, point] = useState<number | null>(null)
  const selected = options.findIndex((o) => o.value === value)
  const first = options.findIndex((o) => !o.disabled)
  const initial = selected >= 0 && !options[selected].disabled ? selected : first
  const open = cursor !== null && !disabled && first >= 0
  const active = cursor !== null && options[cursor] && !options[cursor].disabled ? cursor : initial
  const caption = options[selected]?.label ?? placeholder

  useLayoutEffect(() => {
    if (!open) return
    const button = trigger.current!
    const menu = list.current!
    const close = () => point(null)
    function place() {
      const rect = button.getBoundingClientRect()
      const edge = 10,
        gap = 6
      const viewport = document.documentElement.clientWidth
      const width = Math.min(Math.max(144, rect.width), viewport - 2 * edge)
      const below = innerHeight - rect.bottom - gap - edge
      const above = rect.top - gap - edge
      menu.style.width = `${width}px`
      const up = below < Math.min(menu.scrollHeight + 2, 304) && above > below
      menu.dataset.side = up ? 'top' : 'bottom'
      menu.style.maxHeight = `${Math.min(up ? above : below, 304)}px`
      menu.style.left = `${Math.max(edge, Math.min(rect.left, viewport - edge - width))}px`
      menu.style.top = `${up ? rect.top - gap - menu.offsetHeight : rect.bottom + gap}px`
    }
    function outside(e: PointerEvent) {
      const node = e.target as Node
      if (!button.contains(node) && !menu.contains(node)) close()
    }
    place()
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) close()
    })
    observer.observe(button)
    const resize = new ResizeObserver(place)
    resize.observe(button)
    // The history drawer can still be sliding when its filter is opened.
    const drawer = button.closest('.reel')
    if (drawer) resize.observe(drawer)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      observer.disconnect()
      resize.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [open, options.length])

  useLayoutEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
    else if (cursor !== null) point(null)
  }, [open, cursor, active])

  function choose(index: number) {
    const option = options[index]
    if (!option || option.disabled) return
    point(null)
    trigger.current?.focus({ preventScroll: true })
    if (option.value !== value) onChange(option.value)
  }
  function keyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Tab') {
      point(null)
      return
    }
    if (e.key === 'Escape' && !open) return
    e.stopPropagation()
    switch (e.key) {
      case 'ArrowUp':
      case 'ArrowDown': {
        const step = e.key === 'ArrowDown' ? 1 : -1
        let next = open ? active + step : initial
        while (options[next]?.disabled) next += step
        if (options[next]) point(next)
        break
      }
      case 'Home':
        point(first)
        break
      case 'End':
        point(options.findLastIndex((o) => !o.disabled))
        break
      case 'Enter':
      case ' ':
        if (open) choose(active)
        else point(initial)
        break
      case 'Escape':
        point(null)
        break
      default:
        return
    }
    e.preventDefault()
  }
  return (
    <>
      <button
        type="button"
        className="choice-trigger"
        role="combobox"
        aria-label={label}
        title={caption}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        ref={trigger}
        disabled={disabled || first < 0}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          point(open ? null : initial)
        }}
        onBlur={() => point(null)}
        onKeyDown={keyDown}
      >
        <span>{caption}</span>
        <ChevronDown />
      </button>
      {open &&
        createPortal(
          <div
            className="choice-list"
            ref={list}
            role="listbox"
            aria-label={label}
            id={id}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              // The React parent can be a label. Don't activate its button again.
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            {options.map((option, i) => (
              <div
                key={option.value}
                role="option"
                id={`${id}-${i}`}
                aria-selected={selected === i}
                aria-disabled={option.disabled}
                data-active={active === i}
                onPointerMove={(e) => {
                  if (!option.disabled && e.pointerType === 'mouse') point(i)
                }}
                onClick={() => choose(i)}
              >
                {option.label}
                {selected === i && <Check />}
              </div>
            ))}
          </div>,
          trigger.current?.closest('dialog[open]') ?? document.body
        )}
    </>
  )
}
