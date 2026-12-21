<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { usePitchSession } from './composables/usePitchSession'
import {
  ARPEGGIO_INTERVALS,
  buildRootSequence,
  DEFAULT_ROOT_END,
  DEFAULT_ROOT_START,
  midiToNoteName,
  PRACTICE_ROOT_MIDIS,
  rowPositionForMidi,
  SCALE_ROW_COUNT,
  SCALE_ROW_HEIGHT,
} from './audio/notes'
import { playNote, playArpeggioSequence, stopPlayback } from './audio/tonePlayer'
import PitchChart from './components/PitchChart.vue'
import NoteScale from './components/NoteScale.vue'
import StatsBar from './components/StatsBar.vue'
import PracticeStrip from './components/PracticeStrip.vue'

const {
  state,
  errorMessage,
  isDemo,
  currentMidi,
  durationSec,
  minMidi,
  maxMidi,
  samples,
  sampleVersion,
  wavBlob,
  isRecording,
  statusText,
  reset,
  toggle,
  downloadWav,
} = usePitchSession()

const playingMidi = ref<number | null>(null)
const playError = ref('')
let activePlayId = 0

// 自定义练习条列表：任意一条播放时 stripPlaying 为真，用于与真假音练习/录音互斥；音高上报用于刻度高亮
const stripRef = ref<InstanceType<typeof PracticeStrip> | null>(null)
const stripPlaying = ref(false)

function stopStripIfRunning() {
  if (stripPlaying.value) stripRef.value?.stopAll()
}

function onStripNote(midi: number | null) {
  playingMidi.value = midi
}

function onStripPlayingChange(playing: boolean) {
  stripPlaying.value = playing
  if (playing) {
    // 练声条接管播放：清掉原有练习条的 UI 状态
    practicing.value = false
    clearPracticeUI()
  }
}

// 根音起止：从起点到终点按大调音阶音级逐组弹一遍 1358531
const rootStart = ref(DEFAULT_ROOT_START) // 默认 G3
const rootEnd = ref(DEFAULT_ROOT_END) // 默认 E4
const practicing = ref(false)

// 当前练习组的展示状态
const currentGroupRoot = ref<number | null>(null)
const currentGroupIndex = ref(0)
const totalGroups = ref(0)
const isResting = ref(false)
const nextGroupRoot = ref<number | null>(null)

// 当前组的 7 个练声音高（1358531 实际音名）
const groupNoteNames = computed(() => {
  if (currentGroupRoot.value === null) return [] as string[]
  return ARPEGGIO_INTERVALS.map((offset) => midiToNoteName(currentGroupRoot.value! + offset))
})

// 该组第 index 个音是否正在演唱（用于 chip 高亮）
function isGroupNoteActive(index: number): boolean {
  if (currentGroupRoot.value === null || playingMidi.value === null || isResting.value) return false
  return Math.round(playingMidi.value) === currentGroupRoot.value + ARPEGGIO_INTERVALS[index]
}

function clearPracticeUI() {
  currentGroupRoot.value = null
  isResting.value = false
  nextGroupRoot.value = null
  playingMidi.value = null
}

function onSelectNote(midi: number) {
  playError.value = ''
  stopStripIfRunning()
  practicing.value = false // 点单音打断练习序列
  clearPracticeUI()
  try {
    const id = playNote(midi, (endedId) => {
      // 旧音结束事件不影响最新播放状态
      if (endedId === activePlayId) playingMidi.value = null
    })
    activePlayId = id
    playingMidi.value = midi
  } catch {
    playingMidi.value = null
    playError.value = '音频播放失败，请再点击一次'
  }
}

function onPractice() {
  playError.value = ''
  stopStripIfRunning()
  if (practicing.value) {
    stopPlayback()
    practicing.value = false
    clearPracticeUI()
    return
  }
  const roots = buildRootSequence(rootStart.value, rootEnd.value)
  if (roots.length === 0) {
    playError.value = '请先选择根音范围'
    return
  }
  totalGroups.value = roots.length
  practicing.value = true
  const id = playArpeggioSequence(roots, {
    onGroup: (root, idx) => {
      currentGroupRoot.value = root
      currentGroupIndex.value = idx
      isResting.value = false
    },
    onNote: (midi) => {
      playingMidi.value = midi
    },
    onRest: (nextRoot) => {
      isResting.value = true
      nextGroupRoot.value = nextRoot
      playingMidi.value = null // 第一段静默：无高亮
    },
    onCue: (nextRoot) => {
      // 根音提示"噔"响起，刻度上高亮下一组根音
      playingMidi.value = nextRoot
    },
    onEnd: (endedId) => {
      // 序列自然结束：仅当这仍是最新播放时才清状态
      if (endedId === activePlayId) {
        practicing.value = false
        clearPracticeUI()
      }
    },
  })
  activePlayId = id
}

function onRecordToggle() {
  // 开始录音前停止所有钢琴播放（练习序列 / 练声条 / 标准音），录音与练习互斥
  if (!isRecording.value) {
    stopStripIfRunning()
    stopPlayback()
    practicing.value = false
    clearPracticeUI()
  }
  toggle()
}

const noteName = computed(() => (currentMidi.value === null ? '--' : midiToNoteName(currentMidi.value)))

