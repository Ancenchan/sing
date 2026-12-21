<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  midiToNoteName,
  parseScaleDegrees,
  PRACTICE_ROOT_MIDIS,
} from '../audio/notes'
import {
  DEFAULT_CONFIG,
  fetchRemoteConfigs,
  loadLocalConfigs,
  loadToken,
  makeConfig,
  saveLocalConfigs,
  saveRemoteConfigs,
  saveToken,
  type PracticeStripConfig,
} from '../config/practiceConfig'
import PracticeBarItem from './PracticeBarItem.vue'

const props = defineProps<{
  /** 录音中或真假音练习播放中时禁用全部自定义条 */
  disabled: boolean
}>()

const emit = defineEmits<{
  /** 播放音高变化，交给父组件做刻度高亮 */
  note: [midi: number | null]
  /** 任意一条开始/结束播放，供父组件协调与真假音练习的互斥 */
  playingChange: [playing: boolean]
}>()

const token = ref('')
const configs = ref<PracticeStripConfig[]>([])
const itemRefs = ref<Record<string, InstanceType<typeof PracticeBarItem> | null>>({})

const showModal = ref(false)
const draftToken = ref('')
const draftStart = ref(DEFAULT_CONFIG.rootStart)
const draftEnd = ref(DEFAULT_CONFIG.rootEnd)
const draftScale = ref(DEFAULT_CONFIG.scale)
const modalHint = ref('')

const hint = ref('')
const hintKind = ref<'ok' | 'error' | 'muted'>('muted')
const syncing = ref(false)
const activeId = ref<string | null>(null)
let remoteSha: string | null = null

function setHint(text: string, kind: 'ok' | 'error' | 'muted' = 'muted') {
  hint.value = text
  hintKind.value = kind
}

function setItemRef(id: string, el: InstanceType<typeof PracticeBarItem> | null) {
  if (el) itemRefs.value[id] = el
  else delete itemRefs.value[id]
}

onMounted(async () => {
  configs.value = loadLocalConfigs()
  token.value = loadToken()
  if (token.value.trim()) await syncFromRemote(true)
  else if (configs.value.length === 0) {
    setHint('点「添加练声配置」新增一条练习条；留空 token 只在本机使用', 'muted')
  }
})

/** 把当前列表写入本机；有 token 再同步到仓库。返回是否成功。 */
async function persist(next: PracticeStripConfig[], nextToken: string): Promise<boolean> {
  saveLocalConfigs(next)
  saveToken(nextToken)
  if (!nextToken) {
    configs.value = next
    return true
  }
  try {
    const fresh = await fetchRemoteConfigs(nextToken)
    remoteSha = fresh.sha
    remoteSha = await saveRemoteConfigs(nextToken, next, remoteSha)
    token.value = nextToken
    configs.value = next
    return true
  } catch (err) {
    // 本机已生效，仓库同步失败单独提示
    configs.value = next
    setHint(
      `已保存到本机，但同步仓库失败：${err instanceof Error ? err.message : '网络错误'}`,
      'error',
    )
    return false
  }
}

/** 从仓库拉取列表覆盖本机；quiet=true 时静默失败，不打断启动。 */
async function syncFromRemote(quiet = false) {
  if (!token.value.trim()) return
  syncing.value = true
  try {
    const remote = await fetchRemoteConfigs(token.value.trim())
    remoteSha = remote.sha
    if (remote.configs !== null) {
      configs.value = remote.configs
      saveLocalConfigs(remote.configs)
      setHint(`已从仓库读取 ${remote.configs.length} 条练习配置`, 'ok')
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
  draftToken.value = token.value
  draftStart.value = DEFAULT_CONFIG.rootStart
  draftEnd.value = DEFAULT_CONFIG.rootEnd
  draftScale.value = DEFAULT_CONFIG.scale
  modalHint.value = ''
  showModal.value = true
}

function closeModal() {
  showModal.value = false
  modalHint.value = ''
}

/** 保存：新增一条练习条（草稿校验通过后写入列表并同步）。 */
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

  const cfg = makeConfig(draftStart.value, draftEnd.value, draftScale.value)
  const next = [...configs.value, cfg]
  const nextToken = draftToken.value.trim()

  syncing.value = true
  modalHint.value = ''
  const ok = await persist(next, nextToken)
  syncing.value = false
  if (!ok) {
    // 本机已保存，保留弹窗让用户看到仓库同步失败原因
    modalHint.value = '已保存到本机，但同步仓库失败，请查看下方提示'
    return
  }
  closeModal()
  setHint(nextToken ? '已新增练习条并同步到仓库' : '已新增练习条（未填 token，仅本机）', 'ok')
}

/** 删除一条练习配置。 */
async function onRemove(id: string) {
  if (activeId.value === id) {
    activeId.value = null
    emit('playingChange', false)
  }
  const next = configs.value.filter((c) => c.id !== id)
  await persist(next, token.value.trim())
  if (!hint.value.startsWith('已保存到本机')) {
    setHint('已删除该练习条', 'ok')
  }
}

function onNote(midi: number | null) {
  emit('note', midi)
}

/** 某条开始/结束播放：协调互斥（同一时刻只有一条在播）。 */
function onPlayingChange(id: string, playing: boolean) {
  if (playing) {
    activeId.value = id
    for (const otherId of Object.keys(itemRefs.value)) {
      if (otherId !== id) itemRefs.value[otherId]?.stop()
    }
    emit('playingChange', true)
  } else if (activeId.value === id) {
    activeId.value = null
    emit('playingChange', false)
  }
}

/** 供父组件在切到真假音练习 / 录音时停止全部自定义条。 */
function stopAll() {
  for (const id of Object.keys(itemRefs.value)) itemRefs.value[id]?.stop()
  activeId.value = null
  emit('playingChange', false)
}

defineExpose({ stopAll })
</script>

<template>
  <div class="practice-strips">
    <!-- 每条配置生成一条与真假音练习同款的练习条 -->
    <PracticeBarItem
      v-for="cfg in configs"
      :key="cfg.id"
      :ref="(el) => setItemRef(cfg.id, el as InstanceType<typeof PracticeBarItem> | null)"
      :config="cfg"
      :disabled="props.disabled"
      @note="onNote"
      @playing-change="(playing: boolean) => onPlayingChange(cfg.id, playing)"
      @remove="onRemove"
    />

    <!-- 入口：添加练声配置（弹窗） -->
    <div class="practice-strip">
      <div class="strip-main">
        <div class="strip-info">
          <span class="strip-title">练声配置</span>
          <span class="strip-summary">{{ configs.length }} 条练习条</span>
        </div>
        <div class="strip-actions">
          <button
            type="button"
            class="strip-button ghost"
            :disabled="props.disabled || syncing"
            @click="openModal"
          >
            添加练声配置
          </button>
        </div>
      </div>
      <p v-if="hint" class="strip-hint" :class="`hint-${hintKind}`">{{ hint }}</p>
    </div>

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
            <span class="strip-scale-tip">每组按大调音阶升一级</span>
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
  </div>
</template>
