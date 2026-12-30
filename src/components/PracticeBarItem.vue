<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  buildRootSequence,
  midiToNoteName,
  parseScaleDegrees,
  PRACTICE_ROOT_MIDIS,
} from '../audio/notes'
import { playArpeggioSequence, stopPlayback } from '../audio/tonePlayer'
import type { SourcedPracticeConfig } from '../config/practiceConfig'

const props = defineProps<{
  config: SourcedPracticeConfig
  /** 录音中，或另一条练习正在播放时禁用 */
  disabled: boolean
}>()

const emit = defineEmits<{
  /** 播放音高变化，交给父组件做刻度高亮 */
  note: [midi: number | null]
  /** 开始/结束播放，供父组件协调互斥 */
  playingChange: [playing: boolean]
  /** 删除这条练习配置（带来源，供父组件区分仓库/本机层） */
  remove: [cfg: SourcedPracticeConfig]
  /** 起止实时调整，交由父组件持久化（本机层或仓库层） */
  rangeChange: [cfg: SourcedPracticeConfig, patch: { rootStart?: number; rootEnd?: number }]
}>()

// 该条自己的音阶（简谱 → 半音偏移），无效时不可播放
const intervals = computed(() => parseScaleDegrees(props.config.scale))
const roots = computed(() => buildRootSequence(props.config.rootStart, props.config.rootEnd))
const canPlay = computed(() => !props.disabled && intervals.value !== null && roots.value.length > 0)

const practicing = ref(false)
const currentGroupRoot = ref<number | null>(null)
const currentGroupIndex = ref(0)
const totalGroups = ref(0)
const isResting = ref(false)
const nextGroupRoot = ref<number | null>(null)
const playingMidi = ref<number | null>(null)
let activePlayId = 0

// 当前组音名：按本条音阶的半音偏移生成，与真假音练习条的展示方式一致
const groupNoteNames = computed(() => {
  if (currentGroupRoot.value === null || intervals.value === null) return [] as string[]
  return intervals.value.map((offset) => midiToNoteName(currentGroupRoot.value! + offset))
})

function isGroupNoteActive(index: number): boolean {
  if (
    currentGroupRoot.value === null ||
    playingMidi.value === null ||
    isResting.value ||
    intervals.value === null
  ) {
    return false
  }
  return Math.round(playingMidi.value) === currentGroupRoot.value + intervals.value[index]
}

function clearUI() {
  currentGroupRoot.value = null
  isResting.value = false
  nextGroupRoot.value = null
  playingMidi.value = null
}

function callbacks() {
  return {
    onGroup: (root: number, idx: number) => {
      currentGroupRoot.value = root
      currentGroupIndex.value = idx
      isResting.value = false
    },
    onNote: (midi: number) => {
      playingMidi.value = midi
      emit('note', midi)
    },
    onRest: (nextRoot: number) => {
      isResting.value = true
      nextGroupRoot.value = nextRoot
      playingMidi.value = null
      emit('note', null)
    },
    onCue: (nextRoot: number) => {
      playingMidi.value = nextRoot
      emit('note', nextRoot)
    },
    onEnd: (endedId: number) => {
      if (endedId !== activePlayId) return
      practicing.value = false
      clearUI()
      emit('playingChange', false)
      emit('note', null)
    },
  }
}

/** 供父组件互斥调用：停止本条播放并复位 UI。 */
function stop() {
  if (!practicing.value) return
  stopPlayback()
  practicing.value = false
  clearUI()
  emit('playingChange', false)
  emit('note', null)
}

function onTogglePlay() {
  if (practicing.value) {
    stop()
    return
  }
  if (!canPlay.value || intervals.value === null) return
  totalGroups.value = roots.value.length
  practicing.value = true
  emit('playingChange', true)
  activePlayId = playArpeggioSequence(roots.value, callbacks(), intervals.value)
}

function onStartChange(event: Event) {
  const value = Number((event.target as HTMLSelectElement).value)
  if (value !== props.config.rootStart) emit('rangeChange', props.config, { rootStart: value })
}

function onEndChange(event: Event) {
  const value = Number((event.target as HTMLSelectElement).value)
  if (value !== props.config.rootEnd) emit('rangeChange', props.config, { rootEnd: value })
}

function onRemove() {
  stop()
  emit('remove', props.config)
}

onBeforeUnmount(() => {
  if (practicing.value) stopPlayback()
})

defineExpose({ stop })
</script>

<template>
  <div class="practice-item">
    <!-- 播放中：与真假音练习条同款的组进度 / 音名高亮 -->
    <div v-if="practicing" class="practice-info">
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
    </div>

    <!-- 练习条本体：与真假音练习条同款（起止下拉 + 播放按钮），音阶标签与删除放独立一行避免窄屏溢出 -->
    <div class="practice-bar">
      <div class="root-range">
        <label class="practice-label">
          <span class="practice-label-text">起</span>
          <select
            :value="config.rootStart"
            :disabled="practicing || disabled"
            class="root-select"
            @change="onStartChange"
          >
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
        <span class="range-sep">→</span>
        <label class="practice-label">
          <span class="practice-label-text">止</span>
          <select
            :value="config.rootEnd"
            :disabled="practicing || disabled"
            class="root-select"
            @change="onEndChange"
          >
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
      </div>
      <button
        type="button"
        class="practice-button"
        :class="{ active: practicing }"
        :disabled="!canPlay"
        @click="onTogglePlay"
      >
        <svg v-if="!practicing" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
        <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5" /></svg>
        {{ practicing ? '停止练习' : '开始练习' }}
      </button>
      <!-- 音阶标签 + 删除：放在播放按钮下方的一行 -->
      <div class="item-meta">
        <div class="item-tags">
          <span class="item-tag" :title="`音阶 ${config.scale}`">{{ config.scale }}</span>
          <span class="item-source" :class="`source-${config.source}`">
            {{ config.source === 'remote' ? '仓库' : '本机' }}
          </span>
        </div>
        <button
          type="button"
          class="item-remove"
          :disabled="practicing || disabled"
          aria-label="删除这条练习"
          title="删除这条练习"
          @click="onRemove"
        >
          ×
        </button>
      </div>
    </div>
  </div>
</template>
