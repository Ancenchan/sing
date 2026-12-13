import { ARPEGGIO_INTERVALS, midiToFrequency } from './notes'

let ctx: AudioContext | null = null
let playCounter = 0
// 当前所有正在发声或已调度的振荡器节点（单音或琶音序列）
let activeNodes: { osc: OscillatorNode; gain: GainNode }[] = []
// 与播放对齐的 UI/结束回调定时器，停止时一并清除
let activeTimers: number[] = []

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
  for (const { osc, gain } of activeNodes) {
    gain.gain.cancelScheduledValues(now)
    gain.gain.setTargetAtTime(0.0001, now, 0.008)
    osc.stop(now + 0.05)
  }
  activeNodes = []
  for (const t of activeTimers) clearTimeout(t)
  activeTimers = []
}

function pushTimer(handle: number) {
  activeTimers.push(handle)
}

/**
 * 调度一个单音：triangle 波形，带淡入淡出包络，返回节点引用。
 * startAt 为 AudioContext 时间轴上的绝对开始时间。
 */
function scheduleTone(midi: number, startAt: number, peak: number, hold: number) {
  const audioCtx = ctx!
  const osc = audioCtx.createOscillator()
  const gain = audioCtx.createGain()
  osc.type = 'triangle'
  osc.frequency.value = midiToFrequency(midi)

  const ATTACK = 0.015
  const RELEASE = 0.15
  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.exponentialRampToValueAtTime(peak, startAt + ATTACK)
  gain.gain.setValueAtTime(peak, startAt + hold)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + hold + RELEASE)

  osc.connect(gain)
  gain.connect(audioCtx.destination)
  osc.start(startAt)
  osc.stop(startAt + hold + RELEASE + 0.02)

  const node = { osc, gain }
  activeNodes.push(node)
  osc.onended = () => {
    activeNodes = activeNodes.filter((n) => n !== node)
  }
  return node
}

/**
 * 播放指定 MIDI 的标准音（约 1 秒）。
 * 单声部最新优先：新播放会停止旧音；onEnd 回调携带播放编号，
 * 调用方据此忽略被打断的旧音结束事件。
 */
export function playNote(midi: number, onEnd: (id: number) => void): number {
  const audioCtx = ensureContext()
  const id = ++playCounter
  stopPlayback()

  const startAt = audioCtx.currentTime + 0.01
  scheduleTone(midi, startAt, 0.3, 0.9)
  // 0.01 + 0.9 + 0.15 ≈ 1.06s 后触发结束回调
  pushTimer(window.setTimeout(() => onEnd(id), 1080))
  return id
}

/**
 * 播放 1358531 琶音序列（根音、大三度、纯五度、八度、纯五度、大三度、根音）。
 * 每音 0.5 秒，点一次播完整一遍。onNote 在每个音开始时回调（用于刻度高亮），
 * onEnd 在序列结束时回调。返回播放编号，可被 stopPlayback 中途停止。
 */
export function playArpeggio(
  rootMidi: number,
  onNote: (midi: number) => void,
  onEnd: (id: number) => void,
): number {
  const audioCtx = ensureContext()
  const id = ++playCounter
  stopPlayback()

  const NOTE_INTERVAL = 0.5 // 每音间隔（秒）
  const NOTE_HOLD = 0.42 // 每音保持时长，留 0.08s 间隔感
  const START_DELAY = 0.06
  const t0 = audioCtx.currentTime + START_DELAY

  ARPEGGIO_INTERVALS.forEach((offset, index) => {
    const midi = rootMidi + offset
    const startAt = t0 + index * NOTE_INTERVAL
    scheduleTone(midi, startAt, 0.3, NOTE_HOLD)
    // 与调度对齐的刻度高亮回调
    const delayMs = (START_DELAY + index * NOTE_INTERVAL) * 1000
    pushTimer(window.setTimeout(() => onNote(midi), delayMs))
  })

  const totalMs = (START_DELAY + ARPEGGIO_INTERVALS.length * NOTE_INTERVAL) * 1000 + 60
  pushTimer(window.setTimeout(() => onEnd(id), totalMs))
  return id
}
