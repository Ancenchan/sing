<script setup lang="ts">
import { computed, ref } from 'vue'
import { usePitchSession } from './composables/usePitchSession'
import { midiToNoteName } from './audio/notes'
import { playNote } from './audio/tonePlayer'
import PitchChart from './components/PitchChart.vue'
import NoteScale from './components/NoteScale.vue'
import StatsBar from './components/StatsBar.vue'

const {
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
  reset,
  toggle,
} = usePitchSession()

const playingMidi = ref<number | null>(null)
const playError = ref('')
let activePlayId = 0

async function onSelectNote(midi: number) {
  playError.value = ''
  try {
    const id = await playNote(midi, (endedId) => {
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

const noteName = computed(() => (currentMidi.value === null ? '--' : midiToNoteName(currentMidi.value)))
const frequencyText = computed(() => currentFrequency.value.toFixed(1))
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
    <header class="app-header">
      <div class="logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="26" height="26">
          <g fill="#0d0f14">
            <rect x="3" y="9" width="3" height="6" rx="1.5" />
            <rect x="8" y="5" width="3" height="14" rx="1.5" />
            <rect x="13" y="8" width="3" height="8" rx="1.5" />
            <rect x="18" y="10" width="3" height="4" rx="1.5" />
          </g>
        </svg>
      </div>
      <div>
        <h1>Vocal<span class="title-light">简易音调仪</span></h1>
        <p class="subtitle">PITCH &amp; RANGE</p>
      </div>
    </header>

    <section class="current-pitch">
      <p class="section-label">当前音高</p>
      <p class="frequency">{{ frequencyText }} <span class="unit">Hz</span></p>
      <p class="note-line">
        <span class="note-name">{{ noteName }}</span>
      </p>
      <p class="status-line" :class="{ recording: isRecording }">
        <span class="status-dot"></span>{{ statusText }}
        <span v-if="isDemo && isRecording" class="demo-tag">模拟信号</span>
      </p>
    </section>

    <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
    <p v-if="playError" class="error-text">{{ playError }}</p>

    <section class="chart-card">
      <div class="chart-header">
        <h2>音高轨迹</h2>
        <span class="range-badge">{{ rangeLabel }}</span>
      </div>
      <div class="chart-body">
        <NoteScale
          :current-midi="currentMidi"
          :playing-midi="playingMidi"
          :min-midi="minMidi"
          :max-midi="maxMidi"
          @select="onSelectNote"
        />
        <PitchChart
          :samples="samples"
          :sample-version="sampleVersion"
          :duration-sec="durationSec"
          :recording="isRecording"
          :current-midi="currentMidi"
          :min-midi="minMidi"
          :max-midi="maxMidi"
        />
        <NoteScale
          :current-midi="currentMidi"
          :playing-midi="playingMidi"
          :min-midi="minMidi"
          :max-midi="maxMidi"
          @select="onSelectNote"
        />
      </div>
      <div class="chart-footer">A4 = 440 Hz · 仅本机分析 · 点击两侧音名可听标准音</div>
    </section>

    <StatsBar :duration-sec="durationSec" :min-midi="minMidi" :max-midi="maxMidi" />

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
          <svg v-if="!isRecording" viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="#0d0f14" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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
