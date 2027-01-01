/**
 * The official Bilibili API provider: video search, view metadata, playurl,
 * videoshot preview sprites, WBI-signed subtitle tracks, 6-minute protobuf
 * danmaku segments (with XML fallback), and WBI-signed comment threads.
 *
 * Anonymous by default with homepage cookie bootstrapping; an optional cookie
 * unlocks login-gated subtitles and higher-quality streams. Every request
 * refuses redirects, and credentials are sent only to the configured API host
 * — never to subtitle or image CDN hosts.
 */

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  AsyncSemaphore,
  BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN,
  BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES,
  BILIBILI_API_RESPONSE_MAX_BYTES,
  BILIBILI_BROWSER_HEADERS,
  BILIBILI_DEFAULT_USER_AGENT,
  BILIBILI_IMAGE_MAX_BYTES,
  BILIBILI_SUBTITLE_MAX_BYTES,
  CoalescedTask,
  KeyedCoalescedTasks,
  TLS_INTERCEPTION_CODES,
  TtlLruCache,
  assertAllowedMediaUrl,
  browserHeaders,
  buildApiUrl,
  cancelBody,
  expandHomePath,
  fetchWithRetry,
  isCredentialSafeUrl,
  isLoopbackHostname,
  isRedirectStatus,
  normalizeAllowedMediaHost,
  normalizeBaseUrlHostKey,
  readResponseBytesWithLimit,
  readResponseTextWithLimit,
  requestFailure,
  safeSlice,
  sleep,
  validateApiBaseUrl,
} from './http.ts'
import type { BrowserHeaderProfile, MediaUrlCheckOptions } from './http.ts'
import {
  businessError,
  decodeXmlEntities,
  hasRiskControlVoucher,
  mapComment,
  mapCommentRepliesData,
  mapCommentReply,
  mapCommentsData,
  mapDashPlayUrlData,
  mapPlayUrlData,
  mapSearchData,
  mapVideoData,
  mapVideoshotData,
  narrowEnvelope,
  parseDanmakuSegment,
  parseDanmakuXml,
  parseSubtitleCues,
  parseViewPoints,
  previewPicOf,
  resolveVideoPageTarget,
  selectSubtitleTrack,
  subtitleTracks,
  wbiKeysFromData,
} from './parsers.ts'
import type { WbiKeyPair } from './parsers.ts'
import type {
  BilibiliCommentRepliesResult,
  BilibiliCommentsResult,
  BilibiliCredentialScope,
  BilibiliDanmakuEntry,
  BilibiliDanmakuResult,
  BilibiliDashStream,
  BilibiliPlayUrlResult,
  BilibiliPlayerInfo,
  BilibiliSearchRequest,
  BilibiliSearchResult,
  BilibiliSubtitleCue,
  BilibiliSubtitlesResult,
  BilibiliVideoDetail,
} from './types.ts'
import { BilibiliError } from './types.ts'
import { wbiSign } from './wbi.ts'

export { BILIBILI_ERROR_CODES, BilibiliError } from './types.ts'
export type { BilibiliCredentialScope, BilibiliErrorCode } from './types.ts'

export {
  AsyncSemaphore,
  BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN,
  BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES,
  BILIBILI_API_RESPONSE_MAX_BYTES,
  BILIBILI_BROWSER_HEADERS,
  BILIBILI_DEFAULT_USER_AGENT,
  BILIBILI_IMAGE_MAX_BYTES,
  BILIBILI_SUBTITLE_MAX_BYTES,
  CoalescedTask,
  KeyedCoalescedTasks,
  TLS_INTERCEPTION_CODES,
  TtlLruCache,
  assertAllowedMediaUrl,
  browserHeaders,
  buildApiUrl,
  expandHomePath,
  isCredentialSafeUrl,
  isLoopbackHostname,
  isRedirectStatus,
  normalizeAllowedMediaHost,
  normalizeBaseUrlHostKey,
  requestFailure,
  safeSlice,
  validateApiBaseUrl,
} from './http.ts'
export type { BrowserHeaderProfile, MediaUrlCheckOptions } from './http.ts'
export {
  decodeXmlEntities,
  hasRiskControlVoucher,
  mapComment,
  mapCommentRepliesData,
  mapCommentReply,
  mapCommentsData,
  mapDashPlayUrlData,
  mapPlayUrlData,
  mapSearchData,
  mapVideoData,
  mapVideoshotData,
  parseDanmakuSegment,
  parseDanmakuXml,
  parseSubtitleCues,
  parseViewPoints,
  previewPicOf,
  resolveVideoPageTarget,
  selectSubtitleTrack,
  subtitleTracks,
} from './parsers.ts'

/** Provider registry id for the official API implementation. */
export const BILIBILI_PROVIDER_ID = 'bilibili-official'

/** Default API base URL. */
export const BILIBILI_DEFAULT_BASE_URL = 'https://api.bilibili.com'

/** Default per-request cooperative timeout (ms). */
export const BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** How long resolved WBI keys are reused before re-fetching from the nav API. */
export const BILIBILI_WBI_KEY_TTL_MS = 12 * 60 * 60 * 1000

/** The search endpoint hard ceiling on page size. */
export const BILIBILI_SEARCH_MAX_PAGE_SIZE = 50

/** Default subtitle language preference tag. */
export const BILIBILI_DEFAULT_SUBTITLE_LANGUAGE = 'zh-CN'

/** Homepage URL whose Set-Cookie supplies the anonymous buvid3 bootstrap. */
export const BILIBILI_COOKIE_BOOTSTRAP_URL = 'https://www.bilibili.com/'

/** Maximum 6-minute danmaku protobuf segments fetched per video part (180 minutes). */
export const BILIBILI_DANMAKU_MAX_SEGMENTS = 30

/** Bounded concurrency when fetching danmaku protobuf segments. */
export const BILIBILI_DANMAKU_CONCURRENCY = 5

/** In-memory TTL for cached per-cid danmaku datasets so offset pagination is instant. */
export const BILIBILI_DANMAKU_CACHE_TTL_MS = 5 * 60 * 1000

/** In-memory TTL for cached `/x/web-interface/view` video metadata and subtitle cue payloads. */
export const BILIBILI_VIDEO_CACHE_TTL_MS = 5 * 60 * 1000

/** In-memory TTL for cached `/x/player/wbi/v2` player metadata (subtitle tracks + view points). */
export const BILIBILI_PLAYER_CACHE_TTL_MS = 3 * 60 * 1000

/** In-memory TTL for cached video search pages. */
export const BILIBILI_SEARCH_CACHE_TTL_MS = 60 * 1000

/** Default cooldown applied to subsequent API requests after HTTP 412/429 or risk-control rejection (ms). */
export const BILIBILI_DEFAULT_RISK_COOLDOWN_MS = 1_500

const DANMAKU_CACHE_MAX_ENTRIES = 10
const VIDEO_CACHE_MAX_ENTRIES = 50
const PLAYER_CACHE_MAX_ENTRIES = 30
const SUBTITLE_CUES_CACHE_MAX_ENTRIES = 30
const SEARCH_CACHE_MAX_ENTRIES = 30
const ANON_COOKIE_STATE_TTL_MS = 24 * 60 * 60 * 1000
const BOOTSTRAP_MAX_TIMEOUT_MS = 5_000
const NAV_ALLOWED_BUSINESS_CODES: ReadonlySet<number> = new Set([-101])
const HEADER_CONTROL_CHARS = /[\r\n\0]/
const COOKIE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/

/**
 * Distinguish a full Cookie header (`SESSDATA=...; buvid3=...` or `name=value`)
 * from a bare SESSDATA token (including tokens that happen to end with Base64
 * `=` / `==` padding or contain non-key characters such as commas before `=`).
 */
export function isCookieHeaderFormat(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (trimmed.includes(';')) {
    const segments = trimmed.split(';').map(part => part.trim()).filter(part => part.length > 0)
    if (segments.length === 0) return false
    return segments.every(segment => {
      const eq = segment.indexOf('=')
      if (eq <= 0) return false
      return COOKIE_KEY_PATTERN.test(segment.slice(0, eq).trim())
    })
  }
  const eq = trimmed.indexOf('=')
  if (eq <= 0) return false
  const key = trimmed.slice(0, eq).trim()
  const val = trimmed.slice(eq + 1).trim()
  if (!COOKIE_KEY_PATTERN.test(key)) return false
  // Bare tokens with trailing Base64 `=` / `==` padding leave an empty or `=`-only right side.
  if (val.length === 0 || /^=+$/.test(val)) return false
  return true
}

