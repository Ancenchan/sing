import {
  DEFAULT_ROOT_END,
  DEFAULT_ROOT_START,
  parseScaleDegrees,
  PRACTICE_ROOT_MAX_MIDI,
  PRACTICE_ROOT_MIN_MIDI,
} from '../audio/notes'

/**
 * 一条练声配置：会生成一条与「真假音练习」同款的练习条。
 * id 用于区分多条、稳定 key 与播放互斥。
 */
export interface PracticeStripConfig {
  id: string
  rootStart: number
  rootEnd: number
  scale: string
}

export const DEFAULT_CONFIG: PracticeStripConfig = {
  id: 'default',
  rootStart: DEFAULT_ROOT_START,
  rootEnd: DEFAULT_ROOT_END,
  scale: '13531',
}

/** 生成一条新配置（带唯一 id）。 */
export function makeConfig(rootStart: number, rootEnd: number, scale: string): PracticeStripConfig {
  return {
    id: makeId(),
    rootStart,
    rootEnd,
    scale: scale.trim(),
  }
}

function makeId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    /* 非安全上下文下 randomUUID 不可用，回退到时间戳 + 随机串 */
  }
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const LOCAL_CONFIGS_KEY = 'sing.practice-strip.configs'
const LEGACY_CONFIG_KEY = 'sing.practice-strip.config'
const LOCAL_TOKEN_KEY = 'sing.practice-strip.token'

// 配置同步到仓库的固定位置；没有 token 时完全不会发起这些请求。
const REPO_OWNER = 'Ancenchan'
const REPO_NAME = 'sing'
const BRANCH = 'main'
const CONFIG_PATH = 'practice-strip.json'
const API_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${CONFIG_PATH}`

/** 校验并归一化单条配置，非法时返回 null。 */
function normalizeOne(raw: unknown): PracticeStripConfig | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  const rootStart = Number(o.rootStart)
  const rootEnd = Number(o.rootEnd)
  const scale = typeof o.scale === 'string' ? o.scale.trim() : ''
  if (!Number.isInteger(rootStart) || !Number.isInteger(rootEnd)) return null
  if (rootStart < PRACTICE_ROOT_MIN_MIDI || rootStart > PRACTICE_ROOT_MAX_MIDI) return null
  if (rootEnd < PRACTICE_ROOT_MIN_MIDI || rootEnd > PRACTICE_ROOT_MAX_MIDI) return null
  if (parseScaleDegrees(scale) === null) return null
  const id = typeof o.id === 'string' && o.id.length > 0 ? o.id : makeId()
  return { id, rootStart, rootEnd, scale }
}

/**
 * 归一化配置列表：兼容「数组」与旧版「单条对象」两种格式，
 * 并过滤掉非法项、为缺 id 的旧项补 id、去重 id。
 */
export function normalizeConfigList(raw: unknown): PracticeStripConfig[] {
  const items = Array.isArray(raw) ? raw : raw ? [raw] : []
  const seen = new Set<string>()
  const out: PracticeStripConfig[] = []
  for (const item of items) {
    const cfg = normalizeOne(item)
    if (!cfg || seen.has(cfg.id)) continue
    seen.add(cfg.id)
    out.push(cfg)
  }
  return out
}

/* ------------------------------ 本地存储 ------------------------------ */

export function loadLocalConfigs(): PracticeStripConfig[] {
  try {
    const raw = localStorage.getItem(LOCAL_CONFIGS_KEY)
    if (raw) return normalizeConfigList(JSON.parse(raw))
    // 兼容旧版单条配置：迁移到列表
    const legacy = localStorage.getItem(LEGACY_CONFIG_KEY)
    if (legacy) {
      const migrated = normalizeConfigList(JSON.parse(legacy))
      if (migrated.length) {
        saveLocalConfigs(migrated)
        return migrated
      }
    }
  } catch {
    /* 忽略坏数据 */
  }
  return []
}

export function saveLocalConfigs(configs: PracticeStripConfig[]): void {
  try {
    localStorage.setItem(LOCAL_CONFIGS_KEY, JSON.stringify(configs))
  } catch {
    /* 隐私模式等禁用 localStorage 时静默降级为纯内存使用 */
  }
}

/** token 只保存在本机浏览器，绝不写进仓库配置文件。 */
export function loadToken(): string {
  try {
    return localStorage.getItem(LOCAL_TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveToken(token: string): void {
  try {
    if (token) localStorage.setItem(LOCAL_TOKEN_KEY, token)
    else localStorage.removeItem(LOCAL_TOKEN_KEY)
  } catch {
    /* 同上 */
  }
}

/* ------------------------------ 仓库同步 ------------------------------ */

function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

function friendlyError(status: number, message?: string): string {
  switch (status) {
    case 401:
      return 'token 无效或已过期'
    case 403:
      return 'token 没有该仓库的写入权限（需 repo 权限）'
    case 404:
      return '未找到仓库，或 token 无权访问'
    case 409:
    case 422:
      return '仓库配置已被其它地方修改，请重新读取后再保存'
    default:
      return message || `GitHub 接口返回 ${status}`
  }
}

/** UTF-8 安全的 base64 编码（配置里可能有中文注释/内容）。 */
function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

function decodeBase64(b64: string): string {
  const binary = atob(b64.replace(/\s/g, ''))
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export interface RemoteConfigs {
  /** 仓库里的配置列表；文件不存在时为 null */
  configs: PracticeStripConfig[] | null
  /** 文件 sha，保存时必须回传；文件不存在时为 null */
  sha: string | null
}

/** 读取仓库中的配置。文件不存在（404）是正常情况，返回 null 而非报错。 */
export async function fetchRemoteConfigs(token: string): Promise<RemoteConfigs> {
  // 时间戳 + no-store 规避 CDN 缓存；不额外加自定义头，避免 CORS 预检被拒
  const res = await fetch(`${API_URL}?ref=${BRANCH}&t=${Date.now()}`, {
    headers: authHeaders(token),
    cache: 'no-store',
  })
  if (res.status === 404) return { configs: null, sha: null }
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(friendlyError(res.status, body?.message))
  }
  const data = await res.json()
  let parsed: unknown = null
  try {
    parsed = JSON.parse(decodeBase64(data.content ?? ''))
  } catch {
    parsed = null
  }
  return {
    configs: normalizeConfigList(parsed),
    sha: typeof data.sha === 'string' ? data.sha : null,
  }
}

/** 把配置列表写入仓库（新建或更新），返回新的文件 sha。 */
export async function saveRemoteConfigs(
  token: string,
  configs: PracticeStripConfig[],
  sha: string | null,
): Promise<string> {
  const body: Record<string, string> = {
    message: 'chore: 更新练声条配置',
    content: encodeBase64(`${JSON.stringify(configs, null, 2)}\n`),
    branch: BRANCH,
  }
  if (sha) body.sha = sha
  const res = await fetch(API_URL, {
    method: 'PUT',
    headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new Error(friendlyError(res.status, data?.message))
  }
  const data = await res.json()
  return data?.content?.sha ?? ''
}
