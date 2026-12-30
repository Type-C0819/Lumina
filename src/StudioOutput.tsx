import { useRef, type KeyboardEvent } from 'react'
import { ChevronDown, RotateCw } from 'lucide-react'
import { useChoiceList } from './Select'
import './studio-output.css'

// The ratios are familiar names. Use the actual 64-aligned pixels for drawing and requests.
const pairs = [
  ['3:4', 896, 1152, '半身像', '横版插画'],
  ['2:3', 832, 1216, '人像', '横版照片'],
  ['9:16', 768, 1344, '手机壁纸', '桌面壁纸'],
  ['1:2', 704, 1408, '全身立绘', '横幅'],
  ['9:21', 640, 1472, '长屏壁纸', '电影宽屏'],
  ['1:3', 576, 1728, '竖幅海报', '全景图'],
] as const

function preset(ratio: string, width: number, height: number, hint: string) {
  const pixels = `${width} × ${height}`
  return { ratio, width, height, hint, pixels, value: `${width}x${height}`, label: `${ratio} ${pixels}` }
}

const square = preset('1:1', 1024, 1024, '方图')
const auto = {
  ratio: '',
  width: 0,
  height: 0,
  hint: '由模型决定',
  pixels: '',
  value: 'auto',
  label: '自动',
}
const portrait = pairs.map(([r, w, h, hint]) => preset(r, w, h, hint))
const landscape = pairs.map(([r, w, h, , hint]) => preset(r.split(':').reverse().join(':'), h, w, hint))
const fixedSizes = [square, ...portrait, ...landscape]
const withAuto = [square, auto, ...portrait, ...landscape]

function Swatch({ width, height }: ReturnType<typeof preset>) {
  const longest = Math.max(width, height)
  return (
    <span className="canvas-swatch" aria-hidden="true">
      <span style={{ width: `${(width / longest) * 100}%`, height: `${(height / longest) * 100}%` }} />
    </span>
  )
}

export function StudioOutput({
  size,
  setSize,
  allowAuto,
  count,
  setCount,
}: {
  size: string
  setSize: (value: string) => void
  allowAuto: boolean
  count: number
  setCount: (value: number) => void
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const options = allowAuto ? withAuto : fixedSizes
  const { triggerProps, optionProps, renderList, active, selected, open, point } = useChoiceList(
    {
      label: '画布尺寸',
      value: size,
      placeholder: String(size).replace('x', ' × '),
      options,
      onChange: setSize,
    },
    anchor
  )
  const current = options[selected]
  const preview = options[active]
  const firstRow = options.indexOf(portrait[0])
  const columns = pairs.length
  const canFlip = selected >= firstRow

  function keyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (!open || !e.key.startsWith('Arrow') || e.nativeEvent.isComposing)
      return triggerProps.onKeyDown(e)
    e.preventDefault()
    e.stopPropagation()
    // Keep portrait/landscape counterparts in the same column.
    if (e.key === 'ArrowDown') {
      if (active < firstRow) point(firstRow)
      else if (active < firstRow + columns) point(active + columns)
    } else if (e.key === 'ArrowUp') point(active < firstRow + columns ? 0 : active - columns)
    else if (e.key === 'ArrowRight') point(Math.min(active + 1, options.length - 1))
    else if (e.key === 'ArrowLeft') point(Math.max(active - 1, 0))
  }

  return (
    <div className="studio-output" ref={anchor}>
      <div className="canvas-field">
        画布尺寸 {current?.ratio && <small>1 MP</small>}
        <div className="canvas-control">
          <button {...triggerProps} onKeyDown={keyDown}>
            {current?.ratio ? (
              <>
                <Swatch {...current} />
                <span className="canvas-caption">
                  <b>{current.ratio}</b>
                  <small>{current.pixels}</small>
                </span>
              </>
            ) : (
              <span>{triggerProps.title}</span>
            )}
            <ChevronDown />
          </button>
          <button
            type="button"
            className="canvas-flip"
            title="横竖互换"
            aria-label="横竖互换"
            disabled={!canFlip}
            onClick={() => setSize(`${current.height}x${current.width}`)}
          >
            <RotateCw />
          </button>
        </div>
        {open &&
          renderList(
            <div
              onPointerLeave={(e) => {
                if (e.pointerType === 'mouse') point(Math.max(0, selected))
              }}
            >
              <div className="canvas-head">
                <div className="canvas-detail" aria-hidden="true">
                  <b>{preview.hint}</b>
                  <span>{preview.pixels}</span>
                </div>
                <div {...optionProps(0)} aria-label={square.label}>
                  <Swatch {...square} />
                  1:1 方图
                </div>
                {allowAuto && <div {...optionProps(1)}>自动</div>}
              </div>
              {['竖图', '横图'].map((label, row) => (
                <div role="group" aria-label={label} key={label}>
                  <div className="canvas-rule" aria-hidden="true">
                    {label}
                  </div>
                  <div className="canvas-row">
                    {(row ? landscape : portrait).map((item, col) => (
                      <div
                        key={item.value}
                        {...optionProps(firstRow + row * columns + col)}
                        aria-label={item.label}
                      >
                        <Swatch {...item} />
                        {item.ratio}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>,
            'canvas-menu'
          )}
      </div>
      <div>
        候选张数
        <div className="studio-count">
          {[1, 2, 3, 4].map((n) => (
            <button type="button" aria-pressed={count === n} onClick={() => setCount(n)} key={n}>
              {n}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