/** Errors on a danmaku segment that must trip the circuit breaker immediately instead of hammering remaining segments. */
function isDanmakuFatalError(error: unknown): boolean {
  return error instanceof BilibiliError && (
    error.code === 'BILIBILI_RISK_CONTROL' ||
    error.code === 'BILIBILI_TLS_UNTRUSTED' ||
    error.code === 'BILIBILI_REDIRECT_REFUSED'
  )
}

/** Parse and validate a cookie file body (ignoring blank lines and `#` comments). */
function parseCookieFileContent(raw: string): string | undefined {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  const active: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue
    active.push(trimmed)
  }
  if (active.length === 0) return undefined
  if (active.length > 1) {
    throw new BilibiliError(
      'bilibili cookieFile must contain a single cookie line (blank lines and # comments are ignored)',
      'BILIBILI_BAD_REQUEST',
    )
  }
  return validateCookieHeaderValue(active[0]!)
}

/** Reject CR/LF/NUL control characters before a cookie enters HTTP headers. */
function validateCookieHeaderValue(value: string): string {
  if (HEADER_CONTROL_CHARS.test(value)) {
    throw new BilibiliError(
      'bilibili cookie contains invalid header control characters (CR/LF/NUL)',
      'BILIBILI_BAD_REQUEST',
    )
  }
  return value
}

/** Extract cookie key names already supplied by a user's full Cookie header. */
function cookieKeyNames(header: string): ReadonlySet<string> {
  const names = new Set<string>()
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    if (key.length > 0) names.add(key)
  }
  return names
}

/** True when baseUrl targets an official bilibili.com API host (eligible for homepage buvid3 bootstrap). */
function isOfficialBilibiliApiHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/\.+$/, '')
    return host === 'bilibili.com' || host.endsWith('.bilibili.com')
  } catch {
    return false
  }
}

/** Strictly non-sensitive anonymous cookie keys eligible for optional disk persistence (never SESSDATA/bili_jct). */
const PERSISTED_ANON_COOKIE_ALLOWLIST: ReadonlySet<string> = new Set([
  'buvid3',
  'buvid4',
  'b_nut',
  'b_lsid',
  '_uuid',
  'buvid_fp',
])

interface PersistedHostState {
  wbiKeyPair?: WbiKeyPair
  anonymousCookies?: Record<string, string>
  cookiesSavedAt?: number
}

interface PersistedHandshakeStore {
  version: 1
  hosts: Record<string, PersistedHostState>
}

/** Options for one provider instance; the plugin resolves the cookie. */
export interface BilibiliOfficialProviderOptions {
  /** API base URL; defaults to BILIBILI_DEFAULT_BASE_URL. */
  baseUrl?: string
  /** Optional Cookie header value resolved by the plugin from the environment. */
  cookie?: string
  /**
   * File holding a bare SESSDATA token or a full Cookie header. Re-read on
   * every request, so a rotated token applies without restarting the app; a
   * missing or unreadable file is ignored.
   */
  cookieFile?: string
  /** Environment variable naming the cookie, read when neither cookie nor cookieFile resolves. */
  cookieEnv?: string
  /** Optional async/sync dynamic cookie resolver checked after cookie/cookieFile/cookieEnv. */
  cookieResolver?: () => Promise<string | undefined> | string | undefined
  /**
   * Optional file path for persisting non-sensitive anonymous handshake state
   * (WBI keys + anonymous buvid3 jar) across process restarts. Never stores
   * user credentials (SESSDATA). Disabled by default when omitted.
   */
  stateFile?: string
  /** Optional override for short-lived response cache TTL (ms); set 0 to disable video/player/search caches. */
  cacheTtlMs?: number
  /** User-Agent header; defaults to BILIBILI_DEFAULT_USER_AGENT. */
  userAgent?: string
  /** Per-request timeout (ms); defaults to BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number
  /** Preferred subtitle language tag; exact match wins, else the first track. */
  subtitleLanguage?: string
  /** Epoch-milliseconds clock, injected for deterministic key-ttl tests. */
  now?: () => number
  /** Explicit test-only switch allowing non-allowlisted HTTP(S) media/subtitle hosts. */
  allowUntrustedMediaHosts?: boolean
  /** Optional additional trusted media/CDN domain suffixes. */
  allowedMediaHosts?: readonly string[]
  /**
   * Controls which endpoints attach optional user credentials (`SESSDATA`):
   * - `'minimal'` (default): `/nav` and `/videoshot` are strictly anonymous;
   *   `/view` and danmaku run anonymous-first (`/view` auto-upgrades to `SESSDATA`
   *   once on `-101`); `subtitles`, `playurl`, `comments`, and `search` attach
   *   `SESSDATA` when configured.
   * - `'all'`: attaches `SESSDATA` across standard API endpoints (except `/nav`
   *   and `/videoshot`).
   */
  credentialScope?: BilibiliCredentialScope
  /** Optional minimum spacing (ms) between outbound API requests; default 0 (disabled). */
  minRequestIntervalMs?: number
  /** Cooldown (ms) applied to subsequent API requests after HTTP 412/429 or risk control; default 1500. Set 0 to disable. */
  riskCooldownMs?: number
}

/**
 * The official provider. One instance per plugin; WBI keys, anonymous cookies,
 * video metadata, player data, subtitle cues, search pages, and danmaku are
 * cached with bounded LRU TTL and caller-isolated Promise coalescing.
 */
export class BilibiliOfficialProvider {
  readonly id = BILIBILI_PROVIDER_ID

  private wbiKeyPair: WbiKeyPair | undefined
  private readonly wbiKeyTask = new CoalescedTask<WbiKeyPair>()
  private readonly bootstrapTask = new CoalescedTask<void>()
  private readonly stateLoadTask = new CoalescedTask<void>()
  private stateLoaded = false
  private bootstrapAttempted = false
  private stateWriteChain: Promise<void> = Promise.resolve()
  private readonly apiPacerGate = new AsyncSemaphore(1)
  private lastApiDispatchAt = 0
  private riskCooldownUntil = 0
  private readonly danmakuCache: TtlLruCache<string, BilibiliDanmakuResult>
  private readonly danmakuTasks = new KeyedCoalescedTasks<string, BilibiliDanmakuResult>()
  private readonly videoCache: TtlLruCache<string, BilibiliVideoDetail>
  private readonly videoTasks = new KeyedCoalescedTasks<string, BilibiliVideoDetail>()
  private readonly playerDataCache: TtlLruCache<string, unknown>
  private readonly playerDataTasks = new KeyedCoalescedTasks<string, unknown>()
  private readonly subtitleCuesCache: TtlLruCache<string, readonly BilibiliSubtitleCue[]>
  private readonly subtitleCuesTasks = new KeyedCoalescedTasks<string, readonly BilibiliSubtitleCue[]>()
  private readonly searchCache: TtlLruCache<string, BilibiliSearchResult>
  private readonly searchTasks = new KeyedCoalescedTasks<string, BilibiliSearchResult>()
  private readonly anonymousCookies = new Map<string, string>()
  private anonymousCookiesSavedAt: number | undefined
  private anonStateEpoch = 0
  private readonly options: BilibiliOfficialProviderOptions

  constructor(options: BilibiliOfficialProviderOptions = {}) {
    this.options = options
    const clock = (): number => this.now()
    const videoTtl = options.cacheTtlMs ?? BILIBILI_VIDEO_CACHE_TTL_MS
    const playerTtl = options.cacheTtlMs ?? BILIBILI_PLAYER_CACHE_TTL_MS
    const searchTtl = options.cacheTtlMs ?? BILIBILI_SEARCH_CACHE_TTL_MS
    this.danmakuCache = new TtlLruCache<string, BilibiliDanmakuResult>(DANMAKU_CACHE_MAX_ENTRIES, BILIBILI_DANMAKU_CACHE_TTL_MS, clock)
    this.videoCache = new TtlLruCache<string, BilibiliVideoDetail>(VIDEO_CACHE_MAX_ENTRIES, videoTtl, clock)
    this.playerDataCache = new TtlLruCache<string, unknown>(PLAYER_CACHE_MAX_ENTRIES, playerTtl, clock)
    this.subtitleCuesCache = new TtlLruCache<string, readonly BilibiliSubtitleCue[]>(SUBTITLE_CUES_CACHE_MAX_ENTRIES, videoTtl, clock)
    this.searchCache = new TtlLruCache<string, BilibiliSearchResult>(SEARCH_CACHE_MAX_ENTRIES, searchTtl, clock)
  }

  /** Wait for any pending asynchronous handshake state persistence write (useful for clean shutdown/tests). */
  async flushState(): Promise<void> {
    await this.stateWriteChain
  }

