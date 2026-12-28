import { useState } from 'react'
import {
  ArrowLeftRight,
  Columns2,
  SplitSquareHorizontal,
  ChevronsLeftRight,
  ChevronDown,
} from 'lucide-react'
import { characterOf, Close, CopyButton, image, Modal, variantLabel, type Work } from './core'

const fields = [
  ['style_prompt', '风格提示词'],
  ['positive_prompt', '正面提示词'],
  ['negative_prompt', '负面提示词'],
  ['model', '模型'],
  ['seed', '种子'],
  ['params', '生成参数'],
] as const
export function Compare({ works, close }: { works: Work[]; close: () => void }) {
  const [divider, slide] = useState(50),
    [swap, flip] = useState(false),
    [overlay, setOverlay] = useState(false),
    [details, show] = useState(true)
  const character = characterOf(works[0])
  const sameCharacter = character && character === characterOf(works[1])
  const pair = swap ? [works[1], works[0]] : works
  return (
    <Modal label="作品对比" cls="compare" close={close}>
      <div className="modal-top">
        <h2>作品对比{sameCharacter && <span className="pair-title">{character}</span>}</h2>
        <div className="segments">
          <button className={overlay ? '' : 'active'} onClick={() => setOverlay(false)}>
            <Columns2 />
            并排
          </button>
          <button className={overlay ? 'active' : ''} onClick={() => setOverlay(true)}>
            <SplitSquareHorizontal />
            滑动
          </button>
        </div>
        <div className="compare-actions">
          <button title="交换左右" aria-label="交换左右" className="icon" onClick={() => flip(!swap)}>
            <ArrowLeftRight />
          </button>
          <Close close={close} />
        </div>
      </div>
      <div className={'pair-stage ' + (overlay ? 'overlay' : '')}>
        {pair.map((w, i) => (
          <div
            key={w.id}
            style={overlay && i === 0 ? { clipPath: `inset(0 ${100 - divider}% 0 0)` } : undefined}
          >
            <img draggable="false" src={image(w, 'original')} alt={w.title} />
          </div>
        ))}
        {overlay && (
          <>
            <i style={{ left: divider + '%' }}>
              <ChevronsLeftRight />
            </i>
            <input
              aria-label="对比位置"
              type="range"
              min="0"
              max="100"
              value={divider}
              onChange={(e) => slide(Number(e.target.value))}
            />
          </>
        )}
      </div>
      <div className="compare-names">
        {pair.map((w, i) => (
          <div key={w.id}>
            <b>{i ? 'B' : 'A'}</b>
            <span title={w.title}>{sameCharacter ? `${w.title} · ${variantLabel(w)}` : w.title}</span>
            <small>
              {w.width} × {w.height}
            </small>
          </div>
        ))}
      </div>
      <button className="reveal-params" onClick={() => show(!details)} aria-expanded={details}>
        对比提示词与参数
        <ChevronDown />
      </button>
      {details && (
        <div className="compare-scroll">
          {fields.map(
            ([k, label]) =>
              (k.endsWith('prompt') || pair.some((w) => w[k])) && (
                <div key={k} className="compare-row">
                  {pair.map((w) => (
                    <section key={w.id}>
                      <div className="spread">
                        <h3>
                          {label} {pair[0][k] === pair[1][k] && w[k] && <small>相同</small>}
                        </h3>
                        <CopyButton text={w[k]} title={'复制' + label} />
                      </div>
                      <p data-prompt-slot={w[k] && k.endsWith('prompt') ? k : undefined}>{w[k] || '暂未填写'}</p>
                    </section>
                  ))}
                </div>
              )
          )}
        </div>
      )}
    </Modal>
  )
}
