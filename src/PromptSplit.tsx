import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, ChevronLeft, ChevronRight, ScanText, Undo2 } from 'lucide-react'
import { api, Close, Modal, type Fields } from './core'
import './prompt-split.css'

export type Preview = { fields: Partial<Fields>; history?: Partial<Fields> | null }
export type Pair = Pick<Fields, 'style_prompt' | 'positive_prompt' | 'style_id' | 'style_name'>
const reasons = {
  known: '匹配已有画风',
  tagged: '识别到画风标签',
  labeled: '识别到分栏标记',
  structure: '按画风与主体结构分割',
  similar: '识别到相似画风',
  batch: '本批图片有共同画风片段',
  history: '已还原生图历史',
  manual: '已手动分割',
}
type Analysis = {
  offsets: number[]
  reason?: keyof typeof reasons
  at?: number
  reverse?: boolean
  auto?: boolean
  style_id?: string
  style_name?: string
}
export type Split = Analysis & { raw: string; original?: Pair; unavailable?: boolean; current?: boolean }
export const pair = (f: Partial<Fields>): Pair => ({
  style_prompt: f.style_prompt || '',
  positive_prompt: f.positive_prompt || '',
  style_name: f.style_name || '',
  style_id: f.style_id || '',
})

export async function recognize(previews: Preview[]): Promise<Split[]> {
  const entries = previews.map(({ fields, history }) => ({
    positive_prompt: history
      ? [history.style_prompt, history.positive_prompt].filter(Boolean).join(', ')
      : fields.positive_prompt || '',
    negative_prompt: (history || fields).negative_prompt || '',
  }))
  // Keep valid metadata usable even if the optional analyser is unavailable.
  const eligible = (e: (typeof entries)[number]) =>
    !!e.positive_prompt && Array.from(e.positive_prompt).length <= 30000
  const candidates = entries.filter(eligible)
  const results = candidates.length
    ? await api<Analysis[]>('prompt-splits', { entries: candidates }).catch(() => [])
    : []
  let cursor = 0
  return entries.map(({ positive_prompt: raw }, i) => {
    const history = previews[i].history
    const result = eligible(entries[i]) ? results[cursor++] : undefined
    if (history) {
      const original = pair(history)
      const pivot = original.style_prompt
        ? original.positive_prompt
          ? original.style_prompt.length + 2
          : raw.length
        : 0
      const offsets = Array.from(new Set([0, ...(result?.offsets || []), pivot, raw.length])).sort(
        (a, b) => a - b
      )
      return { raw, offsets, at: offsets.indexOf(pivot), original, reason: 'history', auto: true }
    }
    return result ? { ...result, raw } : { raw, offsets: [0, raw.length], unavailable: !!raw }
  })
}

export function splitPair(data: Split, at = data.at || 0, reverse = !!data.reverse): Pair {
  const { offsets, raw } = data
  const suggested = at === data.at && reverse === !!data.reverse
  if (suggested && data.original) return { ...data.original }
  const pivot = offsets[at]
  const left =
    pivot === raw.length
      ? raw
      : raw
          .slice(0, pivot)
          .trimEnd()
          .replace(/[,，;；]$/, '')
          .trimEnd()
  const right = raw.slice(pivot)
  const style = reverse ? right : left
  const subject = reverse ? left : right
  const labeled = suggested && data.reason === 'labeled'
  return {
    style_prompt: labeled
      ? style.replace(/^(?:style(?: prompt)?|artists?|风格(?:提示词)?|画风)\s*[:：]\s*/i, '')
      : style,
    positive_prompt: labeled
      ? subject.replace(
          /^(?:positive(?: prompt)?|subject|主体(?:提示词)?|正[向面](?:提示词)?)\s*[:：]\s*/i,
          ''
        )
      : subject,
    style_name: (suggested && data.style_name) || '',
    style_id: (suggested && data.style_id) || '',
  }
}

