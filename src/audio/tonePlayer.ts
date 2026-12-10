import { midiToFrequency } from './notes'

let ctx: AudioContext | null = null
let playCounter = 0
let currentNodes: { osc: OscillatorNode; gain: GainNode } | null = null

/**
 * 播放指定 MIDI 的标准音（sine，约 1 秒，带淡入淡出包络）。
 * 单声部最新优先：新点击将旧音快速淡出；onEnd 回调携带播放编号，
 * 调用方据此忽略旧音结束事件。
 */
export async function playNote(midi: number, onEnd: (id: number) => void): Promise<number> {
  if (!ctx) ctx = new AudioContext()
  await ctx.resume()
  const audioCtx = ctx

  if (currentNodes) {
    const { osc, gain } = currentNodes
    const t = audioCtx.currentTime
    gain.gain.cancelScheduledValues(t)
    gain.gain.setTargetAtTime(0.0001, t, 0.008)
    osc.stop(t + 0.05)
    currentNodes = null
  }

  const id = ++playCounter
  const osc = audioCtx.createOscillator()
  const gain = audioCtx.createGain()
  osc.type = 'sine'
  osc.frequency.value = midiToFrequency(midi)

  const t = audioCtx.currentTime
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(0.15, t + 0.012)
  gain.gain.setValueAtTime(0.15, t + 0.85)
  gain.gain.linearRampToValueAtTime(0.0001, t + 1.0)

  osc.connect(gain)
  gain.connect(audioCtx.destination)
  osc.start(t)
  osc.stop(t + 1.02)
  currentNodes = { osc, gain }
  osc.onended = () => {
    if (playCounter === id) currentNodes = null
    onEnd(id)
  }
  return id
}
