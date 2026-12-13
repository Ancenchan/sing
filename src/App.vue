<script setup lang="ts">
import { computed, ref } from 'vue'
import { usePitchSession } from './composables/usePitchSession'
import {
  buildRootSequence,
  DEFAULT_ROOT_END,
  DEFAULT_ROOT_START,
  midiToNoteName,
  PRACTICE_ROOT_MIDIS,
} from './audio/notes'
import { playNote, playArpeggioSequence, stopPlayback } from './audio/tonePlayer'
import PitchChart from './components/PitchChart.vue'
import NoteScale from './components/NoteScale.vue'
import StatsBar from './components/StatsBar.vue'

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
  isRecording,
  statusText,
  reset,
  toggle,
} = usePitchSession()

const playingMidi = ref<number | null>(null)
const playError = ref('')
let activePlayId = 0

// 根音起止：从起点到终点每个半音各弹一遍 1358531
const rootStart = ref(DEFAULT_ROOT_START) // 默认 G3
const rootEnd = ref(DEFAULT_ROOT_END) // 默认 E4
const practicing = ref(false)

function onSelectNote(midi: number) {
  playError.value = ''
  practicing.value = false // 点单音打断练习序列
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
  if (practicing.value) {
    stopPlayback()
    practicing.value = false
    playingMidi.value = null
    return
  }
  const roots = buildRootSequence(rootStart.value, rootEnd.value)
  if (roots.length === 0) {
    playError.value = '请先选择根音范围'
    return
  }
  practicing.value = true
  const id = playArpeggioSequence(
    roots,
    (midi) => {
      playingMidi.value = midi
    },
    (endedId) => {
      // 序列自然结束：仅当这仍是最新播放时才清状态
      if (endedId === activePlayId) {
        practicing.value = false
        playingMidi.value = null
      }
    },
  )
  activePlayId = id
}

const noteName = computed(() => (currentMidi.value === null ? '--' : midiToNoteName(currentMidi.value)))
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
      <div class="chart-body">
        <NoteScale :current-midi="currentMidi" :playing-midi="playingMidi" @select="onSelectNote" />
        <PitchChart
          :samples="samples"
          :sample-version="sampleVersion"
          :duration-sec="durationSec"
          :recording="isRecording"
        />
        <NoteScale :current-midi="currentMidi" :playing-midi="playingMidi" @select="onSelectNote" />
      </div>
      <div class="chart-footer">A4 = 440 Hz · 仅本机分析 · 点击两侧音名可听标准音</div>
    </section>

    <StatsBar :duration-sec="durationSec" :min-midi="minMidi" :max-midi="maxMidi" />

    <section class="practice-bar">
      <div class="root-range">
        <label class="practice-label">
          <span class="practice-label-text">起</span>
          <select v-model.number="rootStart" :disabled="practicing || isRecording" class="root-select">
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
        <span class="range-sep">→</span>
        <label class="practice-label">
          <span class="practice-label-text">止</span>
          <select v-model.number="rootEnd" :disabled="practicing || isRecording" class="root-select">
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
      </div>
      <button
        type="button"
        class="practice-button"
        :class="{ active: practicing }"
        :disabled="isRecording"
        @click="onPractice"
      >
        <svg v-if="!practicing" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
        <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5" /></svg>
        {{ practicing ? '停止练习' : '真假音练习' }}
      </button>
    </section>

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
          @click="toggle"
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
      <div></div>
    </div>
  </div>
</template>