export function SplitStatus({
  data,
  applied,
  adjusted,
  undo,
  open,
}: {
  data: Split
  applied: boolean
  adjusted?: boolean
  undo?: () => void
  open: () => void
}) {
  const message = adjusted
    ? '已手动编辑'
    : data.unavailable
      ? '分析不可用，已保留原文'
      : data.reason
        ? reasons[data.reason]
        : '未发现明确的画风边界'
  return (
    <div className="split-status">
      <span role="status">
        <ScanText />
        {!adjusted && !applied && data.reason ? '待确认 · ' : ''}
        {message}
      </span>
      <button type="button" className="link" onClick={open}>
        {adjusted ? '查看原文' : applied ? '调整分割' : data.reason ? '预览分割' : '手动分割'}
      </button>
      {undo && (
        <button type="button" className="link" onClick={undo}>
          <Undo2 />
          撤销分割
        </button>
      )}
    </div>
  )
}

export function SplitDialog({
  data,
  close,
  apply,
}: {
  data: Split
  close: () => void
  apply: (fields: Pair, at: number, reverse: boolean) => void
}) {
  const { raw, offsets } = data
  const last = offsets.length - 1
  const [at, move] = useState(data.at ?? 0)
  const [reverse, swap] = useState(!!data.reverse)
  const next = splitPair(data, at, reverse)
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    marker.current?.scrollIntoView({ block: 'nearest' })
  }, [at])
  const long = (text: string) => Array.from(text).length > 30000
  return (
    <Modal cls="split-dialog" label="调整提示词分割" close={close}>
      <div className="modal-top">
        <h2>调整提示词分割</h2>
        <Close close={close} />
      </div>
      <div className="split-body">
        <div className="split-legend">
          <span className="is-style">画风 · {Array.from(next.style_prompt).length} 字</span>
          <span className="is-subject">主体 · {Array.from(next.positive_prompt).length} 字</span>
          <button type="button" className="link" onClick={() => swap(!reverse)}>
            <ArrowLeftRight />
            交换前后
          </button>
        </div>
        {data.current ? (
          <p>原图没有生成提示词，以下是当前编辑框中的内容。</p>
        ) : (
          !data.reason && <p>暂未发现明确画风，分界线仅供手动调整。</p>
        )}
        <p>点击片段将分界线移到它前面，或用箭头微调。权重组保持完整，负面词不变。</p>
        <div className="split-source" aria-label="正向提示词原文">
          {offsets.map((start, i) => (
            <span key={i} className={i < at !== reverse ? 'is-style' : 'is-subject'}>
              {i === at && <span className="split-marker" ref={marker} />}
              {i < last && (
                <span className="split-block" onClick={() => move(i)}>
                  {raw.slice(start, offsets[i + 1])}
                </span>
              )}
            </span>
          ))}
        </div>
        <div className="split-range">
          <button
            type="button"
            className="icon"
            aria-label="分界线前移"
            disabled={!at}
            onClick={() => move(at - 1)}
          >
            <ChevronLeft />
          </button>
          <input
            type="range"
            aria-label="分割位置"
            min={0}
            max={last}
            value={at}
            onChange={(e) => move(+e.target.value)}
          />
          <button
            type="button"
            className="icon"
            aria-label="分界线后移"
            disabled={at === last}
            onClick={() => move(at + 1)}
          >
            <ChevronRight />
          </button>
          <span>
            {at} / {last}
          </span>
        </div>
        <p>
          确认后替换当前画风和正面词，保存作品前可撤销。
          {data.reason === 'labeled' && '按原标记分割时不保留栏名。'}
        </p>
      </div>
      <footer className="modal-foot">
        <button
          className="link"
          disabled={long(raw)}
          onClick={() => apply(pair({ positive_prompt: raw }), 0, false)}
        >
          恢复原文
        </button>
        <button className="subtle" onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={long(next.style_prompt) || long(next.positive_prompt)}
          onClick={() => apply(next, at, reverse)}
        >
          确认分割
        </button>
      </footer>
    </Modal>
  )
}
