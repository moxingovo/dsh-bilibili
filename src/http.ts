/**
 * HTTP transport helpers for Bilibili requests: browser-consistent headers,
 * reverse-proxy-safe URL construction (preserving WBI `%20` signing encoding),
 * single transient-socket retry, TLS interception diagnostics, and
 * caller-isolated Promise coalescing.
 */

import { BilibiliError } from './types.ts'

/** Default browser-identifying User-Agent header. */
export const BILIBILI_DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

/**
 * The headers a real browser sends to bilibili beside its user agent.
 *
 * Risk control fingerprints the whole header set, not only the user agent: a
 * request carrying `user-agent` alone answers `-412` ("request was banned") or
 * an empty result page even when a valid SESSDATA cookie is attached. Measured
 * on 2026-10-27 against `/x/web-interface/wbi/search/type`: UA only -> 0 rows,
 * UA plus these headers -> 20 rows.
 */
export const BILIBILI_BROWSER_HEADERS: Readonly<Record<string, string>> = {
  referer: 'https://www.bilibili.com/',
  origin: 'https://www.bilibili.com',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-ch-ua': '"Chromium";v="126", "Not:A-Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-site',
}

/**
 * Build the browser-consistent header set for one request.
 * @param userAgent - the configured or default user agent.
 * @param extra - per-call headers merged last (for example `accept`).
 * @returns a fresh header record every request may mutate.
 */
export function browserHeaders(userAgent: string, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { 'user-agent': userAgent, ...BILIBILI_BROWSER_HEADERS, ...extra }
}

/**
 * Join baseUrl and an API path while preserving any reverse-proxy path prefix
 * (e.g. `https://proxy.example/bili` + `/x/web-interface/view`).
 * For WBI-signed requests (`w_rid` present), spaces are encoded as `%20` via
 * `encodeURIComponent` so the wire query matches the signature byte-for-byte.
 */
export function buildApiUrl(
  baseUrl: string,
  path: string,
  params: Readonly<Record<string, string | number>>,
): URL {
  const normalizedBase = baseUrl.replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : '/' + path
  const url = new URL(normalizedBase + normalizedPath)
  if (Object.prototype.hasOwnProperty.call(params, 'w_rid')) {
    const encoded = Object.entries(params)
      .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
      .join('&')
    if (encoded.length > 0) url.search = '?' + encoded
  } else {
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  }
  return url
}

const RETRYABLE_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

/** TLS certificate verification codes emitted when a proxy/antivirus re-signs HTTPS. */
export const TLS_INTERCEPTION_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export function safeSlice(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  const last = text.charCodeAt(maxChars - 1)
  if (last >= 0xd800 && last <= 0xdbff) return text.slice(0, maxChars - 1)
  return text.slice(0, maxChars)
}

/** Safely cancel an unread response body without leaking unhandled rejections. */
export function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}

function networkCauseCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined
  const wrapped = cause as Record<string, unknown>
  const inner = typeof wrapped.cause === 'object' && wrapped.cause !== null ? wrapped.cause as Record<string, unknown> : undefined
  const code = inner?.code ?? wrapped.code
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

function targetHost(target: string | URL): string {
  if (target instanceof URL) return target.host
  try {
    return new URL(target).host
  } catch {
    return target
  }
}

/**
 * Convert a transport-layer failure into a structured BilibiliError, surfacing
 * TLS middlebox interception as `BILIBILI_TLS_UNTRUSTED` and appending the
 * underlying error code (e.g. `[ECONNREFUSED]`) on general network failures.
 */
export function requestFailure(cause: unknown, target: string | URL, label = 'bilibili request failed'): BilibiliError {
  const code = networkCauseCode(cause)
  if (code !== undefined && TLS_INTERCEPTION_CODES.has(code)) {
    return new BilibiliError(
      label + ': the HTTPS connection to ' + targetHost(target) + ' was intercepted (' + code + '). ' +
      'A proxy, antivirus scanner, or a local accelerator is re-signing the connection with its own root certificate, ' +
      'and this runtime trusts only its built-in CA list, not the OS certificate store. ' +
      'Either start the runtime with NODE_EXTRA_CA_CERTS pointing at the exported PEM or NODE_OPTIONS=--use-system-ca ' +
      '(never put NODE_OPTIONS or NODE_EXTRA_CA_CERTS in ~/.dsh/.env), or point baseUrl (or BILIBILI_BASE_URL) at an endpoint you control.',
      'BILIBILI_TLS_UNTRUSTED',
      { cause },
    )
  }
  const detail = code === undefined ? String(cause) : String(cause) + ' [' + code + ']'
  return new BilibiliError(label + ': ' + detail, 'BILIBILI_REQUEST_FAILED', { cause })
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Execute one idempotent GET with a per-attempt timeout and one short backoff
 * retry on transient socket failures. Caller cancellation aborts immediately.
 */
export async function fetchWithRetry(
  url: string | URL,
  init: Omit<RequestInit, 'signal'>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    const signals: AbortSignal[] = []
    if (signal !== undefined) signals.push(signal)
    signals.push(AbortSignal.timeout(timeoutMs))
    try {
      return await fetch(url, { ...init, signal: AbortSignal.any(signals) })
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      lastError = cause
      const code = networkCauseCode(cause)
      if (attempt === 0 && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
        await sleep(300, signal)
        continue
      }
      throw cause
    }
  }
  throw lastError
}

