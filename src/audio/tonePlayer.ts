import { ARPEGGIO_INTERVALS, midiToFrequency } from './notes'

let ctx: AudioContext | null = null
// 钢琴声部共用的总线限幅器：只在多音叠加接近削波时压缩，常态几乎不介入
let masterBus: DynamicsCompressorNode | null = null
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

// 钢琴加法合成参数：基频 + 2~6 次泛音。
// 中高频泛音（2~5 次）幅度较原先提高：手机小喇叭对 200~400Hz 的基频辐射很弱，
// 能量集中在低频时主观响度偏低；抬高泛音比重能让声音更亮、外放更清晰。
const PARTIALS: Partial[] = [
  { ratio: 1, amp: 0.72, decay: 3.0 },
  { ratio: 2, amp: 0.58, decay: 2.4 },
  { ratio: 3, amp: 0.42, decay: 1.8 },
  { ratio: 4, amp: 0.28, decay: 1.4 },
  { ratio: 5, amp: 0.16, decay: 1.0 },
  { ratio: 6, amp: 0.08, decay: 0.8 },
]

const MASTER_PEAK = 0.55 // 单声部峰值增益；单音峰值约 -1dBFS，叠加削波交由总线限幅器处理
const HOLD_RATIO = 0.45 // 起音后保持峰值的时长比例，之后线性衰减（保持更久，尾音更饱满）
const ATTACK = 0.005 // 击弦起音
const FILTER_START = 7000
const FILTER_END = 2400 // 尾音低通终点抬高：900Hz 会把泛音砍光只剩闷基频，外放听感偏小

/**
 * 首次点击时创建并解锁音频上下文。
 * iOS 必须在用户手势内真正播放一个静音缓冲，否则后续振荡器无声。
 */
function ensureContext(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext()
    // 接近 brickwall 的限幅器：单音峰值约 -1dBFS 完全不受影响，
    // 仅当相邻音重叠逼近 0dBFS 时把峰值压住，避免削波破音
    masterBus = ctx.createDynamicsCompressor()
    masterBus.threshold.value = -0.5
    masterBus.knee.value = 0
    masterBus.ratio.value = 20
    masterBus.attack.value = 0.001
    masterBus.release.value = 0.08
    masterBus.connect(ctx.destination)
    const silentBuffer = ctx.createBuffer(1, 1, ctx.sampleRate)
    const unlock = ctx.createBufferSource()
    unlock.buffer = silentBuffer
    unlock.connect(ctx.destination)
    unlock.start(0)
  }
  // iOS 切后台后可能是非标准的 interrupted 状态，不能只判断 suspended
  if (ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {})
  return ctx
}

/**
 * 供录音等其它音频功能复用同一个 AudioContext。
 * 多个 AudioContext 并存会触发移动端系统的音频会话切换，把钢琴参考音 duck 压低，
 * 因此全应用共用这一份上下文。
 */
export function getSharedContext(): AudioContext {
  return ensureContext()
}

/**
 * 恢复被系统挂起的共享上下文。切屏 / 切后台 / 音频会话中断会让 AudioContext 进入
 * suspended（iOS 上还可能是 interrupted），而 resume 只有在用户手势同步栈内或页面
 * 重新可见时才可靠；若等到 await getUserMedia 之后再调用会脱离手势而静默失败，
 * 表现为「第二次录音收不到声音」。
 */
