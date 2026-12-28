import { Select } from './Select'
import {
  useLayoutEffect,
  useEffect,
  useState,
  useRef,
  type PointerEvent as Pointer,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import {
  AlignLeft,
  ArrowRight,
  BookOpen,
  BookmarkPlus,
  Check,
  ChevronDown,
  CircleCheck,
  CircleMinus,
  CircleDot,
  Ellipsis,
  Expand,
  GripVertical,
  Layers,
  Minus,
  Palette,
  PanelRight,
  PanelRightClose,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  ScanFace,
  Tags,
  Trash2,
  WandSparkles,
  X,
} from 'lucide-react'
import { Close, CopyButton, Modal, useGallery } from './core'
import { Lexicon } from './Lexicon'
import {
  useAssembly,
  slots,
  emptyMix,
  renderSlot,
  titles,
  output,
  rawPiece,
  tokenize,
  type Slot,
  type Piece,
} from './assembly'
import './floating.css'

const icons = { style_prompt: Palette, positive_prompt: ScanFace, negative_prompt: CircleMinus }
const short = { style_prompt: '风格', positive_prompt: '主体', negative_prompt: '反向' }
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))
type PlanAction = 'create' | 'copy' | 'rename' | 'switch'
type TagRef = { slot: Slot; index: number }
const count = (n: number) => (n > 99 ? '99+' : n)

function PlanDialog({ action, close }: { action: PlanAction; close: () => void }) {
  const { plan, plans, savePlans, choose } = useAssembly()
  const [current, change] = useState(action),
    [name, type] = useState(
      action === 'create' ? '' : action === 'copy' ? plan.name + ' 副本' : plan.name
    )
  const label = { create: '新建方案', copy: '另存为方案', rename: '重命名方案', switch: '切换组装方案' }[
    current
  ]
  function save() {
    if (!name.trim()) return
    if (current === 'rename')
      savePlans(plans.map((p) => (p.id === plan.id ? { ...p, name: name.trim() } : p)))
    else {
      const id = crypto.randomUUID()
      savePlans([...plans, { id, name: name.trim(), mix: current === 'copy' ? plan.mix : emptyMix() }])
      choose(id)
    }
    close()
  }
  function remove() {
    if (!confirm(`删除「${plan.name}」及其中的提示词？`)) return
    const remaining = plans.filter((p) => p.id !== plan.id)
    if (!remaining.length)
      remaining.push({ id: crypto.randomUUID(), name: '未命名方案', mix: emptyMix() })
    savePlans(remaining)
    choose(remaining[0].id)
    close()
  }
  return (
    <Modal cls="mix-dialog" close={close} label={label}>
      <div className="modal-top">
        <h2>{label}</h2>
        <Close close={close} />
      </div>
      {current === 'switch' ? (
        <>
          <div className="plan-list">
            {plans.map((p) => (
              <button
                key={p.id}
                aria-pressed={p.id === plan.id}
                onClick={() => {
                  choose(p.id)
                  close()
                }}
              >
                <Layers />
                {p.name}
                {p.id === plan.id && <Check />}
              </button>
            ))}
          </div>
          <div className="modal-foot">
            <button className="red" onClick={remove}>
              <Trash2 />
              删除当前
            </button>
            <button className="soft" onClick={() => change('rename')}>
              重命名
            </button>
            <button
              className="primary"
              onClick={() => {
                type('')
                change('create')
              }}
            >
              <Plus />
              新建方案
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <label>
            方案名称
            <input autoFocus value={name} onChange={(e) => type(e.target.value)} maxLength={60} />
          </label>
          <button
            className="primary"
            disabled={
              !name.trim() ||
              plans.some((p) => p.name === name.trim() && (current !== 'rename' || p.id !== plan.id))
            }
          >
            保存方案
          </button>
        </form>
      )}
    </Modal>
  )
}
function PieceDialog({
  item,
  close,
  save,
}: {
  item: TagRef
  close: () => void
  save: (slot: Slot, pieces: Piece[]) => void
}) {
  const { mix, nai } = useAssembly()
  const source = mix[item.slot][item.index]
  const [slot, move] = useState(item.slot),
    [text, edit] = useState(source ? output(source, nai) : '')
  const label = source ? '编辑标签' : '添加提示词'
  function weight(d: number) {
    const m = text.match(/^\(([\s\S]+):([0-9.]+)\)$/)
    const novel = text.match(/^(-?\d+(?:\.\d+)?)::([\s\S]+)::$/)
    const val = Number(novel?.[1] ?? m?.[2] ?? 1)
    if (!Number.isFinite(val)) return
    const v = (val + d).toFixed(1)
    edit(novel || (!m && nai) ? `${v}::${novel?.[2] ?? text}::` : `(${m?.[1] ?? text}:${v})`)
  }
  return (
    <Modal cls="mix-dialog" label={label} close={close}>
      <div className="modal-top">
        <h2>{label}</h2>
        <Close close={close} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save(
            slot,
            source && text === output(source, nai)
              ? [source]
              : source
                ? [{ ...rawPiece(text), styleId: source.styleId }]
                : tokenize(text)
          )
          close()
        }}
      >
        <Select
          label="移至槽位"
          value={slot}
          options={slots.map((value) => ({ value, label: titles[value] }))}
          onChange={move}
        />
        <textarea
          data-prompt-slot={slot}
          aria-label="标签内容"
          rows={5}
          maxLength={30000}
          value={text}
          onChange={(e) => edit(e.target.value)}
          autoFocus
        />
        <div className="spread">
          <button type="button" className="soft" disabled={!text.trim()} onClick={() => weight(-0.1)}>
            权重 −0.1
          </button>
          <button type="button" className="soft" disabled={!text.trim()} onClick={() => weight(0.1)}>
            权重 +0.1
          </button>
          <button disabled={!text.trim()} className="primary">
            确认
          </button>
        </div>
      </form>
    </Modal>
  )
}

