import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  GitFork,
  Layers,
  Link2,
  Sparkles,
  WandSparkles,
} from 'lucide-react'
import {
  api,
  Close,
  errorText,
  image,
  Modal,
  recipeKey,
  recipes,
  useGallery,
  type Fields,
  type Style,
  type Work,
} from './core'
import { Select } from './Select'

type Delta = { added: string[]; removed: string[]; changed: string[] }
type Match = {
  id: string
  name: string
  auto: boolean
  exact: boolean
  variant: boolean
  score: number
  positive: Delta
  negative: Delta
}
type Recipe = Pick<Style, 'prompt' | 'negative_prompt'>

// A delayed response must not bind yesterday's text, even when switching batch entries.
function useMatch(recipe?: Recipe, compare = '', exclude = '') {
  const { snapshot } = useGallery()
  const query = recipe
    ? JSON.stringify([snapshot.revision, recipe.prompt, recipe.negative_prompt, compare, exclude])
    : ''
  const [result, set] = useState<{ query: string; match: Match | null }>()
  useEffect(() => {
    if (!query) return
    let active = true
    const timer = setTimeout(
      async () => {
        const [, prompt, negative_prompt, compare_id, exclude_id] = JSON.parse(query)
        try {
          const match = await api<Match | null>('styles/match', {
            prompt,
            negative_prompt,
            compare_id,
            exclude_id,
          })
          if (active) set({ query, match })
        } catch {
          if (active) set({ query, match: null })
        }
      },
      compare ? 100 : 300
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query])
  return result?.query === query ? result.match : undefined
}

// The name field and the binding banner must always use the same live recipe.
export function useStyleSuggestion(fields: Partial<Fields>, style?: Style) {
  const prompt = fields.style_prompt || ''
  return useMatch(
    !style && !fields.style_independent && prompt.trim()
      ? { prompt, negative_prompt: fields.negative_prompt || '' }
      : undefined
  )
}

function Differences({ match }: { match?: Match | null }) {
  if (!match)
    return <div className="delta-note">{match === null ? '暂时无法比较配方' : '正在比较…'}</div>
  const changes = (['positive', 'negative'] as const).flatMap((slot) => {
    const delta = match[slot]
    return (['changed', 'added', 'removed'] as const).flatMap((kind) =>
      !delta[kind].length
        ? []
        : [
            <div className={`delta ${kind}`} key={slot + kind}>
              <span>
                {slot === 'positive' ? '风格' : '反向'} ·{' '}
                {{ added: '新增', removed: '移除', changed: '权重' }[kind]}
              </span>
              <div>
                {delta[kind].map((text, i) => (
                  <em key={i}>{text}</em>
                ))}
              </div>
            </div>,
          ]
    )
  })
  return (
    <div className="delta-list">
      {changes.length ? changes : <div className="delta-note">词项一致，仅顺序或格式可能不同</div>}
    </div>
  )
}

export function StyleBinding({
  style,
  suggestion,
  fields,
  patch,
  saveAs,
}: {
  style?: Style
  suggestion: Match | null | undefined
  fields: Partial<Fields>
  patch: (patch: Partial<Fields>) => void
  saveAs?: () => void
}) {
  const [expanded, expand] = useState(false)
  const recipe = { prompt: fields.style_prompt || '', negative_prompt: fields.negative_prompt || '' }
  const modified = style && recipeKey(recipe) !== recipeKey(style)
  const independent = fields.style_independent
  const comparison = useMatch(expanded && modified ? recipe : undefined, style?.id)
  const match = style ? comparison : suggestion
  const unlink = () => {
    patch({ style_id: '', style_independent: true })
    expand(false)
  }
  if (!style && independent)
    return (
      <div className="binding solo">
        独立保存 · 不自动归组
        <button type="button" onClick={() => patch({ style_independent: false })}>
          恢复匹配
        </button>
      </div>
    )
  if (!style && !match) return null
  return (
    <div className={'binding' + (modified ? ' modified' : '')}>
      <button
        type="button"
        className="binding-line"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        {style ? <Link2 /> : <Sparkles />}
        <span>
          {style
            ? `已关联 · ${style.name}`
            : `${match!.auto ? '入库时关联' : match!.score >= 80 ? '推荐画风' : '相似画风'} · ${match!.name}`}
        </span>
        {modified ? (
          <b>已微调</b>
        ) : (
          !style && (
            <b>{match!.variant ? '历史变体一致' : match!.exact ? '风格词一致' : `${match!.score}%`}</b>
          )
        )}
        <ChevronDown />
      </button>
      {expanded && (
        <div className="binding-content">
          {(!style || modified) && <Differences match={match} />}
          <div className="recipe-actions">
            {style ? (
              <>
                {modified && (
                  <button
                    type="button"
                    onClick={() =>
                      patch({ style_prompt: style.prompt, negative_prompt: style.negative_prompt || '' })
                    }
                  >
                    恢复原配方
                  </button>
                )}
                {saveAs && recipe.prompt.trim() && (
                  <button type="button" onClick={saveAs}>
                    另存为新画风
                  </button>
                )}
                <button type="button" onClick={unlink}>
                  解除关联
                </button>
              </>
            ) : (
              match && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      patch({ style_id: match.id, style_name: match.name, style_independent: false })
                      expand(false)
                    }}
                  >
                    关联此画风
                  </button>
                  <button type="button" onClick={unlink}>
                    保持独立
                  </button>
                </>
              )
            )}
          </div>
        </div>
      )}
    </div>
  )
}

