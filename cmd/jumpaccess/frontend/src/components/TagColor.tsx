import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Flag, Pipette, TriangleAlert } from 'lucide-react'
import { tagColor, tagText, type TagDefinition } from '../lib/tags'
import './Tags.css'

const palette = [
  ['红色', '#E4484F'], ['橙色', '#F3822F'], ['黄色', '#EDB51A'], ['黄绿', '#8ABB38'],
  ['绿色', '#35AE61'], ['青绿', '#0C9D82'], ['天蓝', '#16ACCF'], ['蓝色', '#357CE9'],
  ['靛蓝', '#555CCF'], ['紫色', '#9952D8'], ['粉色', '#E85398'], ['灰色', '#798691'],
]

export function TagChip({ definition, value, issue = '', matched = false }: {
  definition: TagDefinition
  value: string
  issue?: string
  matched?: boolean
}) {
  const style = { '--tag-color': issue ? 'var(--danger)' : tagColor(definition, value) } as CSSProperties
  const label = tagText(definition, value)
  const tooltip = [definition.name, value && label, issue].filter(Boolean).join(' · ')
  return <span className={'tag-chip' + (matched ? ' tag-match' : '')} style={style} title={tooltip}>
    {issue ? <TriangleAlert aria-label={issue} /> : definition.type === 'flag' && <Flag aria-hidden="true" />}
    <span className="tag-text">{label}</span>
  </span>
}

export function Swatch({ color }: { color: string }) {
  return <span aria-hidden="true" className="tag-swatch" style={{ backgroundColor: color }} />
}

function toHSV(hex: string) {
  const [red, green, blue] = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255)
  const brightness = Math.max(red, green, blue)
  const delta = brightness - Math.min(red, green, blue)
  let sector = 0
  if (delta > 0) {
    if (brightness === red) sector = (green - blue) / delta
    else if (brightness === green) sector = (blue - red) / delta + 2
    else sector = (red - green) / delta + 4
  }
  return { hue: (sector * 60 + 360) % 360, saturation: brightness ? delta / brightness : 0, brightness }
}

function toHex({ hue, saturation, brightness }: ReturnType<typeof toHSV>) {
  function channel(offset: number) {
    const sector = (offset + hue / 60) % 6
    const color = brightness * (1 - saturation * Math.max(0, Math.min(sector, 4 - sector, 1)))
    return Math.round(255 * color).toString(16).padStart(2, '0')
  }
  return ('#' + channel(5) + channel(3) + channel(1)).toUpperCase()
}

function CustomColor({ initial, onChoose, onCancel }: {
  initial: string
  onChoose: (color: string) => void
  onCancel: () => void
}) {
  const [hsv, setHSV] = useState(() => toHSV(initial))
  const [hex, setHex] = useState(initial)
  const valid = /^#?[0-9a-f]{6}$/i.test(hex)
  const clamp = (value: number) => Math.max(0, Math.min(1, value))
  function update(next: typeof hsv) {
    setHSV(next)
    setHex(toHex(next))
  }
  function pick(event: PointerEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    update({ ...hsv, saturation: clamp((event.clientX - rect.left) / rect.width), brightness: clamp(1 - (event.clientY - rect.top) / rect.height) })
  }
  function key(event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 0.1 : 0.01
    const next = { ...hsv }
    switch (event.key) {
      case 'ArrowLeft': next.saturation = clamp(next.saturation - step); break
      case 'ArrowRight': next.saturation = clamp(next.saturation + step); break
      case 'ArrowDown': next.brightness = clamp(next.brightness - step); break
      case 'ArrowUp': next.brightness = clamp(next.brightness + step); break
      default: return
    }
    event.preventDefault()
    update(next)
  }
  return <div className="tag-custom-color">
    <div>
      <button type="button" autoFocus className="tag-color-plane" aria-label="左右调整饱和度，上下调整明度"
        style={{ backgroundColor: 'hsl(' + hsv.hue + ' 100% 50%)' }}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); pick(event) }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event) }}
        onKeyDown={key}>
        <span style={{ left: hsv.saturation * 100 + '%', top: (1 - hsv.brightness) * 100 + '%' }} />
      </button>
      <input autoComplete="off" className="tag-hue" type="range" aria-label="色相" min={0} max={360} step={0.1} value={hsv.hue}
        onChange={event => update({ ...hsv, hue: event.target.valueAsNumber })} />
    </div>
    <div className="tag-custom-sample">
      <div style={{ backgroundColor: toHex(hsv) }} />
      <label className="tag-field">HEX
        <input autoComplete="off" value={hex} maxLength={7} aria-invalid={!valid} onChange={event => {
          const text = event.target.value
          setHex(text)
          if (/^#?[0-9a-f]{6}$/i.test(text)) setHSV(toHSV('#' + text.slice(-6)))
        }} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); if (valid) onChoose(toHex(hsv)) }
        }} />
      </label>
      {!valid && <span role="alert" className="tag-error">请输入六位十六进制色值</span>}
      <div className="tag-actions">
        <button type="button" className="button ghost small" onClick={onCancel}>取消</button>
        <button type="button" className="button primary small" disabled={!valid} onClick={() => onChoose(toHex(hsv))}>确定</button>
      </div>
    </div>
  </div>
}

export function TagColor({ label, value, inherited = '', onChange }: {
  label: string
  value: string
  inherited?: string
  onChange: (color: string) => void
}) {
  const id = useId()
  const [mode, setMode] = useState<'presets' | 'custom' | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const display = value ? palette.find(([, hex]) => hex === value.toUpperCase())?.[0] || value : '跟随默认'
  useEffect(() => {
    if (!mode) return
    const dismiss = (event: MouseEvent) => {
      if (!popup.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setMode(null)
    }
    document.addEventListener('click', dismiss, true)
    return () => document.removeEventListener('click', dismiss, true)
  }, [mode])

  function close() {
    setMode(null)
    trigger.current?.focus({ preventScroll: true })
  }
  function choose(color: string) {
    onChange(color)
    close()
  }
  function option(name: string, color: string) {
    const selected = color === value.toUpperCase()
    return <button key={name} type="button" className="tag-color-option" aria-pressed={selected} onClick={() => choose(color)}>
      <Swatch color={color || inherited} />{name}{selected && <Check aria-hidden="true" />}
    </button>
  }
  return <div className="tag-color" onKeyDown={event => {
    if (mode && event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close() }
  }}>
    <button type="button" className="tag-select" ref={trigger} aria-expanded={!!mode} aria-controls={mode ? id : undefined}
      aria-label={label + '，' + display} onClick={() => setMode(mode ? null : 'presets')}>
      <Swatch color={value || inherited} />{display}<ChevronDown />
    </button>
    {mode && <div className="tag-palette" id={id} ref={popup}>
      {mode === 'custom'
        ? <CustomColor initial={value || inherited} onChoose={choose} onCancel={close} />
        : <>
          <div className="tag-presets" role="group" aria-label="预设颜色">{palette.map(([name, color]) => option(name, color))}</div>
          <div className="tag-colors-extra">
            {inherited && option('跟随默认', '')}
            <button type="button" className="tag-color-option" onClick={() => setMode('custom')}><Pipette />自定义颜色</button>
          </div>
        </>}
    </div>}
  </div>
}
