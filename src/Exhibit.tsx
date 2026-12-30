import {Collect} from './assembly'
import { useState, useEffect, useRef, type CSSProperties } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { CharacterTile } from './Albums'
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CopyPlus,
  GalleryHorizontalEnd,
  Sparkles,
  ArrowRight,
} from 'lucide-react'
import { characterOf, image, styleKey, recipes, type Work, type Style, useGallery, CopyButton, CopyImageButton, Like } from './core'

export function Spotlight({
  works,
  play,
  showAlbum,
}: {
  works: Work[]
  play: boolean
  showAlbum?: (character: string) => void
}) {
  const [pos, setPos] = useState(0),
    [pause, setPause] = useState(false)
  const { open } = useGallery()
  const selected = works.filter((w) => w.featured).sort((a, b) => (a.rank || 0) - (b.rank || 0))
  const list = selected.length ? selected : works.slice(0, 5)
  const current = pos % list.length,
    work = list[current]
  const slide = (by: number) => setPos((p) => (p + by + list.length) % list.length)
  const touch = useRef(0)
  useEffect(() => {
    if (!play || pause || list.length < 2) return
    const t = window.setInterval(() => {
      if (!document.hidden) slide(1)
    }, 11000)
    return () => clearInterval(t)
  }, [play, pause, list.length, pos])
  if (!work) return null
  const character = characterOf(work)
  const total = character ? works.filter((w) => characterOf(w) === character).length : 0
  const tags = [...new Set([character, total > 1 ? work.style_name : '', ...work.tags].filter(Boolean))]
  const grouped = total > 1 && showAlbum
  return (
    <section
      className="hero"
      onMouseEnter={() => setPause(true)}
      onMouseLeave={() => setPause(false)}
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        const dx = e.changedTouches[0].clientX - touch.current
        if (Math.abs(dx) > 46) slide(dx < 0 ? 1 : -1)
      }}
      aria-label="作品精选"
    >
      <AnimatePresence initial={false}>
        <motion.div
          className={'hero-picture ' + (work.width / work.height < 1.25 ? 'portrait-banner' : '')}
          key={work.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.65 }}
        >
          <img
            src={image(work)}
            className="hero-under"
            alt=""
            style={{ objectPosition: `center ${work.focus}%` }}
          />
          <img
            src={image(work, 'original')}
            className="hero-art"
            key={work.id}
            alt=""
            fetchPriority="high"
            style={{ objectPosition: `center ${work.focus}%` }}
          />
        </motion.div>
      </AnimatePresence>
      <div className="shimmer" aria-hidden="true">
        {Array.from({ length: 13 }, (_, i) => (
          <i
            key={i}
            style={{
              left: i * 7.4 + 3 + '%',
              top: ((i * 37 + 9) % 84) + 8 + '%',
              animationDelay: -i * 1.55 + 's',
              animationDuration: 6 + (i % 5) + 's',
            }}
          />
        ))}
      </div>
      <div className="hero-shade" onClick={() => open(work, works)} />
      <div className="hero-words">
        <div className="eyebrow">
          <Sparkles />
          {selected.length ? '精选作品' : '最近添加'}
        </div>
        <motion.div
          key={work.id}
          initial={{ opacity: 0, y: 11 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: 'easeOut' }}
        >
          <h1 title={work.title}>{work.title}</h1>
          {!!tags.length && (
            <div className="hero-tags">
              {tags.slice(0, 3).map((tag) => (
                <span key={tag}>{tag}</span>
              ))}
            </div>
          )}
        </motion.div>
        <button
          className="glass inspect"
          onClick={() => (grouped ? showAlbum(character) : open(work, works))}
        >
          {grouped ? `同角色作品 · ${total} 幅` : '查看作品'} <ArrowUpRight />
        </button>
      </div>
      {list.length > 1 && (
        <div className="slider">
          <div className="steps">
            {list.length <= 8 ? (
              list.map((w, i) => (
                <button
                  aria-label={'展示 ' + w.title}
                  aria-current={current === i}
                  key={w.id}
                  className={current === i ? 'active' : ''}
                  onClick={() => setPos(i)}
                />
              ))
            ) : (
              <span>
                {current + 1} / {list.length}
              </span>
            )}
          </div>
          <button className="glass icon" aria-label="上一幅精选" onClick={() => slide(-1)}>
            <ChevronLeft />
          </button>
          <button className="glass icon" aria-label="下一幅精选" onClick={() => slide(1)}>
            <ChevronRight />
          </button>
        </div>
      )}
    </section>
  )
}