type Group = Recipe & { works: Work[] }
function VariantRow({
  style,
  group,
  index,
  reuse,
  split,
}: {
  style: Style
  group: Group
  index: number
  reuse: (patch: Partial<Fields>) => void
  split: () => void
}) {
  const { refresh, notify, snapshot, open } = useGallery()
  const [expanded, expand] = useState(false)
  const base = recipeKey(style) === recipeKey(group)
  const match = useMatch(expanded && !base ? group : undefined, style.id)
  async function promote() {
    if (!confirm('将这份配方设为基础？只影响以后使用此画风，已有作品的提示词保持不变。')) return
    try {
      await api(
        `styles/${style.id}`,
        { name: style.name, prompt: group.prompt, negative_prompt: group.negative_prompt },
        'PUT'
      )
      await refresh()
      notify('已更新基础配方，历史作品保持不变')
    } catch (e) {
      notify(errorText(e))
    }
  }
  return (
    <div className="variant-row">
      <button className="variant-summary" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <img src={image(group.works[0])} alt="" />
        <strong className={base ? 'base' : ''}>
          {base ? '基础配方' : `变体 ${String(index).padStart(2, '0')}`}
        </strong>
        <span>
          {group.prompt === style.prompt && !base
            ? `反向：${group.negative_prompt || '无'}`
            : group.prompt || '未填写风格正向词'}
        </span>
        <small>{group.works.length} 幅</small>
        <ChevronDown />
      </button>
      {expanded && (
        <div className="variant-body">
          {!base && <Differences match={match} />}
          <div className="variant-bottom">
            <div className="variant-works">
              {group.works.map((w) => (
                <button key={w.id} title={w.title} onClick={() => open(w, group.works)}>
                  <img alt={w.title} src={image(w)} />
                </button>
              ))}
            </div>
            <div className="recipe-actions">
              {!snapshot.work_mode && group.works.length < style.works.length && (
                <button onClick={split}>
                  <GitFork />
                  拆分
                </button>
              )}
              {!base && group.prompt && <button onClick={promote}>设为基础</button>}
              <button
                onClick={() =>
                  reuse({
                    style_id: style.id,
                    style_name: style.name,
                    style_prompt: group.prompt,
                    negative_prompt: group.negative_prompt,
                  })
                }
              >
                <WandSparkles />
                复用配方
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function Variants({ style, reuse }: { style: Style; reuse: (patch: Partial<Fields>) => void }) {
  const [split, select] = useState<Work[] | null>(null)
  const { snapshot } = useGallery()
  const items = recipes(style)
  const base = recipeKey(style)
  if (!items.size || !style.id) return null
  const sorted = [...items.entries()].sort(
    ([a, x], [b, y]) => Number(b === base) - Number(a === base) || y.works.length - x.works.length
  )
  return (
    <section className="variant-list">
      <div className="spread">
        <h3>
          <Layers />
          作品配方 <span>{items.size}</span>
        </h3>
        {!snapshot.work_mode && style.works.length > 1 && (
          <button className="link" onClick={() => select([])}>
            <GitFork />
            拆分作品
          </button>
        )}
      </div>
      {sorted.map(([key, group], i) => (
        <VariantRow
          key={key}
          style={style}
          group={group}
          index={i + Number(!items.has(base))}
          reuse={reuse}
          split={() => select(group.works)}
        />
      ))}
      {split && <OrganizeStyles split={{ style, works: split }} close={() => select(null)} />}
    </section>
  )
}

export function OrganizeStyles({
  split,
  close,
}: {
  split?: { style: Style; works: Work[] }
  close: () => void
}) {
  const { snapshot, refresh, notify } = useGallery()
  const [revision] = useState(snapshot.revision)
  const [styles] = useState(() => (snapshot.styles || []).filter((s) => s.id))
  const [source, setSource] = useState(
    () =>
      split?.style ||
      styles.filter((s) => s.works.length).sort((a, b) => a.works.length - b.works.length)[0]
  )
  const [targetId, choose] = useState('')
  const [name, rename] = useState('')
  const [selected, select] = useState(split?.works.map((w) => w.id) || [])
  const [busy, wait] = useState(false)
  const suggestion = useMatch(!split && !targetId ? source : undefined, targetId, source.id)
  const target = styles.find((s) => s.id === targetId)
  const comparison = useMatch(target ? source : undefined, targetId)
  const stale = snapshot.revision !== revision
  const options = (list: Style[]) =>
    list.map((s) => ({ value: s.id!, label: `${s.name} · ${s.works.length} 幅` }))
  const heading = split ? '拆分作品' : '整理画风'
  async function submit() {
    if (busy) return
    wait(true)
    try {
      const { token } = await api<{ token: string }>('styles/organize', {
        revision,
        source: source.id,
        target: targetId,
        work_ids: selected,
        name,
      })
      await refresh()
      close()
      notify(split ? '已拆分为新画风' : '已合并画风，作品配方保持不变', async () => {
        try {
          await api(`styles/undo/${token}`, {})
          await refresh()
          notify('已撤销本次整理')
        } catch (e) {
          notify(errorText(e))
        }
      })
    } catch (e) {
      notify(errorText(e))
      wait(false)
    }
  }
  return (
    <Modal label={heading} cls="organize" close={close}>
      <header className="modal-top">
        <h2>
          <Layers />
          {heading}
        </h2>
        <Close close={close} />
      </header>
      <div className="organize-body">
        {split ? (
          <>
            <label>
              新画风名称
              <input
                value={name}
                maxLength={120}
                onChange={(e) => rename(e.target.value)}
                placeholder="为这组配方取个名字"
              />
            </label>
            <div className="spread">
              从「{source.name}」移出作品{' '}
              <small>
                已选 {selected.length} / {source.works.length}
              </small>
            </div>
            <div className="work-selection">
              {source.works.map((w) => (
                <button
                  key={w.id}
                  aria-pressed={selected.includes(w.id)}
                  onClick={() =>
                    select(
                      selected.includes(w.id) ? selected.filter((x) => x !== w.id) : [...selected, w.id]
                    )
                  }
                >
                  <img src={image(w)} alt="" />
                  {selected.includes(w.id) && <Check />}
                  <span>{w.title}</span>
                </button>
              ))}
            </div>
            <p>首幅选中且有风格词的作品将作为新画风的基础配方。原画风至少保留一幅作品。</p>
          </>
        ) : (
          <>
            <div className="organize-selects">
              <div>
                待合并画风
                <Select
                  label="待合并画风"
                  options={options(styles.filter((s) => s.works.length))}
                  value={source.id}
                  onChange={(id) => {
                    setSource(styles.find((s) => s.id === id)!)
                    choose('')
                  }}
                />
              </div>
              <ArrowRight />
              <div>
                保留的主画风
                <Select
                  label="保留的主画风"
                  options={options(styles.filter((s) => s.id !== source.id))}
                  value={targetId}
                  placeholder="选择主画风"
                  onChange={choose}
                />
              </div>
            </div>
            {suggestion && (
              <button className="merge-hint" onClick={() => choose(suggestion.id)}>
                <Sparkles />
                相似画风 · {suggestion.name} {suggestion.score}% <ArrowRight />
              </button>
            )}
            {target ? (
              <>
                <div className="merge-preview">
                  <div className="variant-works">
                    {[...target.works, ...source.works].slice(0, 6).map((w) => (
                      <img key={w.id} src={image(w)} alt={w.title} />
                    ))}
                  </div>
                  <strong>
                    合并后 · {target.works.length + source.works.length} 幅作品 ·{' '}
                    {recipes({ ...target, works: [...source.works, ...target.works] }).size} 种配方
                  </strong>
                </div>
                <Differences match={comparison} />
                <p>
                  「{source.name}」将并入「{target.name}
                  」，只保留主画风的预设和封面。所有作品的原图、实际提示词和参数均保留。
                </p>
              </>
            ) : (
              <p>选择两个画风，先对比配方和作品数量。确认前不会改动图库。</p>
            )}
          </>
        )}
        {stale && <p role="alert">图库已变化，请关闭后重新整理。</p>}
      </div>
      <footer className="modal-foot">
        <button className="soft" onClick={close}>
          取消
        </button>
        <button
          className="primary"
          onClick={submit}
          disabled={
            busy ||
            stale ||
            (split
              ? !name.trim() || !selected.length || selected.length === source.works.length
              : !target)
          }
        >
          {split ? '确认拆分' : '确认合并'}
        </button>
      </footer>
    </Modal>
  )
}
