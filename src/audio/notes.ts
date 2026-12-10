export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

export const SCALE_MIN_MIDI = 40 // E2
export const SCALE_MAX_MIDI = 84 // C6

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

export function frequencyToMidi(frequency: number): number {
  return 69 + 12 * Math.log2(frequency / 440)
}

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi)
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12]
  const octave = Math.floor(rounded / 12) - 1
  return `${name}${octave}`
}

export function midiToCents(midi: number): number {
  return Math.round((midi - Math.round(midi)) * 100)
}

/** 图表纵轴：MIDI → 距顶部百分比（0~100），高音在上 */
export function yPercentForMidi(midi: number): number {
  return ((SCALE_MAX_MIDI - midi) / (SCALE_MAX_MIDI - SCALE_MIN_MIDI)) * 100
}

function isNatural(midi: number): boolean {
  return [0, 2, 4, 5, 7, 9, 11].includes(midi % 12)
}

/**
 * 按容器高度抽稀刻度标签：优先自然音，保证最小垂直间距；
 * forced（当前音/极值音）强制显示，与过密的自然音标签替换而非重叠。
 */
export function visibleScaleMidis(heightPx: number, forced: number[] = []): number[] {
  const minGapPercent = Math.min((26 / Math.max(heightPx, 1)) * 100, 100)
  const result: number[] = []
  let lastY = -Infinity
  for (let m = SCALE_MAX_MIDI; m >= SCALE_MIN_MIDI; m--) {
    if (!isNatural(m)) continue
    const y = yPercentForMidi(m)
    if (y - lastY >= minGapPercent) {
      result.push(m)
      lastY = y
    }
  }
  for (const f of forced) {
    const r = Math.round(f)
    if (r < SCALE_MIN_MIDI || r > SCALE_MAX_MIDI || result.includes(r)) continue
    const y = yPercentForMidi(r)
    for (let i = result.length - 1; i >= 0; i--) {
      if (Math.abs(yPercentForMidi(result[i]) - y) < minGapPercent * 0.7) {
        result.splice(i, 1)
      }
    }
    result.push(r)
  }
  return result.sort((a, b) => b - a)
}