export function resumeSharedContext(): Promise<void> {
  const audioCtx = ensureContext()
  if (audioCtx.state === 'running') return Promise.resolve()
  return audioCtx.resume().then(() => undefined)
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
 * 调度一个钢琴音：加法合成多泛音 + 快速起音 + 保持后线性衰减 + 低通滤波随时间收窄。
 * startAt 为 AudioContext 时间轴上的绝对开始时间，duration 为衰减尾长。
 */
function schedulePianoNote(midi: number, startAt: number, duration: number) {
  const audioCtx = ctx!
  const baseFreq = midiToFrequency(midi)

  const master = audioCtx.createGain()
  master.gain.setValueAtTime(0.0001, startAt)
  master.gain.exponentialRampToValueAtTime(MASTER_PEAK, startAt + ATTACK)
  // 保持一段峰值再线性衰减：全程指数衰减会让音头之后几乎无声，手机上听着偏小
  master.gain.setValueAtTime(MASTER_PEAK, startAt + duration * HOLD_RATIO)
  master.gain.linearRampToValueAtTime(0.0001, startAt + duration)

  const filter = audioCtx.createBiquadFilter()
  filter.type = 'lowpass'
  filter.Q.value = 0.6
  filter.frequency.setValueAtTime(FILTER_START, startAt)
  filter.frequency.exponentialRampToValueAtTime(FILTER_END, startAt + duration)

  master.connect(filter)
  filter.connect(masterBus!)

  const oscillators: OscillatorNode[] = []
  for (const p of PARTIALS) {
    const osc = audioCtx.createOscillator()
    const gain = audioCtx.createGain()
    osc.type = 'sine'
    osc.frequency.value = baseFreq * p.ratio
    // 该泛音的包络：起音对齐、保持一段后线性衰减；高次泛音 tail 更短，保留音色层次
    const tailEnd = startAt + Math.min(duration + 0.05, Math.max(p.decay, duration * 0.6))
    gain.gain.setValueAtTime(0.0001, startAt)
    gain.gain.exponentialRampToValueAtTime(p.amp, startAt + ATTACK)
    gain.gain.setValueAtTime(p.amp, startAt + (tailEnd - startAt) * HOLD_RATIO)
    gain.gain.linearRampToValueAtTime(0.0001, tailEnd)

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

export interface ArpCallbacks {
  /** 每组（一个根音的 1358531）开始时回调，用于展示该组练声音高 */
  onGroup?: (root: number, groupIndex: number) => void
  /** 每个音开始时回调，用于刻度高亮与当前音标记 */
  onNote?: (midi: number) => void
  /** 进入组间休息时回调（非最后一组），用于展示休息提示 */
  onRest?: (nextRoot: number, groupIndex: number) => void
  /** 休息中段根音提示音（"噔"）响起时回调，用于刻度高亮 */
  onCue?: (nextRoot: number, groupIndex: number) => void
  /** 整个序列结束时回调 */
  onEnd?: (id: number) => void
}

/**
 * 按根音序列逐遍播放指定音阶。
 * rootMidis：根音列表（由 buildRootSequence 按大调音阶音级递进生成），每个根音弹一遍音阶。
 * intervals：音阶相对根音的半音偏移，默认 1358531 琶音；可传自定义练声音阶。
 * 每音 NOTE_INTERVAL 秒；组间衔接（最后一组后不休息）：
 * 最后一个音结束后静默 1 秒 → 弹下一组根音（"噔"）预告新调
 * → 再静默 1.5 秒 → 进入下一组。
 * 所有 UI 状态由这些回调驱动，保持与音频调度同一时钟，避免脱节。
 * 返回播放编号，可被 stopPlayback 中途停止。
 */
export function playArpeggioSequence(
  rootMidis: number[],
  cb: ArpCallbacks,
  intervals: readonly number[] = ARPEGGIO_INTERVALS,
): number {
  const audioCtx = ensureContext()
  const id = ++playCounter
  stopPlayback()

  const NOTE_INTERVAL = 0.7 // 每音间隔（秒）
  const NOTE_DURATION = 1.1 // 每个音的衰减尾长，允许自然延音重叠
  const REST_BEFORE_CUE = 1.0 // 组内最后一个音结束后，静默 1 秒
  const REST_AFTER_CUE = 1.5 // 根音提示后再静默 1.5 秒，进入下一组
  const CUE_DURATION = 0.7 // 根音提示"噔"的衰减尾长，正好在下一组开始前收尾
  const START_DELAY = 0.06
  const baseNow = audioCtx.currentTime

  let groupStart = baseNow + START_DELAY
  rootMidis.forEach((root, groupIndex) => {
    // 组开始回调：展示该组根音与练声音高
    pushTimer(window.setTimeout(() => cb.onGroup?.(root, groupIndex), (groupStart - baseNow) * 1000))

    intervals.forEach((offset, noteIndex) => {
      const midi = root + offset
      const startAt = groupStart + noteIndex * NOTE_INTERVAL
      schedulePianoNote(midi, startAt, NOTE_DURATION)
      pushTimer(window.setTimeout(() => cb.onNote?.(midi), (startAt - baseNow) * 1000))
    })

    const groupEnd = groupStart + intervals.length * NOTE_INTERVAL
    const isLast = groupIndex === rootMidis.length - 1
    if (!isLast) {
      const nextRoot = rootMidis[groupIndex + 1]
      // 组间衔接：静默 1 秒 → 下一组根音"噔" → 再静默 1.5 秒 → 下一组
      const cueAt = groupEnd + REST_BEFORE_CUE
      pushTimer(window.setTimeout(() => cb.onRest?.(nextRoot, groupIndex), (groupEnd - baseNow) * 1000))
      schedulePianoNote(nextRoot, cueAt, CUE_DURATION)
      pushTimer(window.setTimeout(() => cb.onCue?.(nextRoot, groupIndex), (cueAt - baseNow) * 1000))
      groupStart = cueAt + REST_AFTER_CUE
    } else {
      groupStart = groupEnd
    }
  })

  const totalMs = (groupStart - baseNow) * 1000 + 120
  pushTimer(window.setTimeout(() => cb.onEnd?.(id), totalMs))
  return id
}