  /** Always usable: anonymous access needs no credentials. */
  available(): boolean {
    return true
  }

  /** Search videos; drops rows without a bvid (ad slots) and strips markup. */
  async search(request: BilibiliSearchRequest, signal?: AbortSignal): Promise<BilibiliSearchResult> {
    const userCookie = await this.resolveEffectiveUserCookie()
    const cacheKey = JSON.stringify([this.authFingerprint(userCookie), request.keyword, request.page, request.pageSize, request.order ?? ''])
    const cached = this.searchCache.get(cacheKey)
    if (cached !== undefined) return cached
    return this.searchTasks.run(cacheKey, async (sharedSignal) => {
      await this.ensureAnonymousCookies(sharedSignal)
      const params: Record<string, string | number> = {
        search_type: 'video',
        keyword: request.keyword,
        page: request.page,
        page_size: request.pageSize,
      }
      if (request.order !== undefined) params.order = request.order
      let result: BilibiliSearchResult
      try {
        const data = await this.requestJson('/x/web-interface/search/type', params, sharedSignal, undefined, userCookie ?? null)
        result = mapSearchData(data, request.page, request.pageSize)
      } catch (error: unknown) {
        // B站会定向风控默认综合排序(totalrank),而 pubdate/dm 排序通常放行:
        // 仅当调用方未显式指定排序时,遇到风控自动降级为 pubdate 重试一次;
        // 显式指定排序(或降级后仍被风控)则原样抛出。
        if (request.order === undefined && error instanceof BilibiliError && error.code === 'BILIBILI_RISK_CONTROL') {
          await this.ensureAnonymousCookies(sharedSignal)
          const fallbackData = await this.requestJson('/x/web-interface/search/type', { ...params, order: 'pubdate' }, sharedSignal, undefined, userCookie ?? null)
          result = mapSearchData(fallbackData, request.page, request.pageSize)
        } else {
          throw error
        }
      }
      this.searchCache.set(cacheKey, result)
      return result
    }, signal)
  }

  /** Fetch one video full metadata (auth-isolated short TTL LRU + in-flight coalescing). */
  async video(request: { readonly bvid: string }, signal?: AbortSignal): Promise<BilibiliVideoDetail> {
    if (this.credentialScope() === 'all') {
      const userCookie = await this.resolveEffectiveUserCookie()
      const cacheKey = this.authFingerprint(userCookie) + '|' + request.bvid
      const cached = this.videoCache.get(cacheKey)
      if (cached !== undefined) return cached
      return this.videoTasks.run(cacheKey, async (sharedSignal) => {
        const data = await this.requestJson('/x/web-interface/view', { bvid: request.bvid }, sharedSignal, undefined, userCookie ?? null)
        const detail = mapVideoData(data, request.bvid)
        // Do not cache empty shell payloads (aid === 0 && cid === 0) that could poison downstream tools.
        if (detail.aid > 0 || detail.cid > 0) {
          this.videoCache.set(cacheKey, detail)
        }
        return detail
      }, signal)
    }

    const anonCacheKey = 'anon|' + request.bvid
    const anonCached = this.videoCache.get(anonCacheKey)
    if (anonCached !== undefined) return anonCached
    const userCookie = await this.resolveEffectiveUserCookie()
    const authCacheKey = userCookie !== undefined ? this.authFingerprint(userCookie) + '|' + request.bvid : undefined
    if (authCacheKey !== undefined) {
      const authCached = this.videoCache.get(authCacheKey)
      if (authCached !== undefined) return authCached
    }
    const taskKey = 'minimal|' + (authCacheKey ?? anonCacheKey)
    return this.videoTasks.run(taskKey, async (sharedSignal) => {
      const againAnon = this.videoCache.get(anonCacheKey)
      if (againAnon !== undefined) return againAnon
      if (authCacheKey !== undefined) {
        const againAuth = this.videoCache.get(authCacheKey)
        if (againAuth !== undefined) return againAuth
      }
      let data: unknown
      let usedAuth = false
      try {
        data = await this.requestJson('/x/web-interface/view', { bvid: request.bvid }, sharedSignal, undefined, null)
      } catch (error: unknown) {
        if (
          userCookie !== undefined &&
          error instanceof BilibiliError &&
          error.code === 'BILIBILI_LOGIN_REQUIRED'
        ) {
          data = await this.requestJson('/x/web-interface/view', { bvid: request.bvid }, sharedSignal, undefined, userCookie)
          usedAuth = true
        } else {
          throw error
        }
      }
      const detail = mapVideoData(data, request.bvid)
      // Do not cache empty shell payloads (aid === 0 && cid === 0) that could poison downstream tools.
      if (detail.aid > 0 || detail.cid > 0) {
        this.videoCache.set(usedAuth && authCacheKey !== undefined ? authCacheKey : anonCacheKey, detail)
      }
      return detail
    }, signal)
  }

  /** Resolve target part cid and duration: explicit cid wins, then 1-based page, else P1. */
  private resolvePageInfo(detail: BilibiliVideoDetail, cid?: number, page?: number): { readonly cid: number; readonly duration: number } {
    return resolveVideoPageTarget(detail, cid, page)
  }

  /**
   * Fetch one video's playable stream URL.
   * For qn >= 80 (1080P+) tries DASH first (fnval=16), because Bilibili only
   * exposes 1080P to logged-in non-VIP accounts via separate video+audio DASH
   * streams; falls back to single-segment durl mp4 when DASH is unavailable or
   * does not grant the requested quality. Lower qualities (<= 720P) stay on the
   * compact single-segment durl endpoint, keeping `bilibili_frames` extract
   * mode on single-file mp4 streams.
   */
  async playurl(request: { readonly bvid: string; readonly cid?: number; readonly page?: number; readonly qn?: number }, signal?: AbortSignal): Promise<BilibiliPlayUrlResult> {
    const detail = await this.video({ bvid: request.bvid }, signal)
    const target = this.resolvePageInfo(detail, request.cid, request.page)
    const qn = request.qn ?? 64
    if (qn >= 80) {
      try {
        const dashParams: Record<string, string | number> = {
          bvid: request.bvid,
          cid: target.cid,
          qn,
          fnval: 16,
          ...(qn >= 120 ? { fourk: 1 } : {}),
        }
        const dashData = await this.requestJson('/x/player/playurl', dashParams, signal)
        const mapped = this.preferAllowedPlayUrl(
          mapDashPlayUrlData(dashData, request.bvid, target.cid, target.duration, qn),
        )
        if ((mapped.video?.id ?? mapped.quality) >= qn) {
          return mapped
        }
      } catch (error: unknown) {
        if (signal?.aborted === true) throw error
        if (error instanceof BilibiliError && (
          error.code === 'BILIBILI_RISK_CONTROL' ||
          error.code === 'BILIBILI_REDIRECT_REFUSED' ||
          error.code === 'BILIBILI_NOT_FOUND' ||
          error.code === 'BILIBILI_LOGIN_REQUIRED'
        )) {
          throw error
        }
      }
    }
    const data = await this.requestJson('/x/player/playurl', {
      bvid: request.bvid,
      cid: target.cid,
      qn,
      fnval: 0,
      platform: 'html5',
      high_quality: 1,
    }, signal)
    const mapped = mapPlayUrlData(data, request.bvid, target.cid)
    return this.preferAllowedPlayUrl(mapped)
  }

  /** Promote the first media-allowlisted URL to primary (normalizing default-port http->https) while keeping remaining candidates in backupUrls. */
  private preferAllowedCandidates(
    url: string,
    backupUrls?: readonly string[],
  ): { readonly url: string; readonly backupUrls?: readonly string[] } {
    const mediaOptions = this.mediaUrlOptions()
    const allCandidates = [url, ...(backupUrls ?? [])]
    const trusted: string[] = []
    const untrusted: string[] = []
    const seen = new Set<string>()
    for (const candidate of allCandidates) {
      try {
        const normalized = assertAllowedMediaUrl(candidate, mediaOptions).toString()
        if (!seen.has(normalized)) {
          seen.add(normalized)
          trusted.push(normalized)
        }
      } catch {
        if (!seen.has(candidate)) {
          seen.add(candidate)
          untrusted.push(candidate)
        }
      }
    }
    if (trusted.length === 0) {
      return backupUrls !== undefined && backupUrls.length > 0 ? { url, backupUrls } : { url }
    }
    const [primary, ...restTrusted] = trusted
    const backups = [...restTrusted, ...untrusted]
    return {
      url: primary!,
      ...(backups.length > 0 ? { backupUrls: backups } : {}),
    }
  }

