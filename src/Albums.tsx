import { useEffect, useState, type CSSProperties } from 'react'
import { ArrowUpRight, Columns2, Layers, Plus, RotateCcw, X } from 'lucide-react'
import {
  characterOf,
  Close,
  CopyButton,
  CopyImageButton,
  image,
  Like,
  Modal,
  useGallery,
  usePref,
  variantLabel,
  type Work,
} from './core'
import { Compare } from './Compare'

export function CharacterTile({
  members,
  i,
  square,
  show,
}: {
  members: Work[]
  i: number
  square: boolean
  show: (character: string) => void
}) {
  const cover = members[0]
  const character = characterOf(cover)
  const styles = [...new Set(members.map((w) => w.style_name).filter(Boolean))]
  return (
    <article
      className="tile character-tile loaded"
      style={
        {
          viewTransitionName: `work-${cover.id}`,
          '--i': Math.min(i, 12),
          aspectRatio: square ? 1 : 0.86,
        } as CSSProperties
      }
    >
      <button
        className="picture"
        aria-label={`打开角色作品 ${character}，${members.length} 幅`}
        onClick={() => show(character)}
      >
        <span className={`cover-mosaic ${members.length === 2 ? 'duo' : ''}`}>
          {members.slice(0, 3).map((w) => (
            <span key={w.id}>
              <img src={image(w)} alt="" loading={i < 12 ? 'eager' : 'lazy'} decoding="async" />
            </span>
          ))}
        </span>
        <span className="album-count">
          <Layers />
          {members.length} 幅
        </span>
        <span className="caption">
          <b>{character}</b>
          <small>{styles.slice(0, 3).join(' · ') || '角色作品'}</small>
          <ArrowUpRight />
        </span>
      </button>
    </article>
  )
}

export function Album({
  character,
  works,
  total,
  expand,
  add,
  close,
}: {
  character: string
  works: Work[]
  total: number
  expand: () => void
  add: () => void
  close: () => void
}) {
  const { open } = useGallery()
  const [selection, select] = useState<string[] | null>(null)
  const [comparing, compare] = useState(false)
  const pair = (selection || [])
    .map((id) => works.find((w) => w.id === id))
    .filter((w): w is Work => !!w)
  const picking = !!selection && !comparing
  useEffect(() => {
    if (selection && (pair.length !== selection.length || works.length < 2)) {
      select(null)
      compare(false)
    }
  }, [selection, pair.length, works.length])
  function begin() {
    if (!selection && works.length > 2) {
      select([])
      return
    }
    if (!selection) select(works.map((w) => w.id))
    compare(true)
  }
  function choose(w: Work) {
    if (!picking) return open(w, works)
    if (selection.includes(w.id)) select(selection.filter((id) => id !== w.id))
    else if (selection.length < 2) select([...selection, w.id])
  }
  return (
    <Modal cls={'album ' + (works.length <= 2 ? 'duet' : '')} label="角色作品" close={close}>
      <div className="album-head">
        <div className="album-title">
          <small>
            <Layers />
            角色作品 <i /> {works.length} 幅
          </small>
          <h2 title={character}>{character}</h2>
        </div>
        <div className="album-actions">
          {picking ? (
            <button className="subtle" onClick={() => select(null)}>
              取消选择
            </button>
          ) : (
            <button className="subtle" onClick={add}>
              <Plus />
              添加同角色作品
            </button>
          )}
          {works.length >= 2 && (
            <button className="primary" disabled={picking && pair.length !== 2} onClick={begin}>
              <Columns2 />
              {picking ? `开始对比 ${pair.length}/2` : '画风对比'}
            </button>
          )}
        </div>
        <Close close={close} />
      </div>
      {total > works.length && !picking && (
        <div className="album-scope">
          仅显示当前列表中的作品
          <button className="link" onClick={expand}>
            查看全部 {total} 幅
          </button>
        </div>
      )}
      <div className="album-scroll">
        <div className="album-grid">
          {works.map((w, i) => {
            const order = selection?.indexOf(w.id) ?? -1
            const style = variantLabel(w)
            return (
              <article
                key={w.id}
                className={'variant' + (picking && order >= 0 ? ' marked' : '')}
                style={{ '--i': Math.min(i, 9), '--glow': w.colors[0] } as CSSProperties}
              >
                <button
                  className="variant-open"
                  onClick={() => choose(w)}
                  aria-pressed={picking ? order >= 0 : undefined}
                  disabled={picking && order < 0 && pair.length === 2}
                  aria-label={`${picking ? '选择' : '查看'} ${w.title} · ${style}`}
                >
                  <span className="variant-frame">
                    <img src={image(w)} alt={w.title} loading={i < 6 ? 'eager' : 'lazy'} />
                    {picking && (
                      <span className="pair-mark">{order === 0 ? 'A' : order === 1 ? 'B' : ''}</span>
                    )}
                  </span>
                  <span className="variant-label">
                    <b title={w.title}>{w.title}</b>
                    <small title={w.style_prompt || style}>{style}</small>
                  </span>
                </button>
                {!picking && (
                  <CopyImageButton src={image(w, 'original')} />
                )}
                {!picking && (
                  <div className="variant-tools">
                    {w.style_prompt && <CopyButton text={w.style_prompt} title="复制风格提示词" />}
                    <Like work={w} />
                  </div>
                )}
              </article>
            )
          })}
        </div>
      </div>
      {comparing && pair.length === 2 && (
        <Compare
          works={pair}
          close={() => {
            compare(false)
            select(null)
          }}
        />
      )}
    </Modal>
  )
}

export function TrashHint({ visible, review }: { visible: Work[]; review: () => void }) {
  const { snapshot } = useGallery()
  const [hidden, dismiss] = usePref('dismissedTrash', '')
  const characters = new Set(visible.map(characterOf).filter(Boolean))
  const matches = snapshot.works.filter((w) => w.deleted_at && characters.has(characterOf(w)))
  const latest = matches.reduce((last, w) => (w.deleted_at! > last ? w.deleted_at! : last), '')
  if (!latest || latest <= hidden) return null
  return (
    <div className="trash-hint">
      <RotateCcw />
      <span>
        回收站里有 {matches.length} 幅同角色作品，
        <wbr />
        还原后会自动收纳到一起。
      </span>
      <button className="link" onClick={review}>
        查看回收站
      </button>
      <button className="icon" onClick={() => dismiss(latest)} aria-label="忽略本次提醒">
        <X />
      </button>
    </div>
  )
}
