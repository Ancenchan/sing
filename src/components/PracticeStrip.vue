<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildRootSequence,
  midiToNoteName,
  parseScaleDegrees,
  PRACTICE_ROOT_MIDIS,
} from '../audio/notes'
import { playArpeggioSequence, stopPlayback, type ArpCallbacks } from '../audio/tonePlayer'
import {
  DEFAULT_CONFIG,
  fetchRemoteConfig,
  loadLocalConfig,
  loadToken,
  saveLocalConfig,
  saveRemoteConfig,
  saveToken,
  type PracticeStripConfig,
} from '../config/practiceConfig'

const props = defineProps<{
  /** 录音中或原有练习条正在播放时禁用，避免多个音源叠加 */
  disabled: boolean
}>()

const emit = defineEmits<{
  /** 播放音高变化时上报，用于刻度高亮 */
  note: [midi: number | null]
  /** 开始/结束练声条播放，供父组件协调互斥状态 */
  playingChange: [playing: boolean]
}>()

const token = ref('')
const rootStart = ref(DEFAULT_CONFIG.rootStart)
const rootEnd = ref(DEFAULT_CONFIG.rootEnd)
const scale = ref(DEFAULT_CONFIG.scale)

const hint = ref('')
const hintKind = ref<'ok' | 'error' | 'muted'>('muted')
const syncing = ref(false)
const stripPlaying = ref(false)
let remoteSha: string | null = null
let activePlayId = 0

const intervals = computed<number[] | null>(() => parseScaleDegrees(scale.value))
const roots = computed(() => buildRootSequence(rootStart.value, rootEnd.value))
const scaleValid = computed(() => intervals.value !== null)
const canPlay = computed(() => !props.disabled && scaleValid.value && roots.value.length > 0)

function setHint(text: string, kind: 'ok' | 'error' | 'muted' = 'muted') {
  hint.value = text
  hintKind.value = kind
}

function currentConfig(): PracticeStripConfig {
  return { rootStart: rootStart.value, rootEnd: rootEnd.value, scale: scale.value.trim() }
}

function applyConfig(config: PracticeStripConfig) {
  rootStart.value = config.rootStart
  rootEnd.value = config.rootEnd
  scale.value = config.scale
}

// token 只留在本机；改动时立即持久化，方便下次打开自动同步
watch(token, (value) => {
  saveToken(value.trim())
  if (value.trim()) setHint('已填写 token，点「保存配置」即可同步到仓库', 'muted')
  else setHint('未填 token，配置仅保存在本机', 'muted')
})

onMounted(async () => {
  applyConfig(loadLocalConfig())
  token.value = loadToken()
  if (token.value.trim()) {
    await syncFromRemote(true)
  } else {
    setHint('未填 token，配置仅保存在本机', 'muted')
  }
})

onBeforeUnmount(() => stopStrip())

/** 从仓库拉取配置覆盖本机；quiet=true 时仅静默失败，不打断启动。 */
async function syncFromRemote(quiet = false) {
  if (!token.value.trim()) return
  syncing.value = true
  try {
    const remote = await fetchRemoteConfig(token.value.trim())
    remoteSha = remote.sha
    if (remote.config) {
      applyConfig(remote.config)
      saveLocalConfig(remote.config)
      setHint('已从仓库读取配置', 'ok')
    } else {
      setHint('仓库里还没有配置，保存一次即可创建', 'muted')
    }
  } catch (err) {
    if (!quiet) setHint(`读取失败：${err instanceof Error ? err.message : '网络错误'}`, 'error')
    else setHint('读取仓库配置失败，已使用本机配置', 'error')
  } finally {
    syncing.value = false
  }
}

/** 保存：始终写本机；填了 token 再同步到仓库。 */
async function onSave() {
  if (!scaleValid.value) {
    setHint('音阶只能包含数字 1-9（如 13531）', 'error')
    return
  }
  const config = currentConfig()
  saveLocalConfig(config)
  if (!token.value.trim()) {
    setHint('已保存在本机（未填 token，不同步仓库）', 'ok')
    return
  }
  syncing.value = true
  try {
    // 重新取一次 sha，避免别处改动导致 409
    const fresh = await fetchRemoteConfig(token.value.trim())
    remoteSha = fresh.sha
    remoteSha = await saveRemoteConfig(token.value.trim(), config, remoteSha)
    setHint('已同步到仓库，其它设备打开可自动读取', 'ok')
  } catch (err) {
    setHint(`已存本机，但同步失败：${err instanceof Error ? err.message : '网络错误'}`, 'error')
  } finally {
    syncing.value = false
  }
}

function callbacks(): ArpCallbacks {
  return {
    onNote: (midi) => emit('note', midi),
    onCue: (nextRoot) => emit('note', nextRoot),
    onRest: () => emit('note', null),
    onEnd: (endedId) => {
      if (endedId !== activePlayId) return
      stripPlaying.value = false
      emit('playingChange', false)
      emit('note', null)
    },
  }
}

function stopStrip() {
  if (!stripPlaying.value) return
  stopPlayback()
  stripPlaying.value = false
  emit('playingChange', false)
  emit('note', null)
}

function onTogglePlay() {
  if (stripPlaying.value) {
    stopStrip()
    return
  }
  if (!canPlay.value) return
  const rootsToPlay = roots.value
  const pattern = intervals.value!
  stripPlaying.value = true
  emit('playingChange', true)
  activePlayId = playArpeggioSequence(rootsToPlay, callbacks(), pattern)
  setHint(
    `按 ${scale.value.trim()} 音阶，${rootsToPlay.length} 组根音每次升一个全音`,
    'muted',
  )
}

// 供父组件在切换到原有练习条 / 录音时主动停止本条播放，避免音源叠加
defineExpose({ stopStrip })
</script>

<template>
  <section class="practice-strip">
    <div class="strip-row">
      <label class="strip-label" for="strip-token">Token</label>
      <input
        id="strip-token"
        v-model="token"
        class="strip-input"
        type="password"
        autocomplete="off"
        spellcheck="false"
        placeholder="选填 · 填了才能同步到仓库，留空只在本机使用"
      />
    </div>

    <div class="strip-row">
      <span class="strip-label">根音</span>
      <div class="strip-range">
        <label class="strip-select-wrap">
          <span class="strip-sub-label">起</span>
          <select v-model.number="rootStart" class="root-select" :disabled="stripPlaying">
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
        <span class="range-sep">→</span>
        <label class="strip-select-wrap">
          <span class="strip-sub-label">止</span>
          <select v-model.number="rootEnd" class="root-select" :disabled="stripPlaying">
            <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
          </select>
        </label>
        <span class="strip-range-note">每组升一个全音</span>
      </div>
    </div>

    <div class="strip-row">
      <label class="strip-label" for="strip-scale">音阶</label>
      <input
        id="strip-scale"
        v-model="scale"
        class="strip-input strip-scale-input"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        spellcheck="false"
        placeholder="如 13531"
        :disabled="stripPlaying"
      />
      <div class="strip-actions">
        <button type="button" class="strip-button ghost" :disabled="syncing || stripPlaying" @click="onSave">
          {{ syncing ? '同步中…' : '保存配置' }}
        </button>
        <button
          type="button"
          class="strip-button"
          :class="{ active: stripPlaying }"
          :disabled="!canPlay"
          @click="onTogglePlay"
        >
          {{ stripPlaying ? '停止练声' : '开始练声' }}
        </button>
      </div>
    </div>

    <p v-if="hint" class="strip-hint" :class="`hint-${hintKind}`">{{ hint }}</p>
  </section>
</template>