  /** Apply media-host allowlist promotion and http->https normalization to one DASH stream track. */
  private preferAllowedDashStream(stream: BilibiliDashStream): BilibiliDashStream {
    const promoted = this.preferAllowedCandidates(stream.url, stream.backupUrls)
    const { backupUrls: _prevBackups, ...rest } = stream
    return {
      ...rest,
      url: promoted.url,
      ...(promoted.backupUrls !== undefined ? { backupUrls: promoted.backupUrls } : {}),
    }
  }

  /** Promote the first media-allowlisted candidate URL to primary (normalizing default-port http->https) across durl and DASH video/audio streams while keeping remaining candidates in backupUrls. */
  private preferAllowedPlayUrl(result: BilibiliPlayUrlResult): BilibiliPlayUrlResult {
    const video = result.video === undefined ? undefined : this.preferAllowedDashStream(result.video)
    const audio = result.audio === undefined ? undefined : this.preferAllowedDashStream(result.audio)
    const top = video !== undefined
      ? { url: video.url, ...(video.backupUrls !== undefined ? { backupUrls: video.backupUrls } : {}) }
      : this.preferAllowedCandidates(result.url, result.backupUrls)
    return {
      bvid: result.bvid,
      cid: result.cid,
      url: top.url,
      ...(top.backupUrls !== undefined ? { backupUrls: top.backupUrls } : {}),
      quality: result.quality,
      size: result.size,
      ...(video === undefined ? {} : { video }),
      ...(audio === undefined ? {} : { audio }),
      ...(result.acceptQuality === undefined ? {} : { acceptQuality: result.acceptQuality }),
    }
  }

  /**
   * Fetch preview sprite sheet metadata from `/x/player/videoshot`.
   * Runs strictly anonymous (never attaches user SESSDATA) and falls back to an
   * empty object when a video has no generated videoshot sprite.
   */
  async playerInfo(request: { readonly bvid: string; readonly cid: number }, signal?: AbortSignal): Promise<BilibiliPlayerInfo> {
    await this.ensureAnonymousCookies(signal)
    try {
      const data = await this.requestJson('/x/player/videoshot', {
        bvid: request.bvid,
        cid: request.cid,
        index: 1,
      }, signal, undefined, null)
      return mapVideoshotData(data, this.mediaUrlOptions())
    } catch (error: unknown) {
      if (signal?.aborted === true) throw error
      return {}
    }
  }