interface CoalescedState<T> {
  readonly promise: Promise<T>
  readonly controller: AbortController
  waiters: number
}

/**
 * Coalesce concurrent async calls into a single shared execution while
 * decoupling the underlying AbortSignal from any individual caller:
 * - aborting one caller rejects only that caller immediately without
 *   cancelling sibling callers sharing the in-flight request;
 * - the underlying AbortController is aborted only when every active waiter
 *   has aborted, and the slot is cleared immediately so subsequent callers
 *   start a fresh request.
 */
export class CoalescedTask<T> {
  private inflight: CoalescedState<T> | undefined

  /** Whether an in-flight shared execution is currently active. */
  get active(): boolean {
    return this.inflight !== undefined
  }

  run(factory: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason)
    }
    let state = this.inflight
    if (state === undefined) {
      const controller = new AbortController()
      // Defer factory start to a microtask so every synchronous caller registers
      // its waiter count and AbortSignal listener before factory runs.
      const promise = Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason
        return factory(controller.signal)
      })
      state = { promise, controller, waiters: 0 }
      this.inflight = state
      const current = state
      // Clear slot on settlement and swallow orphan rejections when all callers abort early.
      const cleanup = (): void => {
        if (this.inflight === current) this.inflight = undefined
      }
      promise.then(cleanup, cleanup)
    }
    const active = state
    active.waiters += 1
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const releaseWaiter = (): void => {
        if (settled) return
        settled = true
        active.waiters -= 1
      }
      const onAbort = (): void => {
        if (settled) return
        releaseWaiter()
        if (active.waiters === 0) {
          if (this.inflight === active) this.inflight = undefined
          active.controller.abort(signal?.reason)
        }
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      active.promise.then(
        (value) => {
          signal?.removeEventListener('abort', onAbort)
          if (settled) return
          releaseWaiter()
          resolve(value)
        },
        (error: unknown) => {
          signal?.removeEventListener('abort', onAbort)
          if (settled) return
          releaseWaiter()
          reject(error)
        },
      )
    })
  }
}

/**
 * Bounded in-memory LRU cache with per-entry TTL.
 * Accessing an unexpired entry refreshes its recency to the tail of the Map.
 */
export class TtlLruCache<K, V> {
  private readonly entries = new Map<K, { value: V; fetchedAt: number }>()
  private readonly maxEntries: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(maxEntries: number, ttlMs: number, now: () => number = Date.now) {
    this.maxEntries = Math.max(1, maxEntries)
    this.ttlMs = Math.max(0, ttlMs)
    this.now = now
  }

  get size(): number {
    return this.entries.size
  }

  get(key: K): V | undefined {
    if (this.ttlMs <= 0) return undefined
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    if (this.now() - entry.fetchedAt >= this.ttlMs) {
      this.entries.delete(key)
      return undefined
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: K, value: V): void {
    if (this.ttlMs <= 0) return
    if (this.entries.has(key)) {
      this.entries.delete(key)
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(key, { value, fetchedAt: this.now() })
  }

  delete(key: K): boolean {
    return this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}

/**
 * Per-key Promise coalescing that preserves CoalescedTask's caller-isolated
 * AbortSignal semantics and cleans up idle key slots automatically.
 */
export class KeyedCoalescedTasks<K, V> {
  private readonly tasks = new Map<K, CoalescedTask<V>>()

  run(key: K, factory: (signal: AbortSignal) => Promise<V>, signal?: AbortSignal): Promise<V> {
    let task = this.tasks.get(key)
    if (task === undefined) {
      task = new CoalescedTask<V>()
      this.tasks.set(key, task)
    }
    const current = task
    const cleanup = (): void => {
      if (!current.active && this.tasks.get(key) === current) {
        this.tasks.delete(key)
      }
    }
    return current.run(factory, signal).finally(cleanup)
  }
}
