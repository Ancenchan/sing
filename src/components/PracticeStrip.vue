<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  buildRootSequence,
  midiToNoteName,
  parseScaleDegrees,
  PRACTICE_ROOT_MIDIS,
} from '../audio/notes'
import {
  BUILTIN_FALLBACK_CONFIGS,
  DEFAULT_CONFIG,
  fetchRemoteConfigs,
  loadLocalConfigs,
  loadToken,
  makeConfig,
  saveLocalConfigs,
  saveRemoteConfigs,
  saveToken,
  type PracticeStripConfig,
  type SourcedPracticeConfig,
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
/** 仓库层：统一配置，启动时从仓库拉取，所有设备看到同一份；
 * 初值即为内置默认配置，确保弱网/拉取失败时也至少有 2 条，不会空白 */
const remoteConfigs = ref<PracticeStripConfig[]>(BUILTIN_FALLBACK_CONFIGS)
/** 本机层：私有配置，只存在本机 localStorage，与仓库互不覆盖 */
const localConfigs = ref<PracticeStripConfig[]>([])

/** 展示列表：仓库层在前、本机层在后；按 id 去重（兼容旧版曾把仓库配置写进本机） */
const displayConfigs = computed<SourcedPracticeConfig[]>(() => {
  const seen = new Set<string>()
  const out: SourcedPracticeConfig[] = []
  for (const c of remoteConfigs.value) {
    if (seen.has(c.id)) continue
    seen.add(c.id)
    out.push({ ...c, source: 'remote' })
  }
  for (const c of localConfigs.value) {
    if (seen.has(c.id)) continue
    seen.add(c.id)
    out.push({ ...c, source: 'local' })
  }
  return out
})

const itemRefs = ref<Record<string, InstanceType<typeof PracticeBarItem> | null>>({})

const showModal = ref(false)
const draftToken = ref('')
const draftTarget = ref<'local' | 'remote'>('local')
const draftStart = ref(DEFAULT_CONFIG.rootStart)
const draftEnd = ref(DEFAULT_CONFIG.rootEnd)
const draftScale = ref(DEFAULT_CONFIG.scale)
const modalHint = ref('')

/** 弹窗里调整起止时实时预览会生成的根音序列 */
const draftRoots = computed(() => buildRootSequence(draftStart.value, draftEnd.value))
const draftRootsPreview = computed(() => {
  const names = draftRoots.value.map(midiToNoteName)
  return names.length > 10 ? `${names.slice(0, 10).join(' → ')} … 共 ${names.length} 组` : names.join(' → ')
})

const hint = ref('')
const hintKind = ref<'ok' | 'error' | 'muted'>('muted')
const syncing = ref(false)
const activeId = ref<string | null>(null)

function setHint(text: string, kind: 'ok' | 'error' | 'muted' = 'muted') {
  hint.value = text
  hintKind.value = kind
}

function setItemRef(id: string, el: InstanceType<typeof PracticeBarItem> | null) {
  if (el) itemRefs.value[id] = el
  else delete itemRefs.value[id]
}

onMounted(async () => {
  localConfigs.value = loadLocalConfigs()
  token.value = loadToken()
  await syncFromRemote(true)
})

/** 从仓库统一拉取配置：只更新仓库层，绝不动本机层。quiet=true 时静默失败。 */
async function syncFromRemote(quiet = false) {
  syncing.value = true
  try {
    const remote = await fetchRemoteConfigs()
    // 只有确实拉到非空配置才覆盖内置默认；空数组/404 一律保留默认，绝不变成 0 条
    if (remote !== null && remote.length > 0) {
      remoteConfigs.value = remote
      // 旧版曾把仓库配置写进本机 localStorage，剔除这些同 id 的历史副本，避免计数虚高
      const remoteIds = new Set(remote.map((c) => c.id))
      const cleanedLocal = localConfigs.value.filter((c) => !remoteIds.has(c.id))
      if (cleanedLocal.length !== localConfigs.value.length) {
        localConfigs.value = cleanedLocal
        saveLocalConfigs(cleanedLocal)
      }
      setHint(`已从仓库统一读取 ${remote.length} 条配置`, 'ok')
    } else if (!quiet) {
      setHint('仓库里还没有配置，当前显示内置默认配置', 'muted')
    }
  } catch (err) {
    // 所有公开源都连不上时保留内置默认配置，不让页面空白
    if (!quiet) {
      setHint(`读取仓库失败（${err instanceof Error ? err.message : '网络错误'}），仍显示内置默认配置`, 'error')
    }
  } finally {
    syncing.value = false
  }
}

function openModal() {
  draftToken.value = token.value
  draftTarget.value = 'local'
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

/** 保存：新增一条练习条。存本机只写 localStorage；存仓库则上传成为统一配置。 */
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
  const nextToken = draftToken.value.trim()
  if (draftTarget.value === 'remote' && !nextToken) {
    modalHint.value = '上传到仓库需要填写 token'
    return
  }

  const cfg = makeConfig(draftStart.value, draftEnd.value, draftScale.value)
  syncing.value = true
  modalHint.value = ''
  try {
    if (draftTarget.value === 'remote') {
      // 基于仓库最新列表追加，不掺入本机配置
      const latest = (await fetchRemoteConfigs()) ?? []
      const next = [...latest, cfg]
      await saveRemoteConfigs(nextToken, next)
      remoteConfigs.value = next
      saveToken(nextToken)
      token.value = nextToken
      setHint('已上传到仓库，所有设备统一出现', 'ok')
    } else {
      const next = [...localConfigs.value, cfg]
      saveLocalConfigs(next)
      localConfigs.value = next
      if (nextToken) {
        saveToken(nextToken)
        token.value = nextToken
      }
      setHint('已保存到本机（仅本机可见）', 'ok')
    }
    closeModal()
  } catch (err) {
    modalHint.value = err instanceof Error ? err.message : '网络错误'
  } finally {
    syncing.value = false
  }
}

/** 在练声条上直接调整起止：实时生效并按来源持久化。 */
async function onRangeChange(
  cfg: SourcedPracticeConfig,
  patch: { rootStart?: number; rootEnd?: number },
) {
  if (cfg.source === 'local') {
    const next = localConfigs.value.map((c) => (c.id === cfg.id ? { ...c, ...patch } : c))
    saveLocalConfigs(next)
    localConfigs.value = next
    setHint('已更新本机练声条起止', 'ok')
    return
  }

  // 仓库层：先改本地展示，有 token 时立即写回仓库，让所有设备统一更新
  const applyLocal = () => {
    remoteConfigs.value = remoteConfigs.value.map((c) =>
      c.id === cfg.id ? { ...c, ...patch } : c,
    )
  }
  const nextToken = token.value.trim()
  if (!nextToken) {
    applyLocal()
    setHint('起止已调整（仅本次生效）；填 token 后可同步到仓库', 'muted')
    return
  }
  syncing.value = true
  try {
    const latest = (await fetchRemoteConfigs()) ?? BUILTIN_FALLBACK_CONFIGS
    const next = latest.map((c) => (c.id === cfg.id ? { ...c, ...patch } : c))
    await saveRemoteConfigs(nextToken, next)
    remoteConfigs.value = next
    setHint('已同步到仓库，所有设备统一更新', 'ok')
  } catch (err) {
    applyLocal()
    setHint(`仓库同步失败（${err instanceof Error ? err.message : '网络错误'}），仅本次生效`, 'error')
  } finally {
    syncing.value = false
  }
}

/** 删除一条练习配置：按来源只动对应的那一层。 */
async function onRemove(cfg: SourcedPracticeConfig) {
  if (activeId.value === cfg.id) {
    activeId.value = null
    emit('playingChange', false)
  }
  if (cfg.source === 'local') {
    const next = localConfigs.value.filter((c) => c.id !== cfg.id)
    saveLocalConfigs(next)
    localConfigs.value = next
    setHint('已删除本机练习条', 'ok')
    return
  }
  const nextToken = token.value.trim()
  if (!nextToken) {
    setHint('删除仓库配置需要填写 token（可在「添加练声配置」里填）', 'error')
    return
  }
  syncing.value = true
  try {
    const latest = (await fetchRemoteConfigs()) ?? []
    const next = latest.filter((c) => c.id !== cfg.id)
    await saveRemoteConfigs(nextToken, next)
    remoteConfigs.value = next
    setHint('已从仓库删除该练习条', 'ok')
  } catch (err) {
    setHint(`删除失败：${err instanceof Error ? err.message : '网络错误'}`, 'error')
  } finally {
    syncing.value = false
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

defineExpose({ stopAll, syncFromRemote })
</script>

<template>
  <div class="practice-strips">
    <!-- 每条配置生成一条与真假音练习同款的练习条 -->
    <PracticeBarItem
      v-for="cfg in displayConfigs"
      :key="`${cfg.source}-${cfg.id}`"
      :ref="(el) => setItemRef(`${cfg.source}-${cfg.id}`, el as InstanceType<typeof PracticeBarItem> | null)"
      :config="cfg"
      :disabled="props.disabled"
      @note="onNote"
      @playing-change="(playing: boolean) => onPlayingChange(`${cfg.source}-${cfg.id}`, playing)"
      @range-change="onRangeChange"
      @remove="onRemove(cfg)"
    />

    <!-- 入口：添加练声配置（弹窗） -->
    <div class="practice-strip">
      <div class="strip-main">
        <div class="strip-info">
          <span class="strip-title">练声配置</span>
          <span class="strip-summary">仓库 {{ remoteConfigs.length }} 条 · 本机 {{ localConfigs.length }} 条</span>
        </div>
        <div class="strip-actions">
          <button
            type="button"
            class="strip-button ghost"
            :disabled="props.disabled || syncing"
            @click="syncFromRemote()"
          >
            拉取仓库
          </button>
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
            <span class="strip-label">保存到</span>
            <div class="strip-target">
              <button
                type="button"
                class="target-option"
                :class="{ active: draftTarget === 'local' }"
                @click="draftTarget = 'local'"
              >
                本机
              </button>
              <button
                type="button"
                class="target-option"
                :class="{ active: draftTarget === 'remote' }"
                @click="draftTarget = 'remote'"
              >
                仓库（统一）
              </button>
            </div>
          </div>

          <div class="strip-row">
            <label class="strip-label" for="strip-token">Token</label>
            <input
              id="strip-token"
              v-model="draftToken"
              class="strip-input"
              type="password"
              autocomplete="off"
              spellcheck="false"
              :placeholder="draftTarget === 'remote' ? '上传到仓库必填' : '选填 · 填了才能管理仓库配置'"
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
            <span class="strip-label">根音预览</span>
            <span class="strip-preview">{{ draftRootsPreview }}</span>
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