  /** Fetch raw bytes from an image CDN (sprite/cover); enforces media URL allowlist and 16 MiB byte limit. */
  async fetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const checkedUrl = assertAllowedMediaUrl(url, this.mediaUrlOptions())
    const absolute = checkedUrl.toString()
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response
    try {
      response = await fetchWithRetry(absolute, { redirect: 'manual', headers: browserHeaders(this.userAgent(), { 'sec-fetch-dest': 'image' }, 'media') }, timeoutMs, signal)
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, absolute, 'bilibili image fetch failed')
    }
    if (isRedirectStatus(response.status)) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused an image redirect (HTTP ' + String(response.status) + ')', 'BILIBILI_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      cancelBody(response)
      throw new BilibiliError('bilibili image returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    return readResponseBytesWithLimit(response, BILIBILI_IMAGE_MAX_BYTES, absolute, 'bilibili image read failed', signal)
  }

  /** WBI-signed player metadata for one video page (used for subtitle tracks and view points). */
  private async playerData(bvid: string, cid: number, signal?: AbortSignal): Promise<unknown> {
    const userCookie = await this.resolveEffectiveUserCookie()
    const cacheKey = this.authFingerprint(userCookie) + '|' + bvid + '|' + String(cid)
    const cached = this.playerDataCache.get(cacheKey)
    if (cached !== undefined) return cached
    return this.playerDataTasks.run(cacheKey, async (sharedSignal) => {
      await this.ensureAnonymousCookies(sharedSignal)
      const data = await this.requestWbiJson('/x/player/wbi/v2', { bvid, cid }, sharedSignal, userCookie ?? null)
      this.playerDataCache.set(cacheKey, data)
      return data
    }, signal)
  }

  /**
   * Fetch one video subtitle transcript: view for the default cid,
   * WBI-signed player for the track list (and chapter view_points), then the
   * selected track JSON from its CDN host.
   */
  async subtitles(request: { readonly bvid: string; readonly cid?: number; readonly page?: number; readonly language?: string }, signal?: AbortSignal): Promise<BilibiliSubtitlesResult> {
    const detail = await this.video({ bvid: request.bvid }, signal)
    const target = this.resolvePageInfo(detail, request.cid, request.page)
    const data = await this.playerData(request.bvid, target.cid, signal)
    const viewPoints = parseViewPoints(data)
    const tracks = subtitleTracks(data, this.mediaUrlOptions())
    const track = selectSubtitleTrack(tracks, request.language ?? this.options.subtitleLanguage ?? BILIBILI_DEFAULT_SUBTITLE_LANGUAGE)
    const cues = await this.fetchSubtitleCues(track.url, signal)
    return {
      bvid: request.bvid,
      cid: target.cid,
      language: track.language,
      trackCount: tracks.length,
      cues,
      transcript: cues.map(cue => cue.content).join('\n'),
      ...(viewPoints.length > 0 ? { viewPoints } : {}),
    }
  }

  /**
   * Fetch every danmaku of one video page.
   *
   * The XML list endpoint (`x/v1/dm/list.so`) only returns the first ~600
   * lines, so the complete stream comes from the player's 6-minute protobuf
   * segments (`x/v2/dm/web/seg.so`, segment_index 1..N). Fatal risk-control,
   * TLS, or redirect errors trip a circuit breaker immediately so remaining
   * segments are not hammered; XML fallback runs only when segments fail with
   * non-fatal errors and produce zero entries.
   */
  async danmaku(request: { readonly bvid: string; readonly cid?: number; readonly page?: number }, signal?: AbortSignal): Promise<BilibiliDanmakuResult> {
    await this.ensureAnonymousCookies(signal)
    const dmUserCookie = this.credentialScope() === 'all' ? await this.resolveEffectiveUserCookie() : undefined
    const detail = await this.video({ bvid: request.bvid }, signal)
    const target = this.resolvePageInfo(detail, request.cid, request.page)
    const cid = target.cid
    const cacheKey = this.authFingerprint(dmUserCookie) + '|' + String(cid)
    const cached = this.danmakuCache.get(cacheKey)
    if (cached !== undefined) {
      return { ...cached, bvid: request.bvid, title: detail.title }
    }

    return this.danmakuTasks.run(cacheKey, async (sharedSignal) => {
      const totalSegments = Math.max(Math.ceil(target.duration / 360), 1)
      const segmentCount = Math.min(totalSegments, BILIBILI_DANMAKU_MAX_SEGMENTS)
      const cappedAtSec = totalSegments > BILIBILI_DANMAKU_MAX_SEGMENTS ? BILIBILI_DANMAKU_MAX_SEGMENTS * 360 : undefined
      const segmentResults: (BilibiliDanmakuEntry[] | undefined)[] = new Array(segmentCount)
      const breaker = new AbortController()
      const workerSignal = AbortSignal.any([sharedSignal, breaker.signal])
      let fatalError: unknown
      let incomplete = false
      let nextIndex = 0
      const workerCount = Math.min(BILIBILI_DANMAKU_CONCURRENCY, segmentCount)
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          if (sharedSignal.aborted) throw sharedSignal.reason
          if (breaker.signal.aborted) break
          const slot = nextIndex++
          if (slot >= segmentCount) break
          try {
            const bytes = await this.fetchBinary('/x/v2/dm/web/seg.so', {
              type: 1,
              oid: cid,
              pid: detail.aid,
              segment_index: slot + 1,
            }, workerSignal, dmUserCookie ?? null)
            segmentResults[slot] = parseDanmakuSegment(bytes)
          } catch (error: unknown) {
            if (sharedSignal.aborted) throw error
            if (isDanmakuFatalError(error)) {
              if (fatalError === undefined) fatalError = error
              breaker.abort(error)
              break
            }
            if (breaker.signal.aborted) break
            incomplete = true
          }
        }
      })
      await Promise.all(workers)
      if (sharedSignal.aborted) throw sharedSignal.reason
      if (fatalError !== undefined) throw fatalError

      let entries: BilibiliDanmakuEntry[] = []
      for (const part of segmentResults) {
        if (part !== undefined) entries.push(...part)
      }

      if (entries.length === 0 && incomplete) {
        const xml = await this.fetchText('/x/v1/dm/list.so', { oid: cid }, sharedSignal, dmUserCookie ?? null)
        return {
          bvid: request.bvid,
          cid,
          title: detail.title,
          entries: parseDanmakuXml(xml),
          incomplete: true,
        }
      }

      // Anonymous `/x/v2/dm/web/seg.so` applies weight filtering that can drop ~50% of danmaku
      // on smaller videos, whereas `/x/v1/dm/list.so` returns the full live pool (up to ~1200 lines).
      // When an anonymous seg.so fetch returns noticeably fewer entries than view.stat.danmaku and
      // fits within the XML pool window, supplement once with list.so and keep whichever has more.
      if (
        !incomplete &&
        dmUserCookie === undefined &&
        detail.danmaku > 0 &&
        entries.length < 1000 &&
        entries.length < Math.floor(detail.danmaku * 0.85)
      ) {
        try {
          const xml = await this.fetchText('/x/v1/dm/list.so', { oid: cid }, sharedSignal, null)
          const xmlEntries = parseDanmakuXml(xml)
          if (xmlEntries.length > entries.length) {
            entries = xmlEntries
          }
        } catch (error: unknown) {
          if (sharedSignal.aborted) throw error
          // Non-fatal supplement failure keeps the already-parsed seg.so entries intact.
        }
      }

      entries.sort((a, b) => a.time - b.time)
      const outcome: BilibiliDanmakuResult = {
        bvid: request.bvid,
        cid,
        title: detail.title,
        entries,
        ...(incomplete ? { incomplete: true } : {}),
        ...(cappedAtSec === undefined ? {} : { cappedAtSec }),
      }
      if (!incomplete) {
        this.danmakuCache.set(cacheKey, outcome)
      }
      return outcome
    }, signal)
  }

  /** Fetch one cursor page of top-level comments (WBI-signed main endpoint). */
  async comments(
    request: { readonly bvid?: string; readonly oid?: number; readonly mode?: 'hot' | 'time'; readonly offset?: string },
    signal?: AbortSignal,
  ): Promise<BilibiliCommentsResult> {
    await this.ensureAnonymousCookies(signal)
    const resolved = await this.resolveAid(request, signal)
    const offset = request.offset ?? ''
    const data = await this.requestWbiJson('/x/v2/reply/wbi/main', {
      oid: resolved.aid,
      type: 1,
      mode: request.mode === 'time' ? 2 : 3,
      pagination_str: JSON.stringify({ offset }),
      plat: 1,
      web_location: 1315875,
    }, signal)
    return mapCommentsData(data, resolved.bvid, resolved.aid, offset.length === 0)
  }

  /** Fetch one page of replies under a root comment. */
  async commentReplies(
    request: { readonly bvid?: string; readonly oid?: number; readonly root: string; readonly page?: number; readonly pageSize?: number },
    signal?: AbortSignal,
  ): Promise<BilibiliCommentRepliesResult> {
    await this.ensureAnonymousCookies(signal)
    const resolved = await this.resolveAid(request, signal)
    const page = request.page ?? 1
    const pageSize = request.pageSize ?? 20
    const data = await this.requestJson('/x/v2/reply/reply', {
      type: 1,
      oid: resolved.aid,
      root: request.root,
      pn: page,
      ps: pageSize,
    }, signal)
    return mapCommentRepliesData(data, resolved.aid, request.root, page)
  }

  /** Resolve the numeric aid from either an explicit oid or a bvid. */
  private async resolveAid(
    request: { readonly bvid?: string; readonly oid?: number },
    signal?: AbortSignal,
  ): Promise<{ bvid: string; aid: number }> {
    if (request.oid !== undefined) {
      return { bvid: request.bvid ?? '', aid: request.oid }
    }
    const bvid = request.bvid?.trim() ?? ''
    if (bvid.length === 0) throw new BilibiliError('comments need a bvid or an oid', 'BILIBILI_BAD_REQUEST')
    const detail = await this.video({ bvid }, signal)
    return { bvid, aid: detail.aid }
  }

  /** Fetch one text body (danmaku XML) from the API host, preserving cookies on HTTPS/loopback only. */
  private async fetchText(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    resolvedCookie?: string | null,
  ): Promise<string> {
    const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params)
    await this.paceApiRequest(signal)
    const userCookie = resolvedCookie === undefined ? await this.resolveCookie() : (resolvedCookie ?? undefined)
    const reqAnonEpoch = this.anonStateEpoch
    const cookie = isCredentialSafeUrl(url) ? this.cookieHeader(userCookie) : undefined
    const headers = browserHeaders(this.userAgent(), { accept: 'text/xml,application/xml,*/*' })
    if (cookie !== undefined) headers.cookie = cookie
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response
    try {
      response = await fetchWithRetry(url, { redirect: 'manual', headers }, timeoutMs, signal)
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
    if (isRedirectStatus(response.status)) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      cancelBody(response)
      if (response.status === 412) {
        this.invalidateAnonymousRiskState(reqAnonEpoch)
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)', 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 })
      }
      if (response.status === 429) {
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili rate limited the request (HTTP 429)', 'BILIBILI_RISK_CONTROL')
      }
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    if (this.captureCookies(response)) {
      this.schedulePersistState()
    }
    return readResponseTextWithLimit(response, BILIBILI_API_RESPONSE_MAX_BYTES, url, 'bilibili text read failed', signal)
  }

  /** Sign parameters with WBI keys and automatically refresh keys once on -352 risk-control rejection. */
  private async requestWbiJson(
    path: string,
    rawParams: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    resolvedCookie?: string | null,
  ): Promise<unknown> {
    const pair = await this.resolveWbiKeys(signal)
    const signed = wbiSign(rawParams, pair.imgKey, pair.subKey, this.nowSec())
    try {
      return await this.requestJson(path, signed, signal, undefined, resolvedCookie)
    } catch (error: unknown) {
      if (error instanceof BilibiliError && error.bilibiliCode === -352) {
        if (this.wbiKeyPair === pair) this.wbiKeyPair = undefined
        await this.ensureAnonymousCookies(signal)
        const fresh = await this.resolveWbiKeys(signal, true)
        const resigned = wbiSign(rawParams, fresh.imgKey, fresh.subKey, this.nowSec())
        try {
          return await this.requestJson(path, resigned, signal, undefined, resolvedCookie)
        } catch (retryError: unknown) {
          if (retryError instanceof BilibiliError && retryError.code === 'BILIBILI_RISK_CONTROL') {
            this.recordRiskCooldown()
          }
          throw retryError
        }
      }
      throw error
    }
  }

  /**
   * One GET against the API host, returning the envelope data on code 0.
   * Refuses any redirect (credential-bearing requests must never follow one),
   * detects silent `v_voucher` risk-control responses, and rejects non-JSON
   * bodies and non-zero business codes (except explicitly allowlisted codes).
   */
  private async requestJson(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    allowedBusinessCodes?: ReadonlySet<number>,
    resolvedCookie?: string | null,
  ): Promise<unknown> {
    const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params)
    await this.paceApiRequest(signal)
    const userCookie = resolvedCookie === undefined ? await this.resolveCookie() : (resolvedCookie ?? undefined)
    const reqAnonEpoch = this.anonStateEpoch
    const credentialSafe = isCredentialSafeUrl(url)
    const cookie = credentialSafe ? this.cookieHeader(userCookie) : undefined
    const headers = browserHeaders(this.userAgent(), { accept: 'application/json' })
    if (cookie !== undefined) headers.cookie = cookie
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response
    try {
      response = await fetchWithRetry(url, { redirect: 'manual', headers }, timeoutMs, signal)
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
    if (isRedirectStatus(response.status)) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED')
    }
    const rawText = await readResponseTextWithLimit(response, BILIBILI_API_RESPONSE_MAX_BYTES, url, 'bilibili JSON read failed', signal)
    let body: unknown
    try {
      body = JSON.parse(rawText)
    } catch (cause: unknown) {
      if (!response.ok) {
        const snippet = safeSlice(rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 160)
        const detail = snippet.length > 0 ? ': ' + snippet : ''
        if (response.status === 412) {
          this.invalidateAnonymousRiskState(reqAnonEpoch)
          this.recordRiskCooldown()
          throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { cause, bilibiliCode: -412 })
        }
        if (response.status === 429) {
          this.recordRiskCooldown()
          throw new BilibiliError('bilibili rate limited the request (HTTP 429)' + detail, 'BILIBILI_RISK_CONTROL', { cause })
        }
        throw new BilibiliError('bilibili returned HTTP ' + String(response.status) + detail, 'BILIBILI_REQUEST_FAILED', { cause })
      }
      throw new BilibiliError('bilibili response was not JSON (HTTP ' + String(response.status) + ')', 'BILIBILI_BAD_RESPONSE', { cause })
    }
    if (!response.ok && (typeof body !== 'object' || body === null || Array.isArray(body) || typeof (body as Record<string, unknown>).code !== 'number')) {
      const snippet = safeSlice(rawText.replace(/\s+/g, ' ').trim(), 160)
      const detail = snippet.length > 0 ? ': ' + snippet : ''
      if (response.status === 412) {
        this.invalidateAnonymousRiskState(reqAnonEpoch)
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 })
      }
      if (response.status === 429) {
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili rate limited the request (HTTP 429)' + detail, 'BILIBILI_RISK_CONTROL')
      }
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status) + detail, 'BILIBILI_REQUEST_FAILED')
    }
    const envelope = narrowEnvelope(body)
    // nav 在未登录时返回 -101, 但 data.wbi_img 仍然可用 —— 仅显式放行白名单业务码(-101),
    // 不吞掉 -412/-352/-799 或非 2xx HTTP 错误。
    const codeAllowed = envelope.code === 0 || (allowedBusinessCodes?.has(envelope.code) ?? false)
    if (!codeAllowed) {
      if (envelope.code === -352 || envelope.code === -412) {
        this.invalidateAnonymousRiskState(reqAnonEpoch)
        if (envelope.code === -412 || response.status === 412) this.recordRiskCooldown()
      } else if (envelope.code === -799 || envelope.code === -509) {
        this.recordRiskCooldown()
      } else if (response.status === 412) {
        this.invalidateAnonymousRiskState(reqAnonEpoch)
        this.recordRiskCooldown()
        const detail = envelope.message.length > 0 ? ': ' + envelope.message : ''
        throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 })
      }
      if (response.status === 429) {
        this.recordRiskCooldown()
        const mapped = businessError(envelope)
        if (mapped.code === 'BILIBILI_RISK_CONTROL') throw mapped
        const detail = envelope.message.length > 0 ? ': ' + envelope.message : ''
        throw new BilibiliError('bilibili rate limited the request (HTTP 429)' + detail, 'BILIBILI_RISK_CONTROL')
      }
      if (envelope.code === -101 && !credentialSafe) {
        const configuredCookie = userCookie ?? await this.resolveCookie()
        if (configuredCookie !== undefined && configuredCookie.length > 0) {
          const baseErr = businessError(envelope)
          throw new BilibiliError(
            baseErr.message + ' (configured credentials were omitted because baseUrl uses non-loopback plain HTTP; switch baseUrl to HTTPS or a loopback host)',
            'BILIBILI_LOGIN_REQUIRED',
            { bilibiliCode: -101 },
          )
        }
      }
      throw businessError(envelope)
    }
    if (!response.ok) {
      if (response.status === 412) {
        this.invalidateAnonymousRiskState(reqAnonEpoch)
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)', 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 })
      }
      if (response.status === 429) {
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili rate limited the request (HTTP 429)', 'BILIBILI_RISK_CONTROL')
      }
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    if (envelope.code === 0 && hasRiskControlVoucher(envelope.data)) {
      this.invalidateAnonymousRiskState(reqAnonEpoch)
      this.recordRiskCooldown()
      throw new BilibiliError('bilibili risk control returned a verification voucher (v_voucher)', 'BILIBILI_RISK_CONTROL')
    }
    if (this.captureCookies(response)) {
      this.schedulePersistState()
    }
    return envelope.data
  }

  /** Fetch one binary body (danmaku protobuf) from the API host. */
  private async fetchBinary(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    resolvedCookie?: string | null,
  ): Promise<Uint8Array> {
    const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params)
    await this.paceApiRequest(signal)
    const userCookie = resolvedCookie === undefined ? await this.resolveCookie() : (resolvedCookie ?? undefined)
    const reqAnonEpoch = this.anonStateEpoch
    const cookie = isCredentialSafeUrl(url) ? this.cookieHeader(userCookie) : undefined
    const headers = browserHeaders(this.userAgent(), { accept: '*/*' })
    if (cookie !== undefined) headers.cookie = cookie
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response
    try {
      response = await fetchWithRetry(url, { redirect: 'manual', headers }, timeoutMs, signal)
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
    if (isRedirectStatus(response.status)) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED')
    }
    if (response.status === 304) {
      cancelBody(response)
      return new Uint8Array()
    }
    if (!response.ok) {
      cancelBody(response)
      if (response.status === 412) {
        this.invalidateAnonymousRiskState(reqAnonEpoch)
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)', 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 })
      }
      if (response.status === 429) {
        this.recordRiskCooldown()
        throw new BilibiliError('bilibili rate limited the request (HTTP 429)', 'BILIBILI_RISK_CONTROL')
      }
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    if (this.captureCookies(response)) {
      this.schedulePersistState()
    }
    return readResponseBytesWithLimit(response, BILIBILI_API_RESPONSE_MAX_BYTES, url, 'bilibili binary read failed', signal)
  }

  /** Resolve the WBI key pair, reusing a fresh cached/persisted pair and coalescing concurrent nav requests (strictly anonymous). */
  private async resolveWbiKeys(signal?: AbortSignal, bypassDisk = false): Promise<WbiKeyPair> {
    if (!bypassDisk) await this.ensurePersistedStateLoaded(signal)
    const cached = this.wbiKeyPair
    const now = this.now()
    if (cached !== undefined && now - cached.fetchedAt >= 0 && now - cached.fetchedAt < BILIBILI_WBI_KEY_TTL_MS) return cached
    return this.wbiKeyTask.run(async (sharedSignal) => {
      const data = await this.requestJson('/x/web-interface/nav', {}, sharedSignal, NAV_ALLOWED_BUSINESS_CODES, null)
      const pair = wbiKeysFromData(data, this.now())
      this.wbiKeyPair = pair
      this.schedulePersistState()
      return pair
    }, signal)
  }

  /**
   * Fetch one subtitle track JSON cue file from its CDN host. Deliberately
   * sends no cookie: the API credential is scoped to the API host only.
   * Enforces media URL allowlist and a 10 MiB streaming byte ceiling.
   */
  private async fetchSubtitleCues(rawUrl: string, signal?: AbortSignal): Promise<readonly BilibiliSubtitleCue[]> {
    const url = assertAllowedMediaUrl(rawUrl, this.mediaUrlOptions()).toString()
    const cached = this.subtitleCuesCache.get(url)
    if (cached !== undefined) return cached
    return this.subtitleCuesTasks.run(url, async (sharedSignal) => {
      const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
      let response: Response
      try {
        response = await fetchWithRetry(url, { redirect: 'manual', headers: browserHeaders(this.userAgent(), { accept: 'application/json', 'sec-fetch-mode': 'cors' }, 'media') }, timeoutMs, sharedSignal)
      } catch (cause: unknown) {
        if (sharedSignal.aborted) throw cause
        throw requestFailure(cause, url, 'bilibili subtitle fetch failed')
      }
      if (isRedirectStatus(response.status)) {
        cancelBody(response)
        throw new BilibiliError('bilibili refused a subtitle redirect (HTTP ' + String(response.status) + ')', 'BILIBILI_REDIRECT_REFUSED')
      }
      if (!response.ok) {
        cancelBody(response)
        throw new BilibiliError('bilibili subtitle CDN returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
      }
      const rawText = await readResponseTextWithLimit(response, BILIBILI_SUBTITLE_MAX_BYTES, url, 'bilibili subtitle read failed', sharedSignal)
      let body: unknown
      try {
        body = JSON.parse(rawText)
      } catch (cause: unknown) {
        throw new BilibiliError('bilibili subtitle response was not JSON (HTTP ' + String(response.status) + ')', 'BILIBILI_BAD_RESPONSE', { cause })
      }
      const cues = parseSubtitleCues(body)
      this.subtitleCuesCache.set(url, cues)
      return cues
    }, signal)
  }

  /**
   * Bootstrap the anonymous buvid3 cookie from the homepage once per
   * instance (coalesced across concurrent callers without sharing AbortSignals).
   * Skips direct homepage probing when baseUrl points at a non-official proxy.
   */
  private async ensureAnonymousCookies(signal?: AbortSignal): Promise<void> {
    await this.ensurePersistedStateLoaded(signal)
    if (this.anonymousCookies.has('buvid3') || this.bootstrapAttempted) return
    const baseUrl = (this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL).trim()
    if (!isOfficialBilibiliApiHost(baseUrl)) {
      this.bootstrapAttempted = true
      return
    }
    const timeoutMs = Math.min(this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS, BOOTSTRAP_MAX_TIMEOUT_MS)
    await this.bootstrapTask.run(async (sharedSignal) => {
      if (this.anonymousCookies.has('buvid3') || this.bootstrapAttempted) return
      try {
        const response = await fetchWithRetry(BILIBILI_COOKIE_BOOTSTRAP_URL, {
          redirect: 'manual',
          headers: browserHeaders(this.userAgent(), {}, 'navigate'),
        }, timeoutMs, sharedSignal)
        const changed = this.captureCookies(response)
        cancelBody(response)
        this.bootstrapAttempted = true
        if (changed) {
          this.schedulePersistState()
        }
      } catch (error: unknown) {
        if (sharedSignal.aborted) throw error
        // Mark attempted so unreachable/TLS-intercepted homepages do not stall every subsequent request.
        this.bootstrapAttempted = true
      }
    }, signal)
  }

  /** Clear risk-flagged anonymous cookies (both in memory and in stateFile) so future requests re-bootstrap cleanly. */
  private invalidateAnonymousRiskState(expectedEpoch?: number): void {
    if (expectedEpoch !== undefined && this.anonStateEpoch !== expectedEpoch) return
    const hadAnon = this.anonymousCookies.size > 0 || this.anonymousCookiesSavedAt !== undefined
    this.anonStateEpoch += 1
    this.anonymousCookies.clear()
    this.anonymousCookiesSavedAt = undefined
    this.bootstrapAttempted = false
    if (hadAnon || this.resolvedStateFile() !== undefined) {
      this.schedulePersistState({ clearAnonCookies: true })
    }
  }

  /** Merge only allowlisted non-sensitive anonymous Set-Cookie values into the jar (never captures SESSDATA/bili_jct). */
  private captureCookies(response: Response): boolean {
    let changed = false
    let buvid3Changed = false
    for (const line of response.headers.getSetCookie()) {
      const match = /^([A-Za-z0-9_.-]+)=([^;]*)/.exec(line)
      if (match === null) continue
      const name = match[1] ?? ''
      const value = match[2] ?? ''
      if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && value.length > 0) {
        if (this.anonymousCookies.get(name) !== value) {
          this.anonymousCookies.set(name, value)
          changed = true
          if (name === 'buvid3') buvid3Changed = true
        }
      }
    }
    if (changed) {
      // Advance anonStateEpoch so stale in-flight risk responses cannot clear freshly rotated cookies.
      this.anonStateEpoch += 1
      // Only refresh the 24h TTL anchor when buvid3 itself changed (or no anchor exists yet).
      if (buvid3Changed || this.anonymousCookiesSavedAt === undefined) {
        this.anonymousCookiesSavedAt = this.now()
      }
    }
    return changed
  }

  /** Normalized API host key used to isolate persisted handshake state across baseUrls. */
  private stateHostKey(): string {
    return normalizeBaseUrlHostKey(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL)
  }

  /** Resolved stateFile path with leading `~/` expanded, or undefined when disabled. */
  private resolvedStateFile(): string | undefined {
    const raw = this.options.stateFile?.trim()
    if (raw === undefined || raw.length === 0) return undefined
    return expandHomePath(raw)
  }

  /** Load optional persisted non-sensitive handshake state (WBI keys + anonymous buvid3) once asynchronously. */
  private async ensurePersistedStateLoaded(signal?: AbortSignal): Promise<void> {
    const stateFile = this.resolvedStateFile()
    if (this.stateLoaded || stateFile === undefined) return
    await this.stateLoadTask.run(async (sharedSignal) => {
      if (this.stateLoaded) return
      // Serialize initial disk load behind any already-queued writes (e.g. a 412 risk-control
      // clear scheduled by video() before the first search/comments call) without spinning on
      // concurrent future writes; anonStateEpoch guards against concurrent updates during readFile.
      await this.stateWriteChain
      if (sharedSignal.aborted) throw sharedSignal.reason
      const loadEpoch = this.anonStateEpoch
      try {
        const raw = await readFile(stateFile, 'utf8')
        const parsed = JSON.parse(raw) as Partial<PersistedHandshakeStore>
        if (parsed.version !== 1 || typeof parsed.hosts !== 'object' || parsed.hosts === null) return
        const entry = parsed.hosts[this.stateHostKey()]
        if (entry === undefined || typeof entry !== 'object' || entry === null) return
        const now = this.now()
        if (
          this.wbiKeyPair === undefined &&
          entry.wbiKeyPair !== undefined &&
          typeof entry.wbiKeyPair.imgKey === 'string' &&
          typeof entry.wbiKeyPair.subKey === 'string' &&
          typeof entry.wbiKeyPair.fetchedAt === 'number' &&
          entry.wbiKeyPair.imgKey.length > 0 &&
          entry.wbiKeyPair.subKey.length > 0 &&
          entry.wbiKeyPair.imgKey.length + entry.wbiKeyPair.subKey.length >= 64 &&
          now - entry.wbiKeyPair.fetchedAt >= 0 &&
          now - entry.wbiKeyPair.fetchedAt < BILIBILI_WBI_KEY_TTL_MS
        ) {
          this.wbiKeyPair = {
            imgKey: entry.wbiKeyPair.imgKey,
            subKey: entry.wbiKeyPair.subKey,
            fetchedAt: entry.wbiKeyPair.fetchedAt,
          }
        }
        if (
          this.anonStateEpoch === loadEpoch &&
          !this.anonymousCookies.has('buvid3') &&
          entry.anonymousCookies !== undefined &&
          typeof entry.anonymousCookies === 'object' &&
          entry.anonymousCookies !== null &&
          typeof entry.cookiesSavedAt === 'number' &&
          now - entry.cookiesSavedAt >= 0 &&
          now - entry.cookiesSavedAt < ANON_COOKIE_STATE_TTL_MS
        ) {
          let loadedAny = false
          let loadedBuvid3 = false
          for (const [name, value] of Object.entries(entry.anonymousCookies)) {
            if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && typeof value === 'string' && value.length > 0 && !this.anonymousCookies.has(name)) {
              this.anonymousCookies.set(name, value)
              loadedAny = true
              if (name === 'buvid3') loadedBuvid3 = true
            }
          }
          if (loadedAny) {
            this.anonStateEpoch += 1
            if (loadedBuvid3 || this.anonymousCookiesSavedAt === undefined) {
              this.anonymousCookiesSavedAt = entry.cookiesSavedAt
            }
          }
        }
      } catch {
        // Missing, unreadable, or corrupt state files degrade silently to memory.
      } finally {
        this.stateLoaded = true
      }
    }, signal)
  }

  /** Enqueue an atomic, non-blocking write of non-sensitive handshake state (never persists user SESSDATA). */
  private schedulePersistState(options: { readonly clearAnonCookies?: boolean } = {}): void {
    const stateFile = this.resolvedStateFile()
    if (stateFile === undefined) return
    const hostKey = this.stateHostKey()
    const hadLoadedState = this.stateLoaded
    const wbiSnapshot = this.wbiKeyPair === undefined ? undefined : { ...this.wbiKeyPair }
    const anonSnapshot: Record<string, string> = {}
    for (const [name, value] of this.anonymousCookies) {
      if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && value.length > 0) {
        anonSnapshot[name] = value
      }
    }
    const hasAnon = Object.keys(anonSnapshot).length > 0
    const clearAnon = options.clearAnonCookies === true && !hasAnon
    if (wbiSnapshot === undefined && !hasAnon && !clearAnon) return
    // Preserve the original cookie capture/restore timestamp so WBI key refreshes never slide-renew buvid3 TTL.
    const cookiesSavedAt = hasAnon ? (this.anonymousCookiesSavedAt ?? this.now()) : undefined

    this.stateWriteChain = this.stateWriteChain.then(async () => {
      try {
        let store: PersistedHandshakeStore = { version: 1, hosts: {} }
        try {
          const existing = JSON.parse(await readFile(stateFile, 'utf8')) as Partial<PersistedHandshakeStore>
          if (existing.version === 1 && typeof existing.hosts === 'object' && existing.hosts !== null) {
            store = { version: 1, hosts: { ...existing.hosts } }
          }
        } catch {
          // Fresh store on first write or corrupt file.
        }
        const prev = store.hosts[hostKey] ?? {}
        let nextAnonCookies: Record<string, string> | undefined
        let nextCookiesSavedAt: number | undefined
        if (hasAnon) {
          const savedNow = this.now()
          const prevAnonValid =
            !clearAnon &&
            !hadLoadedState &&
            prev.anonymousCookies !== undefined &&
            typeof prev.anonymousCookies === 'object' &&
            prev.anonymousCookies !== null &&
            typeof prev.cookiesSavedAt === 'number' &&
            savedNow - prev.cookiesSavedAt >= 0 &&
            savedNow - prev.cookiesSavedAt < ANON_COOKIE_STATE_TTL_MS
          if (prevAnonValid) {
            const mergedAnon: Record<string, string> = {}
            for (const [name, value] of Object.entries(prev.anonymousCookies!)) {
              if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && typeof value === 'string' && value.length > 0) {
                mergedAnon[name] = value
              }
            }
            Object.assign(mergedAnon, anonSnapshot)
            nextAnonCookies = mergedAnon
            const buvid3Updated = anonSnapshot.buvid3 !== undefined && anonSnapshot.buvid3 !== prev.anonymousCookies!.buvid3
            nextCookiesSavedAt = buvid3Updated ? cookiesSavedAt : prev.cookiesSavedAt
          } else {
            nextAnonCookies = anonSnapshot
            nextCookiesSavedAt = cookiesSavedAt
          }
        } else if (!clearAnon && prev.anonymousCookies !== undefined) {
          nextAnonCookies = prev.anonymousCookies
          nextCookiesSavedAt = prev.cookiesSavedAt
        }
        const nextEntry: PersistedHostState = {
          ...(wbiSnapshot !== undefined ? { wbiKeyPair: wbiSnapshot } : (prev.wbiKeyPair !== undefined ? { wbiKeyPair: prev.wbiKeyPair } : {})),
          ...(nextAnonCookies !== undefined ? { anonymousCookies: nextAnonCookies, ...(nextCookiesSavedAt === undefined ? {} : { cookiesSavedAt: nextCookiesSavedAt }) } : {}),
        }
        if (nextEntry.wbiKeyPair === undefined && nextEntry.anonymousCookies === undefined) {
          delete store.hosts[hostKey]
        } else {
          store.hosts[hostKey] = nextEntry
        }
        await mkdir(dirname(stateFile), { recursive: true })
        const tmpPath = stateFile + '.tmp.' + String(process.pid) + '.' + randomBytes(8).toString('hex')
        await writeFile(tmpPath, JSON.stringify(store, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        try {
          await rename(tmpPath, stateFile)
        } catch {
          await unlink(tmpPath).catch(() => undefined)
        }
      } catch {
        // State persistence failure must never break API requests.
      }
    })
  }

  private credentialScope(): BilibiliCredentialScope {
    return this.options.credentialScope ?? 'minimal'
  }

  /** Record a short cooldown window after risk-control or rate-limit responses. */
  private recordRiskCooldown(): void {
    const configured = this.options.riskCooldownMs ?? BILIBILI_DEFAULT_RISK_COOLDOWN_MS
    const cooldownMs = Number.isFinite(configured) ? Math.max(0, configured) : 0
    if (cooldownMs <= 0) return
    const until = Date.now() + cooldownMs
    if (until > this.riskCooldownUntil) {
      this.riskCooldownUntil = until
    }
  }

  /**
   * Enforce optional client-side minimum spacing (`minRequestIntervalMs`) and
   * post-risk-control cooldown (`riskCooldownMs`) before outbound API calls.
   * Uses an abort-aware single-permit gate so cancelled waiters leave cleanly
   * without inflating delay for subsequent callers, and re-checks cooldown
   * updates after waking so newly triggered 412/429 windows are honored.
   */
  private async paceApiRequest(signal?: AbortSignal): Promise<void> {
    const isAborted = (): boolean => signal?.aborted === true
    if (isAborted()) throw signal!.reason
    const rawInterval = this.options.minRequestIntervalMs ?? 0
    const minInterval = Number.isFinite(rawInterval) ? Math.max(0, rawInterval) : 0
    if (minInterval === 0 && this.riskCooldownUntil <= Date.now() && this.apiPacerGate.inUse === 0) {
      return
    }
    const release = await this.apiPacerGate.acquire(signal)
    try {
      while (true) {
        if (isAborted()) throw signal!.reason
        const now = Date.now()
        const nextAllowed = Math.max(
          minInterval > 0 && this.lastApiDispatchAt > 0 ? this.lastApiDispatchAt + minInterval : 0,
          this.riskCooldownUntil,
        )
        const waitMs = nextAllowed - now
        if (waitMs <= 0) {
          this.lastApiDispatchAt = now
          return
        }
        await sleep(waitMs, signal)
      }
    } finally {
      release()
    }
  }

  private mediaUrlOptions(): MediaUrlCheckOptions {
    return {
      ...(this.options.allowUntrustedMediaHosts === true ? { allowUntrustedMediaHosts: true } : {}),
      ...(this.options.allowedMediaHosts !== undefined ? { allowedMediaHosts: this.options.allowedMediaHosts } : {}),
    }
  }

  /** Return the resolved user cookie only when the configured baseUrl permits sending credentials. */
  private async resolveEffectiveUserCookie(): Promise<string | undefined> {
    const base = validateApiBaseUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL)
    if (!isCredentialSafeUrl(base)) return undefined
    return this.resolveCookie()
  }

  /** Hash the active user credential for cache-key isolation without storing plaintext secrets. */
  private authFingerprint(userCookie: string | undefined): string {
    if (userCookie === undefined || userCookie.length === 0) return 'anon'
    return createHash('sha256').update(userCookie).digest('hex').slice(0, 16)
  }

  /**
   * One Cookie header joining the anonymous jar with the resolved user
   * credential; undefined when both are empty. Keys already supplied inside a
   * full user Cookie header take precedence over anonymous defaults (avoiding
   * duplicate `buvid3=anon; buvid3=real`). A bare SESSDATA token (including
   * Base64-padded tokens ending with `=`) is wrapped with `SESSDATA=`.
   * @param userCookie - the optional resolved credential.
   * @returns the header value, when anything is present.
   */
  private cookieHeader(userCookie?: string): string | undefined {
    const parts: string[] = []
    const isFullHeader = userCookie !== undefined && isCookieHeaderFormat(userCookie)
    const userKeys = isFullHeader ? cookieKeyNames(userCookie) : undefined
    for (const [name, value] of this.anonymousCookies) {
      if (userKeys !== undefined && userKeys.has(name)) continue
      parts.push(name + '=' + value)
    }
    if (userCookie !== undefined && userCookie.length > 0) {
      parts.push(isFullHeader ? userCookie : 'SESSDATA=' + userCookie)
    }
    return parts.length > 0 ? parts.join('; ') : undefined
  }

  /** The effective user agent for every request this provider makes. */
  private userAgent(): string {
    return this.options.userAgent ?? BILIBILI_DEFAULT_USER_AGENT
  }

  /**
   * Resolve the optional user credential. The literal option wins, then a
   * readable cookie file (re-read asynchronously on every request, expanding
   * leading `~/` and ignoring blank/`#` comment lines), then the environment
   * variable, then an optional dynamic cookieResolver. A bare SESSDATA token
   * and a full Cookie header are both accepted.
   * @returns the credential text, or undefined for anonymous access.
   */
  private async resolveCookie(): Promise<string | undefined> {
    const literal = this.options.cookie?.trim()
    if (literal !== undefined && literal.length > 0) return validateCookieHeaderValue(literal)
    const rawFile = this.options.cookieFile?.trim()
    if (rawFile !== undefined && rawFile.length > 0) {
      const file = expandHomePath(rawFile)
      let fileText: string | undefined
      try {
        fileText = await readFile(file, 'utf8')
      } catch {
        // A missing or unreadable file is not an error: fall through to the environment.
      }
      if (fileText !== undefined) {
        const parsed = parseCookieFileContent(fileText)
        if (parsed !== undefined) return parsed
      }
    }
    const envName = this.options.cookieEnv?.trim()
    if (envName !== undefined && envName.length > 0) {
      const value = process.env[envName]?.trim()
      if (value !== undefined && value.length > 0) return validateCookieHeaderValue(value)
    }
    if (this.options.cookieResolver !== undefined) {
      try {
        const resolved = (await this.options.cookieResolver())?.trim()
        if (resolved !== undefined && resolved.length > 0) return validateCookieHeaderValue(resolved)
      } catch (error: unknown) {
        if (error instanceof BilibiliError) throw error
        // Dynamic resolver errors degrade gracefully to anonymous access.
      }
    }
    return undefined
  }

  /** Epoch milliseconds from the injected clock or the real one. */
  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  /** Unix seconds from the injected clock or the real one. */
  private nowSec(): number {
    return Math.floor(this.now() / 1000)
  }
}
