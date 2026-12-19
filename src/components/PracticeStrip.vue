<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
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

// 生效中的配置（卡片摘要与播放都以它为准）
const token = ref('')
const rootStart = ref(DEFAULT_CONFIG.rootStart)
const rootEnd = ref(DEFAULT_CONFIG.rootEnd)
const scale = ref(DEFAULT_CONFIG.scale)

// 弹窗里的草稿：只有点「保存配置」才会应用到上面
const showModal = ref(false)
const draftToken = ref('')
const draftStart = ref(DEFAULT_CONFIG.rootStart)
const draftEnd = ref(DEFAULT_CONFIG.rootEnd)
const draftScale = ref(DEFAULT_CONFIG.scale)
const modalHint = ref('')

const hint = ref('')
const hintKind = ref<'ok' | 'error' | 'muted'>('muted')
const syncing = ref(false)
const stripPlaying = ref(false)
let remoteSha: string | null = null
let activePlayId = 0

const intervals = computed<number[] | null>(() => parseScaleDegrees(scale.value))
const roots = computed(() => buildRootSequence(rootStart.value, rootEnd.value))
const canPlay = computed(() => !props.disabled && intervals.value !== null && roots.value.length > 0)
const summary = computed(
  () => `${scale.value.trim() || '—'} · ${midiToNoteName(rootStart.value)} → ${midiToNoteName(rootEnd.value)}`,
)

function setHint(text: string, kind: 'ok' | 'error' | 'muted' = 'muted') {
  hint.value = text
  hintKind.value = kind
}

function applyConfig(config: PracticeStripConfig) {
  rootStart.value = config.rootStart
  rootEnd.value = config.rootEnd
  scale.value = config.scale
}

onMounted(async () => {
  applyConfig(loadLocalConfig())
  token.value = loadToken()
  if (token.value.trim()) await syncFromRemote(true)
  else setHint('点「添加练声配置」设置音阶与根音；留空 token 只在本机使用', 'muted')
})

onBeforeUnmount(() => stopStrip())

/** 从仓库拉取配置覆盖本机；quiet=true 时静默失败，不打断启动。 */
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
    setHint(
      (quiet ? '读取仓库配置失败，已使用本机配置：' : '读取失败：') +
        (err instanceof Error ? err.message : '网络错误'),
      'error',
    )
  } finally {
    syncing.value = false
  }
}

function openModal() {
  // 每次打开都用当前生效配置填充草稿，取消则丢弃改动
  draftToken.value = token.value
  draftStart.value = rootStart.value
  draftEnd.value = rootEnd.value
  draftScale.value = scale.value
  modalHint.value = ''
  showModal.value = true
}

function closeModal() {
  showModal.value = false
  modalHint.value = ''
}

/** 保存草稿：先写本机；填了 token 再同步到仓库，成功后才应用到生效配置。 */
async function onSave() {
  const parsed = parseScaleDegrees(draftScale.value)
  if (parsed === null) {
    modalHint.value = '音阶只能包含数字 1-9（如 13531）'
    return
  }
  if (draftStart.value > draftEnd.value) {
    modalHint.value = '根音起点不能高于终点'
    return
  }

  const config: PracticeStripConfig = {
    rootStart: draftStart.value,
    rootEnd: draftEnd.value,
    scale: draftScale.value.trim(),
  }
  const nextToken = draftToken.value.trim()
  saveLocalConfig(config)
  saveToken(nextToken)

  if (!nextToken) {
    token.value = ''
    applyConfig(config)
    closeModal()
    setHint('已保存在本机（未填 token，不同步仓库）', 'ok')
    return
  }

  syncing.value = true
  modalHint.value = ''
  try {
    // 重新取一次 sha，避免别处改动导致 409
    const fresh = await fetchRemoteConfig(nextToken)
    remoteSha = fresh.sha
    remoteSha = await saveRemoteConfig(nextToken, config, remoteSha)
    token.value = nextToken
    applyConfig(config)
    closeModal()
    setHint('配置已保存并同步到仓库', 'ok')
  } catch (err) {
    modalHint.value = `已存本机，但同步失败：${err instanceof Error ? err.message : '网络错误'}`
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
  stripPlaying.value = true
  emit('playingChange', true)
  activePlayId = playArpeggioSequence(rootsToPlay, callbacks(), intervals.value!)
  setHint(`按 ${scale.value.trim()} 音阶，${rootsToPlay.length} 组根音每次升一个全音`, 'muted')
}

// 供父组件在切换到原有练习条 / 录音时主动停止本条播放，避免音源叠加
defineExpose({ stopStrip })
</script>

<template>
  <section class="practice-strip">
    <div class="strip-main">
      <div class="strip-info">
        <span class="strip-title">练声条</span>
        <span class="strip-summary">{{ summary }}</span>
      </div>
      <div class="strip-actions">
        <button
          type="button"
          class="strip-button ghost"
          :disabled="stripPlaying || props.disabled"
          @click="openModal"
        >
          添加练声配置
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

  <!-- 配置弹窗 -->
  <div v-if="showModal" class="modal-backdrop" @click.self="closeModal">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="添加练声配置">
      <div class="modal-head">
        <span class="modal-title">添加练声配置</span>
        <button type="button" class="modal-close" aria-label="关闭" @click="closeModal">×</button>
      </div>

      <div class="modal-body">
        <div class="strip-row">
          <label class="strip-label" for="strip-token">Token</label>
          <input
            id="strip-token"
            v-model="draftToken"
            class="strip-input"
            type="password"
            autocomplete="off"
            spellcheck="false"
            placeholder="选填 · 填了才能同步到仓库"
          />
        </div>

        <div class="strip-row">
          <span class="strip-label">根音</span>
          <div class="strip-range">
            <label class="strip-select-wrap">
              <span class="strip-sub-label">起</span>
              <select v-model.number="draftStart" class="root-select">
                <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
              </select>
            </label>
            <span class="range-sep">→</span>
            <label class="strip-select-wrap">
              <span class="strip-sub-label">止</span>
              <select v-model.number="draftEnd" class="root-select">
                <option v-for="m in PRACTICE_ROOT_MIDIS" :key="m" :value="m">{{ midiToNoteName(m) }}</option>
              </select>
            </label>
          </div>
        </div>

        <div class="strip-row">
          <label class="strip-label" for="strip-scale">音阶</label>
          <input
            id="strip-scale"
            v-model="draftScale"
            class="strip-input strip-scale-input"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            placeholder="如 13531"
          />
          <span class="strip-scale-tip">每组升一个全音</span>
        </div>

        <p v-if="modalHint" class="modal-hint hint-error">{{ modalHint }}</p>
        <p class="modal-note">token 只留在本机浏览器，不会写进仓库配置文件</p>
      </div>

      <div class="modal-foot">
        <button type="button" class="strip-button ghost" @click="closeModal">取消</button>
        <button type="button" class="strip-button" :disabled="syncing" @click="onSave">
          {{ syncing ? '同步中…' : '保存配置' }}
        </button>
      </div>
    </div>
  </div>
</template>
