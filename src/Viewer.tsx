import { Collect, slots, useAssembly } from './assembly'
import { useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Layers,
  Image as CoverIcon,
  Plus,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Pencil,
  Sparkles,
  Star,
  Trash2,
  ZoomIn,
  ZoomOut,
  CopyPlus,
} from 'lucide-react'
import {
  bytes,
  characterOf,
  Close,
  Confirm,
  CopyButton,
  CopyImageButton,
  date,
  image,
  Like,
  Modal,
  useGallery,
  api,
  useKey,
  variantLabel,
  type Work,
} from './core'

function Canvas({ w, move }: { w: Work; move: (by: number) => void }) {
  const [zoom, resize] = useState(1)
  const [pos, pan] = useState([0, 0])
  const [loaded, load] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const setZoom = (next: number) => {
    next = Math.min(8, Math.max(1, next))
    if (next <= 1) pan([0, 0])
    resize(next)
  }
  useEffect(() => {
    const n = area.current!
    function wheel(e: WheelEvent) {
      e.preventDefault()
      setZoom(zoom * (e.deltaY > 0 ? 0.83 : 1.2))
    }
    n.addEventListener('wheel', wheel, { passive: false })
    return () => n.removeEventListener('wheel', wheel)
  }, [zoom])
  return (
    <>
      <div
        ref={area}
        className={'canvas ' + (zoom > 1 ? 'enlarged' : '')}
        onDoubleClick={() => setZoom(zoom === 1 ? 2 : 1)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, px: pos[0], py: pos[1] }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d && zoom > 1) {
            const x = (e.currentTarget.clientWidth * (zoom - 1)) / 2,
              y = (e.currentTarget.clientHeight * (zoom - 1)) / 2
            pan([
              Math.min(x, Math.max(-x, d.px + e.clientX - d.x)),
              Math.min(y, Math.max(-y, d.py + e.clientY - d.y)),
            ])
          }
        }}
        onPointerCancel={() => (drag.current = null)}
        onPointerUp={(e) => {
          const d = drag.current
          if (d && zoom === 1 && Math.abs(e.clientX - d.x) > 65 && Math.abs(e.clientY - d.y) < 55)
            move(e.clientX > d.x ? -1 : 1)
          drag.current = null
        }}
      >
        <motion.div
          className="canvas-layer"
          initial={{ scale: 0.97, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.33, ease: 'easeOut' }}
        >
          {!loaded && <img src={image(w)} alt="" />}
          <img
            style={{
              transform: `translate(${pos[0]}px,${pos[1]}px) scale(${zoom})`,
              opacity: loaded ? 1 : 0,
            }}
            src={image(w, 'original')}
            alt={w.title}
            onLoad={() => load(true)}
          />
        </motion.div>
      </div>
      <div className="zoom glass">
        <button aria-label="缩小" disabled={zoom === 1} onClick={() => setZoom(zoom / 1.35)}>
          <ZoomOut />
        </button>
        <button className="pct" title="重置缩放" onClick={() => setZoom(1)}>
          {zoom === 1 ? '适应' : Math.round(zoom * 100) + '%'}
        </button>
        <button aria-label="放大" disabled={zoom === 8} onClick={() => setZoom(zoom * 1.35)}>
          <ZoomIn />
        </button>
      </div>
    </>
  )
}
export function Viewer({
  start,
  works,
  close,
  edit,
  reuse,
  trash,
  openAlbum,
  addVariant,
}: {
  start: string
  works: Work[]
  close: () => void
  edit: (w: Work) => void
  reuse: (w: Work) => void
  trash: (key: string) => void
  openAlbum?: (character: string) => void
  addVariant: (character: string) => void
}) {
  const { setSurface } = useAssembly()
  const [removing, askRemove] = useState<Work | null>(null)
  const [id, select] = useState(start),
    [focus, hide] = useState(false),
    [play, toggle] = useState(false)
  const { change, notify, search, favorite, snapshot, refresh } = useGallery()
  const i = Math.max(
    works.findIndex((x) => x.id === id),
    0
  )
  const w = works[i]
  const parent = snapshot.styles?.find(s => s.works.some(member => member.id === w.id))
  const styleId = parent?.id || w.style_id
  const styleName = parent?.name || w.style_name
  const sample = w.source === 'demo'
  const character = characterOf(w)
  const variants = character
    ? snapshot.works.filter((item) => !item.deleted_at && characterOf(item) === character).length
    : 0
  const move = (by: number) => select(works[(i + by + works.length) % works.length].id)
  useKey((e) => {
    if (
      !document.querySelector('.viewer')?.matches('dialog:last-of-type') ||
      (e.target instanceof Element && e.target.closest('.mix-editor, .mix-dial, .mix-anchor')) ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey
    )
      return
    if (e.key === 'ArrowLeft') move(-1)
    if (e.key === 'ArrowRight') move(1)
    if (e.key.toLowerCase() === 'f') favorite(w)
    if (e.key.toLowerCase() === 'i') hide(!focus)
  })
  useEffect(() => {
    if (!play) return
    const timer = setTimeout(() => move(1), 5500)
    return () => clearTimeout(timer)
  }, [play, i, works.length])
  const [pinning, setPinning] = useState(false)
  async function pinCover() {
    if (pinning) return
    setPinning(true)
    try {
      await api(`styles/cover/${w.id}`, {})
      await refresh()
      notify('已设为画风封面')
    } catch (error) {
      notify(error instanceof Error ? error.message : '设置封面失败')
    } finally {
      setPinning(false)
    }
  }
  async function savePrompt(index: number, value: string) {
    try {
      if (index === 0) {
        await api('styles', {
          name: (w.style_name || w.title || '从历史作品保存').slice(0, 120),
          prompt: value,
          negative_prompt: w.negative_prompt || '',
        })
        await refresh()
        notify('已把画风正向与反向词成套保存')
      } else {
        await api('personal-prompts', {
          name: `${w.title || '历史作品'} · ${index === 1 ? '正向' : '反向'}`.slice(0, 160),
          slot: slots[index],
          kind: 'custom',
          positive_prompt: index === 1 ? value : '',
          negative_prompt: index === 2 ? value : '',
        })
        notify('提示词已保存到我的词库')
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存失败')
    }
  }
  const blocks = [
    ['风格提示词', w.style_prompt],
    ['正面提示词', w.positive_prompt],
    ['负面提示词', w.negative_prompt],
  ]
  const prompt = blocks
    .filter((b) => b[1])
    .map(([k, v]) => k + '：\n' + v)
    .join('\n\n')
  return (
    <Modal surface={setSurface} label="作品详情" cls={'viewer ' + (focus ? 'focus' : '')} close={close}>
      <div className="stage">
        <div className="ambient" style={{ backgroundImage: `url(${image(w)})` }} />
        <Canvas key={w.id} w={w} move={move} />
        <div className="stage-top">
          <Close close={close} />
          <span>
            {i + 1} <i>/</i> {works.length}
          </span>
          <div className="spacer" />
          {works.length > 1 && (
            <button
              className="icon"
              title={play ? '暂停' : '幻灯片播放'}
              aria-label={play ? '暂停' : '幻灯片播放'}
              onClick={() => {
                toggle(!play)
                if (!play) hide(true)
              }}
            >
              {play ? <Pause /> : <Play />}
            </button>
          )}
          <CopyImageButton src={image(w, 'original')} />
          <a
            className="icon"
            href={image(w, 'download')}
            download
            title="下载原图"
            aria-label="下载原图"
          >
            <Download />
          </a>
          <button
            className="icon"
            aria-label={focus ? '显示信息' : '沉浸看图'}
            title="切换沉浸模式 · I"
            onClick={() => {
              hide(!focus)
              toggle(false)
            }}
          >
            {focus ? <Minimize2 /> : <Maximize2 />}
          </button>
        </div>
        {works.length > 1 && (
          <>
            <button
              className="glass icon prev"
              title="上一幅 · ←"
              aria-label="上一幅"
              onClick={() => move(-1)}
            >
              <ChevronLeft />
            </button>
            <button
              className="glass icon next"
              aria-label="下一幅"
              title="下一幅 · →"
              onClick={() => move(1)}
            >
              <ChevronRight />
            </button>
          </>
        )}
        {focus && (
          <div className="focus-name">
            {w.title}
            {variants > 1 && ` · ${variantLabel(w)}`}
          </div>
        )}
      </div>
      {!focus && (
        <motion.aside
          key={w.id}
          initial={{ opacity: 0, x: 8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.25 }}
        >
          <div className="spread work-title">
            <h2>{w.title}</h2>
            <Like work={w} />
          </div>
          {character && <div className="work-character">角色名 · {character}</div>}
          <div className="meta">
            {date(w.created_at)}
            <i /> {w.width} × {w.height}
            <i />
            {w.ext.toUpperCase()} · {bytes(w.size)}
          </div>
          {variants === 1 && (
            <button className="soft sibling-link" onClick={() => addVariant(character)}>
              <Plus /> 添加同角色作品
            </button>
          )}
          {variants > 1 && openAlbum && (
            <button className="soft sibling-link" onClick={() => openAlbum(character)}>
              <Layers /> 同角色作品 · {variants} 幅
            </button>
          )}
          <div className="chips">
            {w.tags.map((t) => (
              <button onClick={() => search(t)} key={t}>
                # {t}
              </button>
            ))}
          </div>
          {sample ? (
            <p className="demo-info">内置示例 · 提示词仅供参考，非原始生成参数</p>
          ) : (
            <div className="detail-actions">
              <button className="subtle" onClick={() => edit(w)}>
                <Pencil />
                编辑
              </button>
              <button
                className={'subtle ' + (w.featured ? 'active' : '')}
                onClick={async () => {
                  if (await change([w.id], 'edit', { featured: !w.featured }))
                    notify(w.featured ? '已移出精选' : '已设为首页精选')
                }}
              >
                <Star fill={w.featured ? 'currentColor' : 'none'} />
                {w.featured ? '已精选' : '设为精选'}
              </button>
              <button
                className="icon remove"
                aria-label="移入回收站"
                title="移入回收站"
                onClick={() => (variants > 1 ? askRemove(w) : trash(w.id))}
              >
                <Trash2 />
              </button>
            </div>
          )}
          {blocks.map(([k, val], j) => (
            <section className={'prompt p' + j} key={k}>
              <div className="spread">
                <h3>
                  {!j && <Sparkles />}
                  {k}
                </h3>
                <span className="prompt-actions">
                  <Collect
                    label="加入"
                    title={`${k}加入组装器（可先选中文字）`}
                    fields={{ [slots[j]]: val, style_id: styleId }}
                    selected={slots[j]}
                  />
                  <CopyButton text={val} title={'复制' + k} />
                  <button
                    className="icon"
                    disabled={!val.trim()}
                    title={j === 0 ? '把正向和反向词作为一套画风保存' : '保存到我的词库'}
                    aria-label={j === 0 ? '保存为画风' : '保存提示词'}
                    onClick={() => void savePrompt(j, val)}
                  >
                    <Plus />
                  </button>
                </span>
              </div>
              {!j && styleName && <b>{styleName}</b>}
              <p data-prompt-slot={val ? slots[j] : undefined}>{val || '暂未填写'}</p>
              {!j && !sample && val.trim() && (
                <button className="link cover-action" disabled={pinning} onClick={() => void pinCover()}>
                  <CoverIcon />
                  设为画风封面
                </button>
              )}
            </section>
          ))}
          <div className="prompt-actions">
            <Collect fields={{ ...w, style_id: styleId }} label="全部加入" title="全部提示词加入组装器" />
            <CopyButton title="复制全部提示词" label="复制全部" text={prompt} cls="subtle" />
            <button
              className="soft"
              title="带入生图页：沿用画风与反向提示词，保留工坊已有的主体词"
              onClick={() => reuse(w)}
              disabled={!prompt}
            >
              <CopyPlus />
              带入生图页
            </button>
          </div>
          {!!(w.model || w.seed || w.params || w.notes) && (
            <section className="info-block">
              <h3>创作记录</h3>
              {[
                ['模型', w.model],
                ['Seed', w.seed],
                ['参数', w.params],
                ['笔记', w.notes],
              ]
                .filter((x) => x[1])
                .map(([k, v]) => (
                  <p key={k}>
                    <span>{k}</span>
                    {v}
                  </p>
                ))}
            </section>
          )}
          <section className="swatches">
            <h3>画面色卡</h3>
            <div>
              {w.colors.map((color, j) => (
                <button
                  key={j}
                  title={'复制 ' + color}
                  style={{ background: color }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(color)
                      notify('已复制 ' + color)
                    } catch {
                      notify(color)
                    }
                  }}
                />
              ))}
            </div>
          </section>
        </motion.aside>
      )}
      {removing && (
        <Confirm
          text={`仅将《${removing.title}》（${variantLabel(removing)}）移入回收站。其他同角色作品不受影响。`}
          ok="仅移除此幅"
          no={() => askRemove(null)}
          yes={() => {
            trash(removing.id)
            askRemove(null)
          }}
        />
      )}
    </Modal>
  )
}
