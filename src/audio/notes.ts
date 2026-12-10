export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

export const SCALE_MIN_MIDI = 40 // E2
export const SCALE_MAX_MIDI = 84 // C6

/** 刻度行高（px），需与 styles.css 中 .note-label 的高度一致 */
export const SCALE_ROW_HEIGHT = 22

/** 全部半音，从高到低（C6 → E2），共 45 个，每个音都展示且可点击 */
export const SCALE_MIDIS: number[] = []
for (let m = SCALE_MAX_MIDI; m >= SCALE_MIN_MIDI; m--) SCALE_MIDIS.push(m)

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

/** 是否为升降音（黑键），用于刻度视觉分层 */
export function isAccidental(midi: number): boolean {
  return [1, 3, 6, 8, 10].includes(midi % 12)
}

/** 图表纵轴：MIDI → 行带中心 y 像素，支持连续值平滑映射，高音在上 */
export function yPixelsForMidi(midi: number): number {
  return (SCALE_MAX_MIDI - midi + 0.5) * SCALE_ROW_HEIGHT
}
