export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

export const SCALE_MIN_MIDI = 40 // E2
export const SCALE_MAX_MIDI = 96 // C7（约 2093 Hz），覆盖假声/高音区

/** 刻度行高（px），需与 styles.css 中 .note-label 的高度一致 */
export const SCALE_ROW_HEIGHT = 24

const NATURAL_PITCH_CLASSES = [0, 2, 4, 5, 7, 9, 11]

export function isNaturalMidi(midi: number): boolean {
  return NATURAL_PITCH_CLASSES.includes(((midi % 12) + 12) % 12)
}

/** 刻度只展示全音，从高到低（C7 → E2） */
export const SCALE_NATURAL_MIDIS: number[] = []
for (let m = SCALE_MAX_MIDI; m >= SCALE_MIN_MIDI; m--) {
  if (isNaturalMidi(m)) SCALE_NATURAL_MIDIS.push(m)
}

export const SCALE_ROW_COUNT = SCALE_NATURAL_MIDIS.length

const naturalRowIndex = new Map<number, number>()
SCALE_NATURAL_MIDIS.forEach((midi, index) => naturalRowIndex.set(midi, index))

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

export function frequencyToMidi(frequency: number): number {
  return 69 + 12 * Math.log2(frequency / 440)
}

/**
 * 音高识别的频率上限，由刻度上限派生并留一个半音余量，
 * 避免「刻度能显示、检测却到不了」的错配（此前上限卡在 1000 Hz 导致只能识别到 B5）。
 */
export const DETECT_MAX_FREQUENCY = midiToFrequency(SCALE_MAX_MIDI + 1)

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi)
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12]
  const octave = Math.floor(rounded / 12) - 1
  return `${name}${octave}`
}

/**
 * 连续音高 → 行位置（小数）：全音对齐刻度行，半音在相邻全音之间按半音距离插值，
 * 因此曲线位置与刻度始终一致，而刻度只显示全音。
 */
export function rowPositionForMidi(midi: number): number {
  const clamped = Math.min(SCALE_MAX_MIDI, Math.max(SCALE_MIN_MIDI, midi))
  let lower = Math.floor(clamped)
  while (lower > SCALE_MIN_MIDI && !isNaturalMidi(lower)) lower--
  const lowerIndex = naturalRowIndex.get(lower) ?? 0
  if (lower === clamped) return lowerIndex

  let upper = Math.ceil(clamped)
  while (upper < SCALE_MAX_MIDI && !isNaturalMidi(upper)) upper++
  if (upper === lower) return lowerIndex

  const fraction = (clamped - lower) / (upper - lower)
  return lowerIndex - fraction
}

/** 图表纵轴：MIDI → 行带中心 y 像素，高音在上 */
export function yPixelsForMidi(midi: number): number {
  return (rowPositionForMidi(midi) + 0.5) * SCALE_ROW_HEIGHT
}

/** 真假音练习：根音下拉可选范围 C3 → C6（含半音） */
export const PRACTICE_ROOT_MIN_MIDI = 48 // C3
export const PRACTICE_ROOT_MAX_MIDI = 84 // C6
export const PRACTICE_ROOT_MIDIS: number[] = []
for (let m = PRACTICE_ROOT_MIN_MIDI; m <= PRACTICE_ROOT_MAX_MIDI; m++) PRACTICE_ROOT_MIDIS.push(m)

/** 练习根音起止默认值：起 G3，止 E4 */
export const DEFAULT_ROOT_START = 55 // G3
export const DEFAULT_ROOT_END = 64 // E4

/** 生成从 start 到 end（含两端）的半音根音列表；若 start > end 则自动交换。 */
export function buildRootSequence(start: number, end: number): number[] {
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  const seq: number[] = []
  for (let m = lo; m <= hi; m++) seq.push(m)
  return seq
}

/** 1358531 琶音音程偏移（半音）：根音、大三度、纯五度、八度、纯五度、大三度、根音 */
export const ARPEGGIO_INTERVALS = [0, 4, 7, 12, 7, 4, 0] as const

