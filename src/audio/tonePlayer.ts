import { midiToFrequency } from './notes'

let ctx: AudioContext | null = null
let playCounter = 0
let currentNodes: { osc: OscillatorNode; gain: GainNode } | null = null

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

/**
 * 播放指定 MIDI 的标准音（triangle，约 1 秒，带淡入淡出包络）。
 * 同步调度，不等待 resume()，避免手势上下文失效导致无声。
 * 单声部最新优先：新点击将旧音快速淡出；onEnd 回调携带播放编号，
 * 调用方据此忽略旧音结束事件。
 */
export function playNote(midi: number, onEnd: (id: number) => void): number {
  const audioCtx = ensureContext()
  const id = ++playCounter

  if (currentNodes) {
    const { osc, gain } = currentNodes
    const now = audioCtx.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setTargetAtTime(0.0001, now, 0.008)
    osc.stop(now + 0.05)
    currentNodes = null
  }

  const osc = audioCtx.createOscillator()
  const gain = audioCtx.createGain()
  osc.type = 'triangle'
  osc.frequency.value = midiToFrequency(midi)

  const START_DELAY = 0.01
  const ATTACK = 0.015
  const HOLD = 0.9
  const RELEASE = 0.18
  const PEAK = 0.3

  const startAt = audioCtx.currentTime + START_DELAY
  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.exponentialRampToValueAtTime(PEAK, startAt + ATTACK)
  gain.gain.setValueAtTime(PEAK, startAt + HOLD)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + HOLD + RELEASE)

  osc.connect(gain)
  gain.connect(audioCtx.destination)
  osc.start(startAt)
  osc.stop(startAt + HOLD + RELEASE + 0.02)
  currentNodes = { osc, gain }
  osc.onended = () => {
    if (playCounter === id) currentNodes = null
    onEnd(id)
  }
  return id
}
