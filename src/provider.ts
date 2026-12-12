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

import { readFile } from 'node:fs/promises'
import {
  BILIBILI_BROWSER_HEADERS,
  BILIBILI_DEFAULT_USER_AGENT,
  CoalescedTask,
  TLS_INTERCEPTION_CODES,
  browserHeaders,
  buildApiUrl,
  cancelBody,
  fetchWithRetry,
  requestFailure,
  safeSlice,
} from './http.ts'
import {
  businessError,
  decodeXmlEntities,
  mapComment,
  mapCommentRepliesData,
  mapCommentReply,
  mapCommentsData,
  mapPlayUrlData,
  mapSearchData,
  mapVideoData,
  mapVideoshotData,
  narrowEnvelope,
  parseDanmakuSegment,
  parseDanmakuXml,
  parseSubtitleCues,
  previewPicOf,
  selectSubtitleTrack,
  subtitleTracks,
  wbiKeysFromData,
} from './parsers.ts'
import type { WbiKeyPair } from './parsers.ts'
import type {
  BilibiliCommentRepliesResult,
  BilibiliCommentsResult,
  BilibiliDanmakuEntry,
  BilibiliDanmakuResult,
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

export {
  BILIBILI_BROWSER_HEADERS,
  BILIBILI_DEFAULT_USER_AGENT,
  CoalescedTask,
  TLS_INTERCEPTION_CODES,
  browserHeaders,
  buildApiUrl,
  requestFailure,
  safeSlice,
} from './http.ts'
export {
  decodeXmlEntities,
  mapComment,
  mapCommentRepliesData,
  mapCommentReply,
  mapCommentsData,
  mapPlayUrlData,
  mapSearchData,
  mapVideoData,
  mapVideoshotData,
  parseDanmakuSegment,
  parseDanmakuXml,
  parseSubtitleCues,
  previewPicOf,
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

const DANMAKU_CACHE_MAX_ENTRIES = 10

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
  /** User-Agent header; defaults to BILIBILI_DEFAULT_USER_AGENT. */
  userAgent?: string
  /** Per-request timeout (ms); defaults to BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number
  /** Preferred subtitle language tag; exact match wins, else the first track. */
  subtitleLanguage?: string
  /** Epoch-milliseconds clock, injected for deterministic key-ttl tests. */
  now?: () => number
}

/**
 * The official provider. One instance per plugin; WBI keys are cached
 * per instance and refreshed when the cached pair exceeds its TTL.
 */
export class BilibiliOfficialProvider {
  readonly id = BILIBILI_PROVIDER_ID

  private wbiKeyPair: WbiKeyPair | undefined
  private readonly wbiKeyTask = new CoalescedTask<WbiKeyPair>()
  private readonly bootstrapTask = new CoalescedTask<void>()
  private readonly danmakuCache = new Map<number, { result: BilibiliDanmakuResult; fetchedAt: number }>()
  private readonly anonymousCookies = new Map<string, string>()
  private readonly options: BilibiliOfficialProviderOptions

  constructor(options: BilibiliOfficialProviderOptions = {}) {
    this.options = options
  }

  /** Always usable: anonymous access needs no credentials. */
  available(): boolean {
    return true
  }

  /** Search videos; drops rows without a bvid (ad slots) and strips markup. */
  async search(request: BilibiliSearchRequest, signal?: AbortSignal): Promise<BilibiliSearchResult> {
    await this.ensureAnonymousCookies(signal)
    const params: Record<string, string | number> = {
      search_type: 'video',
      keyword: request.keyword,
      page: request.page,
      page_size: request.pageSize,
    }
    if (request.order !== undefined) params.order = request.order
    try {
      const data = await this.requestJson('/x/web-interface/search/type', params, signal)
      return mapSearchData(data, request.page, request.pageSize)
    } catch (error: unknown) {
      // B站会定向风控默认综合排序(totalrank),而 pubdate/dm 排序通常放行:
      // 仅当调用方未显式指定排序时,遇到风控自动降级为 pubdate 重试一次;
      // 显式指定排序(或降级后仍被风控)则原样抛出。
      if (request.order === undefined && error instanceof BilibiliError && error.code === 'BILIBILI_RISK_CONTROL') {
        const fallbackData = await this.requestJson('/x/web-interface/search/type', { ...params, order: 'pubdate' }, signal)
        return mapSearchData(fallbackData, request.page, request.pageSize)
      }
      throw error
    }
  }

  /** Fetch one video full metadata. */
  async video(request: { readonly bvid: string }, signal?: AbortSignal): Promise<BilibiliVideoDetail> {
    const data = await this.requestJson('/x/web-interface/view', { bvid: request.bvid }, signal)
    return mapVideoData(data, request.bvid)
  }

  /** Resolve target part cid and duration: explicit cid wins, then 1-based page, else P1. */
  private resolvePageInfo(detail: BilibiliVideoDetail, cid?: number, page?: number): { cid: number; duration: number } {
    if (cid !== undefined) {
      const matched = detail.pages.find(p => p.cid === cid)
      return { cid, duration: matched?.duration ?? detail.duration }
    }
    if (page !== undefined) {
      const matched = detail.pages.find(p => p.page === page)
      if (matched === undefined) {
        throw new BilibiliError('bilibili video ' + detail.bvid + ' does not have part page=' + String(page) + ' (total parts: ' + String(detail.pages.length) + ')', 'BILIBILI_BAD_REQUEST')
      }
      return { cid: matched.cid, duration: matched.duration }
    }
    return { cid: detail.cid, duration: detail.pages[0]?.duration ?? detail.duration }
  }

  /** Fetch one video's direct mp4 URL (single-segment durl). */
  async playurl(request: { readonly bvid: string; readonly cid?: number; readonly page?: number; readonly qn?: number }, signal?: AbortSignal): Promise<BilibiliPlayUrlResult> {
    const detail = await this.video({ bvid: request.bvid }, signal)
    const target = this.resolvePageInfo(detail, request.cid, request.page)
    const data = await this.requestJson('/x/player/playurl', {
      bvid: request.bvid,
      cid: target.cid,
      qn: request.qn ?? 64,
      fnval: 0,
      platform: 'html5',
      high_quality: 1,
    }, signal)
    return mapPlayUrlData(data, request.bvid, target.cid)
  }

  /**
   * Fetch preview sprite sheet metadata from `/x/player/videoshot`.
   * Falls back to an empty object (so callers use the cover image) when a
   * video has no generated videoshot sprite.
   */
  async playerInfo(request: { readonly bvid: string; readonly cid: number }, signal?: AbortSignal): Promise<BilibiliPlayerInfo> {
    await this.ensureAnonymousCookies(signal)
    try {
      const data = await this.requestJson('/x/player/videoshot', {
        bvid: request.bvid,
        cid: request.cid,
        index: 1,
      }, signal)
      return mapVideoshotData(data)
    } catch (error: unknown) {
      if (signal?.aborted === true) throw error
      return {}
    }
  }

  /** Fetch raw bytes from an image CDN (sprite/cover); no cookie leaves the API host. */
  async fetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const absolute = url.startsWith('//') ? 'https:' + url : url
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response
    try {
      response = await fetchWithRetry(absolute, { redirect: 'manual', headers: browserHeaders(this.userAgent()) }, timeoutMs, signal)
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, absolute, 'bilibili image fetch failed')
    }
    if (response.status >= 300 && response.status < 400) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused an image redirect (HTTP ' + String(response.status) + ')', 'BILIBILI_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      cancelBody(response)
      throw new BilibiliError('bilibili image returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    try {
      return new Uint8Array(await response.arrayBuffer())
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, absolute, 'bilibili image read failed')
    }
  }

  /** WBI-signed player metadata for one video page (used for subtitle tracks). */
  private async playerData(bvid: string, cid: number, signal?: AbortSignal): Promise<unknown> {
    await this.ensureAnonymousCookies(signal)
    return this.requestWbiJson('/x/player/wbi/v2', { bvid, cid }, signal)
  }

  /**
   * Fetch one video subtitle transcript: view for the default cid,
   * WBI-signed player for the track list, then the selected track JSON
   * from its CDN host.
   */
  async subtitles(request: { readonly bvid: string; readonly cid?: number; readonly page?: number; readonly language?: string }, signal?: AbortSignal): Promise<BilibiliSubtitlesResult> {
    const detail = await this.video({ bvid: request.bvid }, signal)
    const target = this.resolvePageInfo(detail, request.cid, request.page)
    const data = await this.playerData(request.bvid, target.cid, signal)
    const tracks = subtitleTracks(data)
    const track = selectSubtitleTrack(tracks, request.language ?? this.options.subtitleLanguage ?? BILIBILI_DEFAULT_SUBTITLE_LANGUAGE)
    const cues = await this.fetchSubtitleCues(track.url, signal)
    return {
      bvid: request.bvid,
      cid: target.cid,
      language: track.language,
      trackCount: tracks.length,
      cues,
      transcript: cues.map(cue => cue.content).join('\n'),
    }
  }

  /**
   * Fetch every danmaku of one video page.
   *
   * The XML list endpoint (`x/v1/dm/list.so`) only returns the first ~600
   * lines, so the complete stream comes from the player's 6-minute protobuf
   * segments (`x/v2/dm/web/seg.so`, segment_index 1..N). The XML endpoint is
   * kept as a fallback when a segment request fails.
   */
  async danmaku(request: { readonly bvid: string; readonly cid?: number; readonly page?: number }, signal?: AbortSignal): Promise<BilibiliDanmakuResult> {
    const detail = await this.video({ bvid: request.bvid }, signal)
    const target = this.resolvePageInfo(detail, request.cid, request.page)
    const cid = target.cid
    const now = this.now()
    const cached = this.danmakuCache.get(cid)
    if (cached !== undefined && now - cached.fetchedAt < BILIBILI_DANMAKU_CACHE_TTL_MS) {
      return { ...cached.result, bvid: request.bvid, title: detail.title }
    }

    const totalSegments = Math.max(Math.ceil(target.duration / 360), 1)
    const segmentCount = Math.min(totalSegments, BILIBILI_DANMAKU_MAX_SEGMENTS)
    const cappedAtSec = totalSegments > BILIBILI_DANMAKU_MAX_SEGMENTS ? BILIBILI_DANMAKU_MAX_SEGMENTS * 360 : undefined
    const segmentResults: (BilibiliDanmakuEntry[] | undefined)[] = new Array(segmentCount)
    let incomplete = false
    let nextIndex = 0
    const workerCount = Math.min(BILIBILI_DANMAKU_CONCURRENCY, segmentCount)
    const isAborted = (): boolean => signal?.aborted === true
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        if (isAborted()) throw signal?.reason
        const slot = nextIndex++
        if (slot >= segmentCount) break
        try {
          const bytes = await this.fetchBinary('/x/v2/dm/web/seg.so', {
            type: 1,
            oid: cid,
            pid: detail.aid,
            segment_index: slot + 1,
          }, signal)
          segmentResults[slot] = parseDanmakuSegment(bytes)
        } catch (error: unknown) {
          if (isAborted()) throw error
          incomplete = true
        }
      }
    })
    await Promise.all(workers)

    const entries: BilibiliDanmakuEntry[] = []
    for (const part of segmentResults) {
      if (part !== undefined) entries.push(...part)
    }

    if (entries.length === 0) {
      const xml = await this.fetchText('/x/v1/dm/list.so', { oid: cid }, signal)
      return {
        bvid: request.bvid,
        cid,
        title: detail.title,
        entries: parseDanmakuXml(xml),
        ...(incomplete ? { incomplete: true } : {}),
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
      if (this.danmakuCache.size >= DANMAKU_CACHE_MAX_ENTRIES) {
        const oldest = this.danmakuCache.keys().next().value
        if (oldest !== undefined) this.danmakuCache.delete(oldest)
      }
      this.danmakuCache.set(cid, { result: outcome, fetchedAt: this.now() })
    }
    return outcome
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

  /** Fetch one text body (danmaku XML) from the API host, preserving cookies. */
  private async fetchText(path: string, params: Readonly<Record<string, string | number>>, signal?: AbortSignal): Promise<string> {
    const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params)
    const cookie = this.cookieHeader(await this.resolveCookie())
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
    this.captureCookies(response)
    if (response.status >= 300 && response.status < 400) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      cancelBody(response)
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    try {
      return await response.text()
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
  }

  /** Sign parameters with WBI keys and automatically refresh keys once on -352 risk-control rejection. */
  private async requestWbiJson(
    path: string,
    rawParams: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const pair = await this.resolveWbiKeys(signal)
    const signed = wbiSign(rawParams, pair.imgKey, pair.subKey, this.nowSec())
    try {
      return await this.requestJson(path, signed, signal)
    } catch (error: unknown) {
      if (error instanceof BilibiliError && error.bilibiliCode === -352) {
        if (this.wbiKeyPair === pair) this.wbiKeyPair = undefined
        const fresh = await this.resolveWbiKeys(signal)
        const resigned = wbiSign(rawParams, fresh.imgKey, fresh.subKey, this.nowSec())
        return await this.requestJson(path, resigned, signal)
      }
      throw error
    }
  }

  /**
   * One GET against the API host, returning the envelope data on code 0.
   * Refuses any redirect (credential-bearing requests must never follow one)
   * and rejects non-JSON bodies and non-zero business codes.
   */
  private async requestJson(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    allowBusinessError = false,
  ): Promise<unknown> {
    const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params)
    const cookie = this.cookieHeader(await this.resolveCookie())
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
    this.captureCookies(response)
    if (response.status >= 300 && response.status < 400) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED')
    }
    let rawText: string
    try {
      rawText = await response.text()
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
    let body: unknown
    try {
      body = JSON.parse(rawText)
    } catch (cause: unknown) {
      if (!response.ok) {
        const snippet = safeSlice(rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 160)
        const detail = snippet.length > 0 ? ': ' + snippet : ''
        if (response.status === 412) {
          throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { cause, bilibiliCode: -412 })
        }
        throw new BilibiliError('bilibili returned HTTP ' + String(response.status) + detail, 'BILIBILI_REQUEST_FAILED', { cause })
      }
      throw new BilibiliError('bilibili response was not JSON (HTTP ' + String(response.status) + ')', 'BILIBILI_BAD_RESPONSE', { cause })
    }
    if (!response.ok && (typeof body !== 'object' || body === null || Array.isArray(body) || typeof (body as Record<string, unknown>).code !== 'number')) {
      const snippet = safeSlice(rawText.replace(/\s+/g, ' ').trim(), 160)
      const detail = snippet.length > 0 ? ': ' + snippet : ''
      if (response.status === 412) {
        throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 })
      }
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status) + detail, 'BILIBILI_REQUEST_FAILED')
    }
    const envelope = narrowEnvelope(body)
    // nav 在未登录时返回 -101, 但 data.wbi_img 仍然可用 —— WBI 签名必需的密钥
    // 就在这里, 所以 nav 必须容忍业务错误码。
    if (envelope.code !== 0 && !allowBusinessError) throw businessError(envelope)
    if (!response.ok && !allowBusinessError) {
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    return envelope.data
  }

  /** Fetch one binary body (danmaku protobuf) from the API host. */
  private async fetchBinary(path: string, params: Readonly<Record<string, string | number>>, signal?: AbortSignal): Promise<Uint8Array> {
    const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params)
    const cookie = this.cookieHeader(await this.resolveCookie())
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
    this.captureCookies(response)
    if (response.status >= 300 && response.status < 400) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      cancelBody(response)
      throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    try {
      return new Uint8Array(await response.arrayBuffer())
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
  }

  /** Resolve the WBI key pair, reusing a fresh cached pair and coalescing concurrent nav requests. */
  private async resolveWbiKeys(signal?: AbortSignal): Promise<WbiKeyPair> {
    const cached = this.wbiKeyPair
    const now = this.now()
    if (cached !== undefined && now - cached.fetchedAt < BILIBILI_WBI_KEY_TTL_MS) return cached
    return this.wbiKeyTask.run(async (sharedSignal) => {
      const data = await this.requestJson('/x/web-interface/nav', {}, sharedSignal, true)
      const pair = wbiKeysFromData(data, this.now())
      this.wbiKeyPair = pair
      return pair
    }, signal)
  }

  /**
   * Fetch one subtitle track JSON cue file from its CDN host. Deliberately
   * sends no cookie: the API credential is scoped to the API host only.
   */
  private async fetchSubtitleCues(rawUrl: string, signal?: AbortSignal): Promise<readonly BilibiliSubtitleCue[]> {
    const url = rawUrl.startsWith('//') ? 'https:' + rawUrl : rawUrl
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response
    try {
      response = await fetchWithRetry(url, { redirect: 'manual', headers: browserHeaders(this.userAgent(), { accept: 'application/json' }) }, timeoutMs, signal)
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url, 'bilibili subtitle fetch failed')
    }
    if (response.status >= 300 && response.status < 400) {
      cancelBody(response)
      throw new BilibiliError('bilibili refused a subtitle redirect (HTTP ' + String(response.status) + ')', 'BILIBILI_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      cancelBody(response)
      throw new BilibiliError('bilibili subtitle CDN returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED')
    }
    let rawText: string
    try {
      rawText = await response.text()
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url, 'bilibili subtitle read failed')
    }
    let body: unknown
    try {
      body = JSON.parse(rawText)
    } catch (cause: unknown) {
      throw new BilibiliError('bilibili subtitle response was not JSON (HTTP ' + String(response.status) + ')', 'BILIBILI_BAD_RESPONSE', { cause })
    }
    return parseSubtitleCues(body)
  }

  /**
   * Bootstrap the anonymous buvid3 cookie from the homepage once per
   * instance (coalesced across concurrent callers without sharing AbortSignals).
   */
  private async ensureAnonymousCookies(signal?: AbortSignal): Promise<void> {
    if (this.anonymousCookies.size > 0) return
    const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS
    await this.bootstrapTask.run(async (sharedSignal) => {
      try {
        const response = await fetchWithRetry(BILIBILI_COOKIE_BOOTSTRAP_URL, {
          redirect: 'manual',
          headers: browserHeaders(this.userAgent()),
        }, timeoutMs, sharedSignal)
        this.captureCookies(response)
        cancelBody(response)
      } catch {
        // Only the bootstrap fetch is swallowed: the homepage cookie is an
        // availability aid, never a precondition for execution.
      }
    }, signal)
  }

  /** Merge every Set-Cookie line of one response into the anonymous jar. */
  private captureCookies(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const match = /^([A-Za-z0-9_.-]+)=([^;]*)/.exec(line)
      if (match === null) continue
      this.anonymousCookies.set(match[1] ?? '', match[2] ?? '')
    }
  }

  /**
   * One Cookie header joining the anonymous jar with the resolved user
   * credential; undefined when both are empty. A credential already carrying
   * an equals sign passes through as a full cookie header; a bare SESSDATA
   * token is wrapped with its cookie name.
   * @param userCookie - the optional resolved credential.
   * @returns the header value, when anything is present.
   */
  private cookieHeader(userCookie?: string): string | undefined {
    const parts: string[] = []
    for (const [name, value] of this.anonymousCookies) parts.push(name + '=' + value)
    if (userCookie !== undefined && userCookie.length > 0) {
      parts.push(userCookie.includes('=') ? userCookie : 'SESSDATA=' + userCookie)
    }
    return parts.length > 0 ? parts.join('; ') : undefined
  }

  /** The effective user agent for every request this provider makes. */
  private userAgent(): string {
    return this.options.userAgent ?? BILIBILI_DEFAULT_USER_AGENT
  }

  /**
   * Resolve the optional user credential. The literal option wins, then a
   * readable cookie file (re-read asynchronously on every request, so a rotated
   * token applies without a restart), then the environment variable. A bare
   * SESSDATA token and a full Cookie header are both accepted.
   * @returns the credential text, or undefined for anonymous access.
   */
  private async resolveCookie(): Promise<string | undefined> {
    const literal = this.options.cookie?.trim()
    if (literal !== undefined && literal.length > 0) return literal
    const file = this.options.cookieFile?.trim()
    if (file !== undefined && file.length > 0) {
      try {
        const text = (await readFile(file, 'utf8')).trim()
        if (text.length > 0) return text
      } catch {
        // A missing or unreadable file is not an error: fall through to the environment.
      }
    }
    const envName = this.options.cookieEnv?.trim()
    if (envName !== undefined && envName.length > 0) {
      const value = process.env[envName]?.trim()
      if (value !== undefined && value.length > 0) return value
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