function ratio(work: Work) {
  return work.display_ratio ?? Math.min(1.62, Math.max(0.58, work.width / work.height))
}
function Tile({
  work,
  selected,
  choose,
  i,
  square,
}: {
  work: Work
  selected?: boolean
  choose: (w: Work) => void
  i: number
  square: boolean
}) {
  const { open } = useGallery()
  const [loaded, set] = useState(false)
  return (
    <article
      className={'tile ' + (selected === true ? 'chosen' : '') + (loaded ? ' loaded' : '')}
      style={
        {
          viewTransitionName: `work-${work.id}`,
          '--color': work.colors[0],
          '--i': Math.min(i, 12),
          aspectRatio: square ? 1 : ratio(work),
        } as CSSProperties
      }
    >
      <button
        aria-label={(selected !== undefined ? '选择 ' : '查看 ') + work.title}
        className="picture"
        onClick={() => (selected !== undefined ? choose(work) : open(work))}
      >
        <img
          src={image(work)}
          alt={work.title}
          onLoad={() => set(true)}
          loading={i < 15 ? 'eager' : 'lazy'}
          decoding="async"
        />
        <span className="caption">
          <b>{work.title}</b>
          <small>
            {[characterOf(work), work.style_name || work.tags.slice(0, 2).join(' · ')]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </span>
      </button>
      {selected !== undefined ? (
        <button
          type="button"
          className="pick"
          aria-label={selected ? '取消选择' : '选择作品'}
          onClick={() => choose(work)}
        >
          {selected && <Check />}
        </button>
      ) : (
        <>
          <Like work={work} cls="tile-like" />
          <CopyImageButton src={image(work, 'original')} />
        </>
      )}
    </article>
  )
}

const columnCount = (width: number) =>
  width < 620 ? 2 : width < 910 ? 3 : width < 1150 ? 4 : width < 1620 ? 5 : 6

export function Wall({
  cards,
  showAlbum,
  square,
  picked,
  choose,
}: {
  cards: Work[][]
  showAlbum: (character: string) => void
  square: boolean
  picked: string[] | null
  choose: (w: Work) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [cols, setCols] = useState(() => columnCount(window.innerWidth * 0.92))
  const [limit, setLimit] = useState(60)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => setCols(columnCount(entry.contentRect.width)))
    watch.observe(ref.current!)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && limit < cards.length) setLimit((l) => l + 60)
      },
      { rootMargin: '600px' }
    )
    observer.observe(end.current!)
    return () => observer.disconnect()
  }, [limit, cards.length])
  const heights = Array<number>(cols).fill(0)
  const columns: { members: Work[]; i: number }[][] = Array.from({ length: cols }, () => [])
  cards.slice(0, limit).forEach((members, i) => {
    const j = square ? i % cols : heights.indexOf(Math.min(...heights))
    columns[j].push({ members, i })
    heights[j] += 1 / (members.length > 1 ? 0.86 : ratio(members[0])) + 0.06
  })
  return (
    <>
      <div ref={ref} className="wall" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))` }}>
        {columns.map((col, j) => (
          <div className="wall-col" key={j}>
            {col.map(({ members, i }) =>
              members.length > 1 ? (
                <CharacterTile key={members[0].id} {...{ members, i, square }} show={showAlbum} />
              ) : (
                <Tile
                  key={members[0].id}
                  work={members[0]}
                  {...{ i, square, choose }}
                  selected={picked?.includes(members[0].id)}
                />
              )
            )}
          </div>
        ))}
      </div>
      <div ref={end} />
    </>
  )
}

export function Styles({
  groups,
  select,
  reuse,
}: {
  groups: Style[]
  select: (s: Style) => void
  reuse: (s: Style) => void
}) {
  return (
    <div className="styles">
      {groups.map((s, i) => (
        <article
          key={styleKey(s)}
          className="style-card"
          style={{ '--i': Math.min(i, 8) } as CSSProperties}
        >
          <button className={'collage n' + Math.min(3, s.works.length)} onClick={() => select(s)}>
            {s.works.slice(0, 3).map((w) => (
              <img key={w.id} loading="lazy" src={image(w)} alt={w.title} />
            ))}
            {!s.works.length && <span className="saved-style-mark"><Sparkles />暂无预览</span>}
            {!!s.works.length && <span><GalleryHorizontalEnd /> {s.works.length}</span>}
          </button>
          <div>
            <button className="style-h" onClick={() => select(s)}>
              <b>{s.name}</b>
              <ArrowRight />
            </button>
            <div className="recipe-count">{s.works.length} 幅作品 · {recipes(s).size} 种配方{s.independent && ' · 独立'}</div>
            <p data-prompt-slot="style_prompt">{s.prompt}</p>
            {s.negative_prompt && <p className="style-negative">反向：<span data-prompt-slot="negative_prompt">{s.negative_prompt}</span></p>}
            <footer>
              <Collect title="画风与反向词加入组装器" fields={{style_id:s.id,style_prompt:s.prompt,negative_prompt:s.negative_prompt}}/><CopyButton title="复制风格提示词" label="复制画风" text={s.prompt} cls="subtle" />
              {s.negative_prompt && <CopyButton title="复制画风反向提示词" label="复制反向词" text={s.negative_prompt} cls="subtle" />}
              <button className="soft" onClick={() => reuse(s)}>
                <CopyPlus />
                使用画风
              </button>
            </footer>
          </div>
        </article>
      ))}
    </div>
  )
}
