/**
 * 开发环境模拟音源（?demo=1）：24 秒循环的合成正弦脚本，
 * 包含滑音、固定音高与静音段，走与麦克风完全相同的 ACF 检测流程。
 */
const SAMPLE_RATE = 48000
const AMPLITUDE = 0.3
const LOOP_SECONDS = 24

const SCRIPT: { until: number; frequency: number | null }[] = [
  { until: 2, frequency: null },
  { until: 5, frequency: 220 }, // A3
  { until: 8, frequency: 261.63 }, // C4
  { until: 11, frequency: 329.63 }, // E4
  { until: 14, frequency: 440 }, // A4
  { until: 16, frequency: null },
  { until: 19, frequency: 392 }, // G4
  { until: 22, frequency: 185 }, // F#3
  { until: 24, frequency: 329.63 }, // E4
]

export function createDemoSource() {
  let phase = 0
  return {
    sampleRate: SAMPLE_RATE,
    fill(target: Float32Array, nowSeconds: number) {
      const t = nowSeconds % LOOP_SECONDS
      const seg = SCRIPT.find((s) => t < s.until) ?? SCRIPT[SCRIPT.length - 1]
      for (let i = 0; i < target.length; i++) {
        if (!seg.frequency) {
          target[i] = 0
          continue
        }
        // 轻微颤音模拟人声，相位累加保证连续
        const time = nowSeconds + i / SAMPLE_RATE
        const vibrato = 1 + 0.003 * Math.sin(2 * Math.PI * 5 * time)
        phase += (2 * Math.PI * seg.frequency * vibrato) / SAMPLE_RATE
        target[i] = AMPLITUDE * Math.sin(phase)
      }
      phase %= 2 * Math.PI
    },
    close() {},
    exportWav() {
      return null // 模拟音源没有真实录音可导出
    },
    isRunning() {
      return true
    },
  }
}
