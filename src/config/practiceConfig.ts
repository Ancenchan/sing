import {
  DEFAULT_ROOT_END,
  DEFAULT_ROOT_START,
  parseScaleDegrees,
  PRACTICE_ROOT_MAX_MIDI,
  PRACTICE_ROOT_MIN_MIDI,
} from '../audio/notes'

/** 练声条配置：根音起止 + 自定义音阶串。 */
export interface PracticeStripConfig {
  rootStart: number
  rootEnd: number
  scale: string
}

export const DEFAULT_CONFIG: PracticeStripConfig = {
  rootStart: DEFAULT_ROOT_START,
  rootEnd: DEFAULT_ROOT_END,
  scale: '13531',
}

const LOCAL_CONFIG_KEY = 'sing.practice-strip.config'
const LOCAL_TOKEN_KEY = 'sing.practice-strip.token'

// 配置同步到仓库的固定位置；没有 token 时完全不会发起这些请求。
const REPO_OWNER = 'Ancenchan'
const REPO_NAME = 'sing'
const BRANCH = 'main'
const CONFIG_PATH = 'practice-strip.json'
const API_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${CONFIG_PATH}`

/** 校验并归一化一份外部读入的配置，非法时返回 null。 */
export function normalizeConfig(raw: unknown): PracticeStripConfig | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  const rootStart = Number(o.rootStart)
  const rootEnd = Number(o.rootEnd)
  const scale = typeof o.scale === 'string' ? o.scale.trim() : ''
  if (!Number.isInteger(rootStart) || !Number.isInteger(rootEnd)) return null
  if (rootStart < PRACTICE_ROOT_MIN_MIDI || rootStart > PRACTICE_ROOT_MAX_MIDI) return null
  if (rootEnd < PRACTICE_ROOT_MIN_MIDI || rootEnd > PRACTICE_ROOT_MAX_MIDI) return null
  if (parseScaleDegrees(scale) === null) return null
  return { rootStart, rootEnd, scale }
}

/* ------------------------------ 本地存储 ------------------------------ */

export function loadLocalConfig(): PracticeStripConfig {
  try {
    const raw = localStorage.getItem(LOCAL_CONFIG_KEY)
    if (!raw) return { ...DEFAULT_CONFIG }
    return normalizeConfig(JSON.parse(raw)) ?? { ...DEFAULT_CONFIG }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function saveLocalConfig(config: PracticeStripConfig): void {
  try {
    localStorage.setItem(LOCAL_CONFIG_KEY, JSON.stringify(config))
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

export interface RemoteConfig {
  /** 仓库里已有的配置；文件不存在时为 null */
  config: PracticeStripConfig | null
  /** 文件 sha，保存时必须回传；文件不存在时为 null */
  sha: string | null
}

/** 读取仓库中的配置。文件不存在（404）是正常情况，返回 null 而非报错。 */
export async function fetchRemoteConfig(token: string): Promise<RemoteConfig> {
  // 时间戳 + no-store 规避 CDN 缓存；不额外加自定义头，避免 CORS 预检被拒
  const res = await fetch(`${API_URL}?ref=${BRANCH}&t=${Date.now()}`, {
    headers: authHeaders(token),
    cache: 'no-store',
  })
  if (res.status === 404) return { config: null, sha: null }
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
    config: normalizeConfig(parsed),
    sha: typeof data.sha === 'string' ? data.sha : null,
  }
}

/** 把配置写入仓库（新建或更新），返回新的文件 sha。 */
export async function saveRemoteConfig(
  token: string,
  config: PracticeStripConfig,
  sha: string | null,
): Promise<string> {
  const body: Record<string, string> = {
    message: 'chore: 更新练声条配置',
    content: encodeBase64(`${JSON.stringify(config, null, 2)}\n`),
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