// 音域刻度完整高度：手机上可视区装不下时在图表内部滚动，页面本身不滚动
const chartInnerHeight = `${SCALE_ROW_COUNT * SCALE_ROW_HEIGHT}px`
const chartScroll = ref<HTMLDivElement | null>(null)

// 视野跟随：当前音（或正在播放的参考音）移出可视区中部时，把它滚动到中间
watch([currentMidi, playingMidi], () => {
  const box = chartScroll.value
  if (!box) return
  const midi = currentMidi.value ?? playingMidi.value
  if (midi === null) return
  const y = (rowPositionForMidi(midi) + 0.5) * SCALE_ROW_HEIGHT
  const padding = box.clientHeight * 0.2
  if (y < box.scrollTop + padding || y > box.scrollTop + box.clientHeight - padding) {
    box.scrollTop = y - box.clientHeight / 2
  }
})

// 初始定位到音域中部（约 C4），避免一进来停在高音区
onMounted(() => {
  const box = chartScroll.value
  if (box) box.scrollTop = (box.scrollHeight - box.clientHeight) / 2
})
const buttonText = computed(() => {
  switch (state.value) {
    case 'recording':
      return '停止录音'
    case 'stopped':
      return '重新录音'
    case 'requesting':
      return '请求中…'
    default:
      return '开始录音'
  }
})
</script>

<template>
  <div class="app">
    <section class="current-pitch">
      <p class="note-name">{{ noteName }}</p>
      <p class="status-line" :class="{ recording: isRecording }">
        <span class="status-dot"></span>{{ statusText }}
        <span v-if="isDemo && isRecording" class="demo-tag">模拟信号</span>
      </p>
    </section>

    <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
    <p v-if="playError" class="error-text">{{ playError }}</p>

    <section class="chart-card">
      <div ref="chartScroll" class="chart-body">
        <div class="chart-inner" :style="{ height: chartInnerHeight }">
          <NoteScale :current-midi="currentMidi" :playing-midi="playingMidi" @select="onSelectNote" />
          <PitchChart
            :samples="samples"
            :sample-version="sampleVersion"
            :duration-sec="durationSec"
            :recording="isRecording"
          />
          <NoteScale :current-midi="currentMidi" :playing-midi="playingMidi" @select="onSelectNote" />
        </div>
      </div>
      <div class="chart-footer">A4 = 440 Hz · 仅本机分析 · 点击两侧音名可听标准音</div>
    </section>

    <StatsBar :duration-sec="durationSec" :min-midi="minMidi" :max-midi="maxMidi" />

    <section v-if="practicing" class="practice-info">
      <div class="practice-info-head">
        <span class="group-badge">第 {{ currentGroupIndex + 1 }} / {{ totalGroups }} 组</span>
        <span class="group-root"
          >根音 {{ currentGroupRoot !== null ? midiToNoteName(currentGroupRoot) : '--' }}</span
        >
      </div>
      <div v-if="!isResting" class="group-notes">
        <span
          v-for="(name, i) in groupNoteNames"
          :key="i"
          class="group-note-chip"
          :class="{ active: isGroupNoteActive(i) }"
          >{{ name }}</span
        >
      </div>
      <div v-else class="group-rest">
        <span class="rest-dot"></span>
        休息 2.5 秒（含根音提示）· 下一组：{{ nextGroupRoot !== null ? midiToNoteName(nextGroupRoot) : '--' }}
      </div>
    </section>

    <section class="practice-bar">
      <div class="root-range">
        <label class="practice-label">
          <span class="practice-label-text">起</span>
          <select v-model.number="rootStart" :disabled="practicing || isRecording || stripPlaying" class="root-select">
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
        <span class="range-sep">→</span>
        <label class="practice-label">
          <span class="practice-label-text">止</span>
          <select v-model.number="rootEnd" :disabled="practicing || isRecording || stripPlaying" class="root-select">
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
      </div>
      <button
        type="button"
        class="practice-button"
        :class="{ active: practicing }"
        :disabled="isRecording || stripPlaying"
        @click="onPractice"
      >
        <svg v-if="!practicing" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
        <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5" /></svg>
        {{ practicing ? '停止练习' : '真假音练习' }}
      </button>
    </section>

    <PracticeStrip
      ref="stripRef"
      :disabled="practicing || isRecording"
      @note="onStripNote"
      @playing-change="onStripPlayingChange"
    />

    <div class="controls">
      <button type="button" class="reset-button" @click="reset">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 12a9 9 0 1 0 3-6.7" />
          <polyline points="3 4 3 9 8 9" />
        </svg>
        重置
      </button>
      <div class="record-control">
        <button
          type="button"
          class="record-button"
          :class="{ recording: isRecording }"
          :disabled="state === 'requesting'"
          :aria-label="buttonText"
          @click="onRecordToggle"
        >
          <svg v-if="!isRecording" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
            <line x1="12" y1="18" x2="12" y2="22" />
          </svg>
          <span v-else class="stop-icon"></span>
        </button>
        <span class="record-label">{{ buttonText }}</span>
      </div>
      <button
        v-if="wavBlob && state === 'stopped'"
        type="button"
        class="download-button"
        @click="downloadWav"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3v12" />
          <polyline points="7 10 12 15 17 10" />
          <path d="M5 21h14" />
        </svg>
        下载录音
      </button>
      <div v-else></div>
    </div>
  </div>
</template>