function useViewport() {
  const [screen, set] = useState({ w: innerWidth, h: innerHeight })
  useEffect(() => {
    const resize = () => set({ w: innerWidth, h: innerHeight })
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  return screen
}
function arc(deg: number) {
  const pt = (r: number, ag: number) =>
    [220 + r * Math.cos((ag * Math.PI) / 180), 220 + r * Math.sin((ag * Math.PI) / 180)].join(' ')
  const start = deg - 23,
    end = deg + 23
  return `M ${pt(196, start)} Q ${pt(211, start)} ${pt(211, start + 4.5)} A 211 211 0 0 1 ${pt(211, end - 4.5)} Q ${pt(211, end)} ${pt(196, end)} L ${pt(158, end)} Q ${pt(144, end)} ${pt(144, end - 5.6)} A 144 144 0 0 0 ${pt(144, start + 5.6)} Q ${pt(144, start)} ${pt(158, start)} Z`
}
const curves = [-138, -90, -42].map(arc)
export function FloatingComposer({ dictionary }: { dictionary: boolean }) {
  const {
    surface,
    prefs: saved,
    savePrefs,
    mode,
    open,
    plan,
    field,
    focus,
    nai,
    setNai,
    mix,
    setMix,
    submit,
    pulse,
    storageError,
  } = useAssembly()
  const { notify } = useGallery()
  const { w, h } = useViewport()
  const [text, setTextMode] = useState(false),
    [picker, lookup] = useState<Slot | null>(null),
    [edit, editTag] = useState<TagRef | null>(null),
    [plans, manage] = useState<PlanAction | null>(null)
  const [more, menu] = useState(false),
    [pending, drag] = useState<typeof saved | null>(null)
  const prefs = pending ?? saved,
    dragging = !!pending
  const grabbed = useRef<TagRef | null>(null),
    moved = useRef(false)
  const total = slots.reduce((n, k) => n + mix[k].length, 0)
  const dock = mode === 'dock' && w >= 1150,
    wide = mode === 'full' || mode === 'dock',
    quick = mode === 'quick',
    closed = mode === 'closed'
  const first = prefs.mode === 'last' ? prefs.last : prefs.mode
  // Keep the launcher's default position clear of the mobile result list and
  // its bottom sheet. A manually dragged position always wins.
  const byTabs = !surface && dictionary && w <= 805 && !prefs.placed
  // Anchor to the image edge so both layouts leave the prompt column usable.
  const [inset, setInset] = useState(0)
  useLayoutEffect(() => {
    const stage = surface?.dialog.querySelector<HTMLElement>('.stage')
    if (!stage || prefs.placed || dock) {
      setInset(0)
      return
    }
    const measure = () => setInset(Math.max(0, w - stage.offsetWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [surface, w, prefs.placed, dock])
  const [tabY, setTabY] = useState(0)
  useLayoutEffect(() => {
    if (!byTabs) return
    const tabs = document.querySelector('.lex-page .dict-library-tabs')
    if (!tabs) return
    const bounds = tabs.getBoundingClientRect()
    setTabY(bounds.top + bounds.height / 2)
  }, [byTabs, w, h])
  const size = byTabs ? Math.min(prefs.size, 36) : prefs.size,
    left = prefs.side === 'left'
  const ballX = left ? prefs.x + 10 : w - inset - prefs.x - size - 10,
    ballY = (byTabs ? tabY : surface && w <= 700 && !prefs.placed ? h * 0.34 : prefs.y * h) - size / 2
  const x = clamp(ballX, 6, w - size - 6),
    y = clamp(ballY, 8, h - size - 8)
  const scale = Math.min(1, (w - 16) / 440, (h - 16) / 440),
    diam = 440 * scale
  const top = h >= 640 && w >= 830 ? 86 : 12
  const fw = Math.min(prefs.w, w - 18),
    fh = Math.min(prefs.h, h - top - 12)
  const px = clamp((left ? x + size - 10 : x - fw + 10) + prefs.dx, 9, w - fw - 9),
    py = clamp(y + size / 2 - fh / 2 + prefs.dy, top, h - fh - 12)
  const ballStyle = {
    left: x,
    top: y,
    width: size,
    height: size,
    '--idle': prefs.fade ? prefs.opacity / 100 : 1,
  } as CSSProperties
  const dialX = clamp(left ? x + size - 10 : x - diam + 10, 8, w - diam - 8),
    dialY = clamp(y + size / 2 - diam / 2, Math.min(top, h - diam - 8), h - diam - 8)
  const dockW = clamp(fw, 335, Math.min(500, w - 800))
  useEffect(() => {
    if (!dock) return
    document.body.classList.add('mix-docked')
    document.body.style.setProperty('--dock', dockW + 'px')
    return () => {
      document.body.classList.remove('mix-docked')
      document.body.style.removeProperty('--dock')
    }
  }, [dock, dockW])
  useEffect(() => {
    menu(false)
  }, [mode, plan.id])
  function pointer(e: Pointer, kind: 'orb' | 'window' | 'resize') {
    if (e.button !== 0 || (kind !== 'orb' && prefs.locked)) return
    const el = e.currentTarget as HTMLElement,
      sx = e.clientX,
      sy = e.clientY
    moved.current = false
    el.setPointerCapture(e.pointerId)
    function update(ev: PointerEvent, stop = false) {
      const dx = ev.clientX - sx,
        dy = ev.clientY - sy
      if (!moved.current && Math.hypot(dx, dy) < 5) return
      moved.current = true
      const move = stop ? savePrefs : drag
      if (kind === 'orb') {
        const fromLeft = x + dx + size / 2 < w / 2
        move({
          ...prefs,
          placed: true,
          side: fromLeft ? 'left' : 'right',
          x: stop && prefs.snap ? 0 : Math.max(0, fromLeft ? x + dx - 10 : w - x - size - dx - 10),
          y: clamp((y + dy + size / 2) / h, 0, 1),
          dx: 0,
          dy: 0,
        })
      } else if (kind === 'resize')
        move({
          ...prefs,
          w: clamp(fw + (left ? dx : -dx), 340, w - 18),
          h: clamp(fh + dy, 410, h - top - 12),
          dy: py - y - size / 2 + clamp(fh + dy, 410, h - top - 12) / 2,
        })
      else
        move({
          ...prefs,
          dx: clamp(px + dx, 9, w - fw - 9) - (left ? x + size - 10 : x - fw + 10),
          dy: clamp(py + dy, top, h - fh - 12) - (y + size / 2 - fh / 2),
        })
    }
    el.onpointermove = (ev) => update(ev)
    el.onpointerup = (ev) => {
      update(ev, true)
      drag(null)
      el.onpointermove = null
      el.onpointerup = null
    }
    el.onpointercancel = () => {
      el.onpointermove = null
      el.onpointerup = null
      drag(null)
    }
  }
  function clear(k?: Slot) {
    const previous = mix
    setMix(k ? { ...mix, [k]: [] } : emptyMix())
    notify('已清空' + (k ? titles[k] : '当前方案'), () => setMix(previous))
  }
  function change(item: TagRef, dest: Slot, pieces: Piece[], index?: number) {
    const next = { ...mix, [item.slot]: mix[item.slot].slice() }
    next[item.slot].splice(item.index, 1)
    if (dest !== item.slot) next[dest] = next[dest].slice()
    const at = index ?? (item.slot === dest ? item.index : next[dest].length)
    const insert = pieces.map((p) =>
      next[dest].some((x) => x.uid === p.uid) ? { ...p, uid: crypto.randomUUID() } : p
    )
    next[dest].splice(at, 0, ...insert)
    setMix(next)
    focus(dest)
  }
  function drop(dest: Slot, index?: number) {
    const item = grabbed.current
    if (item) {
      change(item, dest, [mix[item.slot][item.index]], index)
      grabbed.current = null
    }
  }
  function library(k: Slot) {
    focus(k)
    lookup(k)
  }
  function tags(k: Slot) {
    const seen = new Set<string>()
    return (
      <div
        key={plan.id + k}
        className="mix-chips"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          drop(k)
        }}
      >
        {mix[k].map((p, index) => {
          const content = output(p, nai),
            ref = { slot: k, index },
            duplicate = seen.has(content.trim())
          seen.add(content.trim())
          return (
            <span
              className="mix-tag"
              key={p.uid}
              data-duplicate={duplicate}
              draggable
              onDragStart={(e) => {
                grabbed.current = ref
                e.dataTransfer.setData('text/plain', content)
              }}
              onDragEnd={() => {
                grabbed.current = null
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.stopPropagation()
                e.preventDefault()
                drop(k, index)
              }}
            >
              <button
                title={(duplicate ? '重复词 · ' : '') + content + ' · 编辑或调整权重'}
                onClick={() => editTag(ref)}
              >
                {duplicate ? '≡ ' : ''}
                {content}
              </button>
              <button aria-label={`移除 ${p.title}`} onClick={() => change(ref, k, [])}>
                <X />
              </button>
            </span>
          )
        })}
        <button
          className="mix-add"
          title={`添加${titles[k]}`}
          onClick={() => editTag({ slot: k, index: mix[k].length })}
        >
          <Plus />
        </button>
      </div>
    )
  }
  const go = (
    <button className="mix-go" disabled={!total} onClick={() => submit()}>
      <WandSparkles />
      前往生图工坊
      <ArrowRight />
    </button>
  )
  const ctl = (k: Slot) => (
    <div className="mix-tools">
      <button onClick={() => library(k)}>
        <BookOpen />
        词库
      </button>
      <CopyButton
        cls="mix-copy"
        label={quick ? '复制' : ''}
        title={`复制${short[k]}组合`}
        text={renderSlot(mix[k], nai)}
      />
      <button disabled={!mix[k].length} title={`清空${short[k]}组合`} onClick={() => clear(k)}>
        <Trash2 />
        {quick ? '清空' : ''}
      </button>
    </div>
  )
  useEffect(() => {
    if (closed || dock) return
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.prompt-menu')) return
      if (e.target instanceof Element && e.target.matches('[role="combobox"][aria-expanded="true"]'))
        return
      if (document.querySelector('dialog[open]:last-of-type') !== (surface?.dialog ?? null)) return
      e.preventDefault()
      e.stopPropagation()
      if (more) menu(false)
      else open('closed')
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [closed, dock, more, open, surface])
  if (!prefs.enabled && closed) return null
  return createPortal(
    <>
      {prefs.enabled && !dock && !(wide && w < fw + size + 28) && !(quick && w < diam + size + 28) && (
        <div
          className={`mix-anchor ${left ? 'left' : ''} ${closed ? 'rest' : ''} ${dragging ? 'moving' : ''}`}
          style={ballStyle}
        >
          <button
            className="mix-orb"
            title="提示词组装器 · 拖动移位，右键打开另一模式"
            aria-label="提示词组装器"
            aria-expanded={!closed}
            onPointerDown={(e) => pointer(e, 'orb')}
            onClick={(e) => {
              if (e.detail && moved.current) {
                moved.current = false
                return
              }
              open(closed ? first : 'closed')
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              open((closed ? first === 'full' : wide) ? 'quick' : 'full')
            }}
          >
            <Layers />
            {!!total && <b key={pulse}>{count(total)}</b>}
          </button>
          {closed && prefs.hover && (
            <div className="mix-choices" style={{ top: clamp(y + size / 2 - 51, 4, h - 106) - y }}>
              <button onClick={() => open('full')}>
                <Expand />
                完整展开
              </button>
              <button onClick={() => open('quick')}>
                <CircleDot />
                快速展开
              </button>
            </div>
          )}
        </div>
      )}
      {quick && (
        <aside
          className="mix-dial"
          aria-label="快速组装器"
          style={{ left: dialX, top: dialY, transform: `scale(${scale})` }}
        >
          <svg className="mix-arcs" viewBox="0 0 440 440">
            {slots.map((k, j) => (
              <path
                key={k}
                className={k}
                d={curves[j]}
                data-active={field === k}
                onClick={() => focus(k)}
              />
            ))}
          </svg>
          {slots.map((k, j) => {
            const Icon = icons[k]
            return (
              <button
                className={`mix-arc ${k} segment${j}`}
                key={k}
                aria-pressed={field === k}
                onClick={() => focus(k)}
              >
                <Icon />
                <span>
                  {short[k]} <b>{count(mix[k].length)}</b>
                </span>
              </button>
            )
          })}
          <div className="dial-name">
            <small>提示词组装器</small>
            <button onClick={() => manage('switch')}>
              <strong>{plan.name}</strong>
              <ChevronDown />
            </button>
          </div>
          <button title="完整展开" className="dial-grow" onClick={() => open('full')}>
            <Expand />
          </button>
          <div className={`dial-body ${field}`}>{tags(field)}</div>
          <div className="dial-ops">
            {ctl(field)}
            <button title="更多操作" onClick={() => menu(!more)}>
              <Ellipsis />
            </button>
          </div>
          {more && (
            <div className="mix-more">
              <button onClick={() => manage('create')}>新建方案</button>
              <button onClick={() => manage('copy')}>另存为方案</button>
              <button
                onClick={() => {
                  clear()
                  menu(false)
                }}
              >
                全部清空
              </button>
            </div>
          )}
          {go}
          <button title="收起组装器" className="dial-collapse" onClick={() => open('closed')}>
            <Minus />
          </button>
        </aside>
      )}
      {wide && (
        <aside
          aria-label="完整组装器"
          className={`mix-editor ${dock ? 'docked' : ''} ${left ? 'left' : ''}`}
          style={dock ? undefined : { left: px, top: py, width: fw, height: fh }}
        >
          <div className="mix-title">
            <b onPointerDown={(e) => !dock && pointer(e, 'window')}>
              <GripVertical />
              提示词组装器
            </b>
            <button title="快速展开" onClick={() => open('quick')}>
              <CircleDot />
            </button>
            {!dock && (
              <button
                title={prefs.locked ? '解除锁定' : '锁定窗口'}
                onClick={() => savePrefs({ ...prefs, locked: !prefs.locked })}
              >
                {prefs.locked ? <PinOff /> : <Pin />}
              </button>
            )}
            {w >= 1150 && (
              <button
                title={dock ? '解除侧栏' : '固定侧栏'}
                onClick={() => open(dock ? 'closed' : 'dock')}
              >
                {dock ? <PanelRightClose /> : <PanelRight />}
              </button>
            )}
            <button title="收起组装器" onClick={() => open('closed')}>
              <Minus />
            </button>
          </div>
          <div className="mix-scroll">
            <div className="mix-plan">
              <button onClick={() => manage('switch')}>
                <img src="/lumina.svg" alt="" />
                <span>
                  <small>当前方案</small>
                  {plan.name}
                </span>
                <ChevronDown />
              </button>
              <button title="新建方案" onClick={() => manage('create')}>
                <Plus />
              </button>
            </div>
            <div className="mix-format">
              <div>
                <button aria-pressed={!text} onClick={() => setTextMode(false)}>
                  <Tags />
                  标签模式
                </button>
                <button aria-pressed={text} onClick={() => setTextMode(true)}>
                  <AlignLeft />
                  文本模式
                </button>
              </div>
              <button
                className="mix-output"
                title="切换画师和标签格式"
                aria-pressed={nai}
                onClick={() => setNai(!nai)}
              >
                {nai ? 'NAI' : '原文'}
              </button>
              <small>
                <CircleCheck />
                {storageError ? '仅本次会话' : '草稿已保存'}
              </small>
            </div>
            {slots.map((k) => {
              const Icon = icons[k]
              return (
                <section className={k} key={k}>
                  <div className="mix-section">
                    <button title="设为词典选词目标" aria-pressed={field === k} onClick={() => focus(k)}>
                      <Icon />
                      {titles[k]} <small>{mix[k].length}</small>
                    </button>
                    {ctl(k)}
                  </div>
                  {text ? (
                    <textarea
                      data-prompt-slot={k}
                      aria-label={`组装${titles[k]}`}
                      value={renderSlot(mix[k], nai)}
                      rows={k === 'positive_prompt' ? 5 : 3}
                      placeholder="在这里编辑整段提示词…"
                      onFocus={() => focus(k)}
                      onChange={(e) => setMix({ ...mix, [k]: tokenize(e.target.value) })}
                    />
                  ) : (
                    tags(k)
                  )}
                </section>
              )
            })}
          </div>
          <footer>
            <div>
              <button onClick={() => clear()} disabled={!total}>
                <RotateCcw />
                全部清空
              </button>
              <button onClick={() => manage('copy')}>
                <BookmarkPlus />
                另存为方案
              </button>
            </div>
            {go}
          </footer>
          {!dock && !prefs.locked && (
            <div
              className="mix-resize"
              title="拖动调整大小"
              onPointerDown={(e) => pointer(e, 'resize')}
            />
          )}
        </aside>
      )}
      {picker && (
        <Modal label="提示词典" cls="dict-picker" close={() => lookup(null)}>
          <Lexicon target={picker} shared apply={() => lookup(null)} close={() => lookup(null)} />
        </Modal>
      )}
      {plans && <PlanDialog action={plans} close={() => manage(null)} />}
      {edit && (
        <PieceDialog
          item={edit}
          close={() => editTag(null)}
          save={(dest, pieces) => change(edit, dest, pieces)}
        />
      )}
    </>,
    surface?.dialog ?? document.body
  )
}
