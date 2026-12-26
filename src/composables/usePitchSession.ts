import { computed, onUnmounted, ref } from 'vue'
import { detectPitch } from '../audio/pitchDetector'
import { getSharedContext, resumeSharedContext } from '../audio/tonePlayer'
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
  /** 导出本次录音为 WAV Blob；不支持录制的音源（如 demo）返回 null */
  exportWav(): Blob | null
  /** 录音过程中若共享上下文被系统挂起，尝试恢复；返回是否处于 running */
  isRunning(): boolean
}

/** 把分块采集到的单声道 Float32 PCM 编码成 16-bit WAV。 */
function encodeWav(chunks: Float32Array[], sampleRate: number): Blob {
  const totalSamples = chunks.reduce((n, c) => n + c.length, 0)
  const dataBytes = totalSamples * 2 // 16-bit mono
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk 长度
  view.setUint16(20, 1, true) // PCM 格式
  view.setUint16(22, 1, true) // 单声道
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // 字节率 = sampleRate * blockAlign
  view.setUint16(32, 2, true) // blockAlign = 16bit * 1ch / 8
  view.setUint16(34, 16, true) // 位深
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)
  let offset = 44
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]))
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      offset += 2
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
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
  await resumeSharedContext()
  const analyser = ctx.createAnalyser()
  analyser.fftSize = BUFFER_SIZE
  const micInput = ctx.createMediaStreamSource(stream)
  micInput.connect(analyser)

  // 连续采集 PCM 用于导出：ScriptProcessor 不连到 destination，避免把麦克风声音
  // 再次送到扬声器产生回声；它的 onaudioprocess 只负责把输入采样存下来。
  const recorder = ctx.createScriptProcessor(BUFFER_SIZE, 1, 1)
  const recordedChunks: Float32Array[] = []
  recorder.onaudioprocess = (e) => {
    recordedChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))
  }
  micInput.connect(recorder)
  // ScriptProcessor 需要连到某个节点才会被驱动；接到一个零增益节点再进 destination。
  const silentSink = ctx.createGain()
  silentSink.gain.value = 0
  recorder.connect(silentSink)
  silentSink.connect(ctx.destination)

  return {
    sampleRate: ctx.sampleRate,
    fill(target) {
      analyser.getFloatTimeDomainData(target)
    },
    close() {
      // 断开所有节点并停轨；共享 ctx 不能关闭，否则下次练声的钢琴播放会失声。
      micInput.disconnect()
      analyser.disconnect()
      recorder.disconnect()
      silentSink.disconnect()
      recorder.onaudioprocess = null
      stream.getTracks().forEach((t) => t.stop())
    },
    exportWav() {
      if (recordedChunks.length === 0) return null
      return encodeWav(recordedChunks, ctx.sampleRate)
    },
    isRunning() {
      return ctx.state === 'running'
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
  /** 最近一次录音导出的 WAV，停止录音时生成，供 UI 下载 */
  const wavBlob = ref<Blob | null>(null)
  const wavVersion = ref(0)
  /** 滚动采样，midi 为 null 表示静音断点；普通数组 + 版本号驱动图表重绘 */
  const samples: PitchSample[] = []
  const sampleVersion = ref(0)

  let source: AudioSource | null = null
  let buffer = new Float32Array(BUFFER_SIZE)
  let rafId = 0
  let startTimestamp = 0
  let lastDetect = 0
  let lastResumeAttempt = 0
  let invalidFrames = 0
  let recentMidis: number[] = []
  /** 录音中共享上下文被系统挂起时的提示，避免「在录音却识别不到」的静默状态 */
  const audioSuspended = ref(false)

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
        return audioSuspended.value ? '音频被系统暂停，点一下页面恢复' : '录音中'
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

    // 录音中切屏/来电等会让共享上下文再次挂起，这里周期性尝试恢复并给提示
    if (!source.isRunning()) {
      audioSuspended.value = true
      if (now - lastResumeAttempt > 1000) {
        lastResumeAttempt = now
        void resumeSharedContext().catch(() => {})
      }
      return
    }
    if (audioSuspended.value) audioSuspended.value = false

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
    // 必须在用户点击的同步手势栈内发起 resume：切屏/切后台后共享 AudioContext 被系统
    // 挂起，若等到 await getUserMedia 之后再恢复，移动浏览器会脱离手势而静默失败，
    // 导致第二次录音时 analyser 不再产出数据、识别不到声音。
    const isDemoMode = import.meta.env.DEV && new URLSearchParams(location.search).get('demo') === '1'
    if (!isDemoMode) void resumeSharedContext().catch(() => {})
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
    lastResumeAttempt = 0
    invalidFrames = 0
    recentMidis = []
    audioSuspended.value = false
    state.value = 'recording'
    rafId = requestAnimationFrame(tick)
  }

  function stop() {
    if (state.value !== 'recording') return
    // 必须在 releaseSource 关闭音源之前导出，否则采集到的 PCM 会被释放。
    const blob = source?.exportWav() ?? null
    wavBlob.value = blob
    wavVersion.value++
    releaseSource()
    currentMidi.value = null
    currentFrequency.value = 0
    audioSuspended.value = false
    state.value = 'stopped'
  }

  /** 触发浏览器下载最近一次录音的 WAV 文件；无录音时什么也不做。 */
  function downloadWav() {
    const blob = wavBlob.value
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')
    a.download = `sing-${ts}.wav`
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 延迟回收，确保下载已开始读取 blob
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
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
    wavBlob.value = null
    wavVersion.value++
  }

  // 切屏/切后台回到前台时尝试恢复共享上下文；虽不一定在手势栈内，但对多数浏览器有效，
  // 真正可靠的恢复仍由用户点击触发的 start() / 页面点击手势完成。
  function onPageVisible() {
    if (document.visibilityState === 'visible') void resumeSharedContext().catch(() => {})
  }
  document.addEventListener('visibilitychange', onPageVisible)
  window.addEventListener('focus', onPageVisible)

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', onPageVisible)
    window.removeEventListener('focus', onPageVisible)
    reset()
  })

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
    wavBlob,
    wavVersion,
    isRecording,
    rangeLabel,
    statusText,
    start,
    stop,
    reset,
    toggle,
    downloadWav,
  }
}
