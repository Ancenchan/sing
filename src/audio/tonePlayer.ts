import { ARPEGGIO_INTERVALS, midiToFrequency } from './notes'

let ctx: AudioContext | null = null
let playCounter = 0

// 当前所有正在发声的钢琴声部（单音 / 琶音序列里的每个音都是一个声部）
let activeVoices: PianoVoice[] = []
// 与播放对齐的 UI/结束回调定时器，停止时一并清除
let activeTimers: number[] = []

interface Partial {
  ratio: number
  amp: number
  decay: number // 该泛音的自然衰减时长（秒），高次泛音衰减更快
}

interface PianoVoice {
  master: GainNode
  filter: BiquadFilterNode
  oscillators: OscillatorNode[]
}

// 钢琴加法合成参数：基频 + 2~6 次泛音，幅度递减、衰减递快
const PARTIALS: Partial[] = [
  { ratio: 1, amp: 1.0, decay: 3.0 },
  { ratio: 2, amp: 0.5, decay: 2.0 },
  { ratio: 3, amp: 0.25, decay: 1.4 },
  { ratio: 4, amp: 0.15, decay: 1.0 },
  { ratio: 5, amp: 0.08, decay: 0.7 },
  { ratio: 6, amp: 0.05, decay: 0.5 },
]

const MASTER_PEAK = 0.35 // 总增益，避免多泛音叠加削波
const ATTACK = 0.005 // 击弦起音
const FILTER_START = 7000
const FILTER_END = 900

/**
 * 首次点击时创建并解锁音频上下文。
 * iOS 必须在用户手势内真正播放一个静音缓冲，否则后续振荡器无声。
 */
function ensureContext(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext()
    const silentBuffer = ctx.createBuffer(1, 1, ctx.sampleRate)
    const unlock = ctx.createBufferSource()
    unlock.buffer = silentBuffer
    unlock.connect(ctx.destination)
    unlock.start(0)
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

/** 停止当前所有发声（单音 / 琶音序列），并取消挂起的回调定时器。 */
export function stopPlayback() {
  const audioCtx = ctx
  if (!audioCtx) return
  const now = audioCtx.currentTime
  for (const voice of activeVoices) {
    voice.master.gain.cancelScheduledValues(now)
    voice.master.gain.setTargetAtTime(0.0001, now, 0.008)
    for (const osc of voice.oscillators) {
      try {
        osc.stop(now + 0.05)
      } catch {
        /* 已停止的节点忽略 */
      }
    }
  }
  activeVoices = []
  for (const t of activeTimers) clearTimeout(t)
  activeTimers = []
}

function pushTimer(handle: number) {
  activeTimers.push(handle)
}

/**
 * 调度一个钢琴音：加法合成多泛音 + 快速起音 + 指数衰减 + 低通滤波随时间收窄。
 * startAt 为 AudioContext 时间轴上的绝对开始时间，duration 为衰减尾长。
 */
function schedulePianoNote(midi: number, startAt: number, duration: number) {
  const audioCtx = ctx!
  const baseFreq = midiToFrequency(midi)

  const master = audioCtx.createGain()
  master.gain.setValueAtTime(0.0001, startAt)
  master.gain.exponentialRampToValueAtTime(MASTER_PEAK, startAt + ATTACK)
  master.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)

  const filter = audioCtx.createBiquadFilter()
  filter.type = 'lowpass'
  filter.Q.value = 0.6
  filter.frequency.setValueAtTime(FILTER_START, startAt)
  filter.frequency.exponentialRampToValueAtTime(FILTER_END, startAt + duration)

  master.connect(filter)
  filter.connect(audioCtx.destination)

  const oscillators: OscillatorNode[] = []
  for (const p of PARTIALS) {
    const osc = audioCtx.createOscillator()
    const gain = audioCtx.createGain()
    osc.type = 'sine'
    osc.frequency.value = baseFreq * p.ratio
    // 该泛音的包络：起音对齐，之后按自己的速率衰减
    gain.gain.setValueAtTime(0.0001, startAt)
    gain.gain.exponentialRampToValueAtTime(p.amp, startAt + ATTACK)
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + Math.max(p.decay, duration * 0.6))

    osc.connect(gain)
    gain.connect(master)
    osc.start(startAt)
    osc.stop(startAt + duration + 0.05)
    oscillators.push(osc)
  }

  const voice: PianoVoice = { master, filter, oscillators }
  activeVoices.push(voice)
  // 声部自然结束后从活动列表移除（最晚的振荡器触发）
  oscillators[oscillators.length - 1].onended = () => {
    activeVoices = activeVoices.filter((v) => v !== voice)
  }
}

/**
 * 播放指定 MIDI 的钢琴标准音（约 1.3 秒）。
 * 单声部最新优先：新播放会停止旧音；onEnd 回调携带播放编号，
 * 调用方据此忽略被打断的旧音结束事件。
 */
export function playNote(midi: number, onEnd: (id: number) => void): number {
  const audioCtx = ensureContext()
  const id = ++playCounter
  stopPlayback()

  const baseNow = audioCtx.currentTime
  const startAt = baseNow + 0.02
  schedulePianoNote(midi, startAt, 1.3)
  pushTimer(window.setTimeout(() => onEnd(id), (startAt - baseNow + 1.3) * 1000))
  return id
}

/**
 * 按根音序列逐遍播放 1358531 琶音。
 * rootMidis：从起点到终点的半音根音列表，每个根音弹一遍 [1,3,5,8,5,3,1]。
 * 每音 0.5 秒，连续进行。onNote 在每个音开始时回调（用于刻度高亮），
 * onEnd 在整个序列结束时回调。返回播放编号，可被 stopPlayback 中途停止。
 */
export function playArpeggioSequence(
  rootMidis: number[],
  onNote: (midi: number) => void,
  onEnd: (id: number) => void,
): number {
  const audioCtx = ensureContext()
  const id = ++playCounter
  stopPlayback()

  const NOTE_INTERVAL = 0.5 // 每音间隔（秒）
  const NOTE_DURATION = 0.95 // 每个音的衰减尾长
  const START_DELAY = 0.06
  const baseNow = audioCtx.currentTime
  const t0 = baseNow + START_DELAY

  let noteIndex = 0
  for (const root of rootMidis) {
    for (const offset of ARPEGGIO_INTERVALS) {
      const midi = root + offset
      const startAt = t0 + noteIndex * NOTE_INTERVAL
      schedulePianoNote(midi, startAt, NOTE_DURATION)
      const delayMs = (startAt - baseNow) * 1000
      pushTimer(window.setTimeout(() => onNote(midi), delayMs))
      noteIndex++
    }
  }

  const totalMs = (t0 - baseNow + noteIndex * NOTE_INTERVAL) * 1000 + 80
  pushTimer(window.setTimeout(() => onEnd(id), totalMs))
  return id
}
