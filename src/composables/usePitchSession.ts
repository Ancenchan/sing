import { computed, onUnmounted, ref } from 'vue'
import { detectPitch } from '../audio/pitchDetector'
import { getSharedContext } from '../audio/tonePlayer'
import { midiToFrequency, midiToNoteName } from '../audio/notes'

export interface PitchSample {
  time: number
  midi: number | null
}

export type SessionState = 'idle' | 'requesting' | 'recording' | 'stopped' | 'error'

interface AudioSource {
  sampleRate: number
  fill(target: Float32Array, nowSeconds: number): void
  close(): void | Promise<void>
}

const BUFFER_SIZE = 2048
const DETECT_INTERVAL_MS = 33
// 连续约 0.3 秒（9 帧）检测失败才断线，短促换气/换声不断开曲线
const MAX_INVALID_FRAMES = 9
const WINDOW_SECONDS = 15 // 与图表一致的滚动窗口时长
const MAX_SAMPLES = 1200

async function createMicSource(): Promise<AudioSource> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('UNSUPPORTED')
  }
  // 关闭回声消除与降噪：这两项会强制系统进入语音/通话音频会话，把同页其它
  // AudioContext 的播放（钢琴参考音）duck 压低，且会削弱清唱基频、不利于音高检测。
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false },
  })
  // 复用钢琴播放的同一个 AudioContext。此前录音每次 new 一个独立上下文并 close，
  // 移动端反复「练声→录音→练声」会残留录音态音频会话，导致之后钢琴声变小。
  const ctx = getSharedContext()
  await ctx.resume()
  const analyser = ctx.createAnalyser()
  analyser.fftSize = BUFFER_SIZE
  const micInput = ctx.createMediaStreamSource(stream)
  micInput.connect(analyser)
  return {
    sampleRate: ctx.sampleRate,
    fill(target) {
      analyser.getFloatTimeDomainData(target)
    },
    close() {
      // 麦克风只连到 analyser（无耳返），断开即可；共享 ctx 不能关闭，
      // 否则下一次练声的钢琴播放会因上下文已关闭而失声。
      micInput.disconnect()
      analyser.disconnect()
      stream.getTracks().forEach((t) => t.stop())
    },
  }
}

export function usePitchSession() {
  const state = ref<SessionState>('idle')
  const errorMessage = ref('')
  const isDemo = ref(false)
  const currentFrequency = ref(0)
  const currentMidi = ref<number | null>(null)
  const durationSec = ref(0)
  const minMidi = ref<number | null>(null)
  const maxMidi = ref<number | null>(null)
  /** 滚动采样，midi 为 null 表示静音断点；普通数组 + 版本号驱动图表重绘 */
  const samples: PitchSample[] = []
  const sampleVersion = ref(0)

  let source: AudioSource | null = null
  let buffer = new Float32Array(BUFFER_SIZE)
  let rafId = 0
  let startTimestamp = 0
  let lastDetect = 0
  let invalidFrames = 0
  let recentMidis: number[] = []

  const isRecording = computed(() => state.value === 'recording')
  const rangeLabel = computed(() =>
    minMidi.value === null || maxMidi.value === null
      ? '--'
      : `${midiToNoteName(minMidi.value)} - ${midiToNoteName(maxMidi.value)}`,
  )
  const statusText = computed(() => {
    switch (state.value) {
      case 'requesting':
        return '正在请求麦克风权限…'
      case 'recording':
        return '录音中'
      case 'stopped':
        return '录音完成'
      case 'error':
        return '出错了'
      default:
        return '点击按钮开始录音'
    }
  })

  function pushSample(sample: PitchSample) {
    samples.push(sample)
    // 滚动窗口：超量后裁剪掉窗口之前的旧数据，避免无限增长
    if (samples.length > MAX_SAMPLES) {
      const cutoff = sample.time - (WINDOW_SECONDS + 5)
      const idx = samples.findIndex((p) => p.time >= cutoff)
      if (idx > 0) samples.splice(0, idx)
    }
    sampleVersion.value++
  }

  function tick(now: number) {
    if (state.value !== 'recording' || !source) return
    rafId = requestAnimationFrame(tick)
    const elapsed = (now - startTimestamp) / 1000
    durationSec.value = elapsed
    if (now - lastDetect < DETECT_INTERVAL_MS) return
    lastDetect = now

    source.fill(buffer, elapsed)
    const result = detectPitch(buffer, source.sampleRate)
    if (result) {
      invalidFrames = 0
      // 最近 3 个有效值取中位数，抑制单帧抖动
      recentMidis.push(result.midi)
      if (recentMidis.length > 3) recentMidis.shift()
      const sorted = [...recentMidis].sort((a, b) => a - b)
      const midi = sorted[Math.floor(sorted.length / 2)]
      currentMidi.value = midi
      currentFrequency.value = midiToFrequency(midi)
      if (minMidi.value === null || midi < minMidi.value) minMidi.value = midi
      if (maxMidi.value === null || midi > maxMidi.value) maxMidi.value = midi
      pushSample({ time: elapsed, midi })
    } else {
      invalidFrames++
      // 单帧失败保持读数不追加点；连续约 0.3 秒无效才断线，保证曲线连续
      if (invalidFrames >= MAX_INVALID_FRAMES) {
        currentMidi.value = null
        currentFrequency.value = 0
        recentMidis = []
        pushSample({ time: elapsed, midi: null })
      }
    }
  }

  async function start() {
    if (state.value === 'requesting' || state.value === 'recording') return
    releaseSource()
    clearData()
    errorMessage.value = ''
    state.value = 'requesting'
    try {
      if (import.meta.env.DEV && new URLSearchParams(location.search).get('demo') === '1') {
        const { createDemoSource } = await import('../audio/demoSource')
        isDemo.value = true
        source = createDemoSource()
      } else {
        isDemo.value = false
        source = await createMicSource()
      }
    } catch (err) {
      state.value = 'error'
      const name = err instanceof DOMException ? err.name : ''
      if (name === 'NotAllowedError') {
        errorMessage.value = '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试'
      } else if (name === 'NotFoundError') {
        errorMessage.value = '未检测到麦克风设备'
      } else {
        errorMessage.value = '无法访问麦克风，请通过 localhost 或 HTTPS 打开页面'
      }
      return
    }
    startTimestamp = performance.now()
    lastDetect = 0
    invalidFrames = 0
    recentMidis = []
    state.value = 'recording'
    rafId = requestAnimationFrame(tick)
  }

  function stop() {
    if (state.value !== 'recording') return
    releaseSource()
    currentMidi.value = null
    currentFrequency.value = 0
    state.value = 'stopped'
  }

  function reset() {
    releaseSource()
    clearData()
    errorMessage.value = ''
    state.value = 'idle'
  }

  function toggle() {
    if (state.value === 'recording') stop()
    else void start()
  }

  function releaseSource() {
    cancelAnimationFrame(rafId)
    if (source) {
      void source.close()
      source = null
    }
  }

  function clearData() {
    samples.length = 0
    sampleVersion.value++
    durationSec.value = 0
    minMidi.value = null
    maxMidi.value = null
    currentMidi.value = null
    currentFrequency.value = 0
  }

  onUnmounted(reset)

  return {
    state,
    errorMessage,
    isDemo,
    currentFrequency,
    currentMidi,
    durationSec,
    minMidi,
    maxMidi,
    samples,
    sampleVersion,
    isRecording,
    rangeLabel,
    statusText,
    start,
    stop,
    reset,
    toggle,
  }
}
