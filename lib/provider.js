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
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BILIBILI_API_RESPONSE_MAX_BYTES, BILIBILI_DEFAULT_USER_AGENT, BILIBILI_IMAGE_MAX_BYTES, BILIBILI_SUBTITLE_MAX_BYTES, CoalescedTask, KeyedCoalescedTasks, TtlLruCache, assertAllowedMediaUrl, browserHeaders, buildApiUrl, cancelBody, fetchWithRetry, isCredentialSafeUrl, readResponseBytesWithLimit, readResponseTextWithLimit, requestFailure, safeSlice, } from "./http.js";
import { businessError, mapCommentRepliesData, mapCommentsData, mapPlayUrlData, mapSearchData, mapVideoData, mapVideoshotData, narrowEnvelope, parseDanmakuSegment, parseDanmakuXml, parseSubtitleCues, parseViewPoints, selectSubtitleTrack, subtitleTracks, wbiKeysFromData, } from "./parsers.js";
import { BilibiliError } from "./types.js";
import { wbiSign } from "./wbi.js";
export { BILIBILI_ERROR_CODES, BilibiliError } from "./types.js";
export { BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES, BILIBILI_API_RESPONSE_MAX_BYTES, BILIBILI_BROWSER_HEADERS, BILIBILI_DEFAULT_USER_AGENT, BILIBILI_IMAGE_MAX_BYTES, BILIBILI_SUBTITLE_MAX_BYTES, CoalescedTask, KeyedCoalescedTasks, TLS_INTERCEPTION_CODES, TtlLruCache, assertAllowedMediaUrl, browserHeaders, buildApiUrl, isCredentialSafeUrl, isLoopbackHostname, requestFailure, safeSlice, } from "./http.js";
export { decodeXmlEntities, mapComment, mapCommentRepliesData, mapCommentReply, mapCommentsData, mapPlayUrlData, mapSearchData, mapVideoData, mapVideoshotData, parseDanmakuSegment, parseDanmakuXml, parseSubtitleCues, parseViewPoints, previewPicOf, selectSubtitleTrack, subtitleTracks, } from "./parsers.js";
/** Provider registry id for the official API implementation. */
export const BILIBILI_PROVIDER_ID = 'bilibili-official';
/** Default API base URL. */
export const BILIBILI_DEFAULT_BASE_URL = 'https://api.bilibili.com';
/** Default per-request cooperative timeout (ms). */
export const BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** How long resolved WBI keys are reused before re-fetching from the nav API. */
export const BILIBILI_WBI_KEY_TTL_MS = 12 * 60 * 60 * 1000;
/** The search endpoint hard ceiling on page size. */
export const BILIBILI_SEARCH_MAX_PAGE_SIZE = 50;
/** Default subtitle language preference tag. */
export const BILIBILI_DEFAULT_SUBTITLE_LANGUAGE = 'zh-CN';
/** Homepage URL whose Set-Cookie supplies the anonymous buvid3 bootstrap. */
export const BILIBILI_COOKIE_BOOTSTRAP_URL = 'https://www.bilibili.com/';
/** Maximum 6-minute danmaku protobuf segments fetched per video part (180 minutes). */
export const BILIBILI_DANMAKU_MAX_SEGMENTS = 30;
/** Bounded concurrency when fetching danmaku protobuf segments. */
export const BILIBILI_DANMAKU_CONCURRENCY = 5;
/** In-memory TTL for cached per-cid danmaku datasets so offset pagination is instant. */
export const BILIBILI_DANMAKU_CACHE_TTL_MS = 5 * 60 * 1000;
/** In-memory TTL for cached `/x/web-interface/view` video metadata and subtitle cue payloads. */
export const BILIBILI_VIDEO_CACHE_TTL_MS = 5 * 60 * 1000;
/** In-memory TTL for cached `/x/player/wbi/v2` player metadata (subtitle tracks + view points). */
export const BILIBILI_PLAYER_CACHE_TTL_MS = 3 * 60 * 1000;
/** In-memory TTL for cached video search pages. */
export const BILIBILI_SEARCH_CACHE_TTL_MS = 60 * 1000;
const DANMAKU_CACHE_MAX_ENTRIES = 10;
const VIDEO_CACHE_MAX_ENTRIES = 50;
const PLAYER_CACHE_MAX_ENTRIES = 30;
const SUBTITLE_CUES_CACHE_MAX_ENTRIES = 30;
const SEARCH_CACHE_MAX_ENTRIES = 30;
const ANON_COOKIE_STATE_TTL_MS = 24 * 60 * 60 * 1000;
/** Strictly non-sensitive anonymous cookie keys eligible for optional disk persistence (never SESSDATA/bili_jct). */
const PERSISTED_ANON_COOKIE_ALLOWLIST = new Set([
    'buvid3',
    'buvid4',
    'b_nut',
    'b_lsid',
    '_uuid',
    'buvid_fp',
]);
/**
 * The official provider. One instance per plugin; WBI keys, anonymous cookies,
 * video metadata, player data, subtitle cues, search pages, and danmaku are
 * cached with bounded LRU TTL and caller-isolated Promise coalescing.
 */
export class BilibiliOfficialProvider {
    id = BILIBILI_PROVIDER_ID;
    wbiKeyPair;
    wbiKeyTask = new CoalescedTask();
    bootstrapTask = new CoalescedTask();
    stateLoadTask = new CoalescedTask();
    stateLoaded = false;
    bootstrapAttempted = false;
    stateWriteChain = Promise.resolve();
    danmakuCache;
    danmakuTasks = new KeyedCoalescedTasks();
    videoCache;
    videoTasks = new KeyedCoalescedTasks();
    playerDataCache;
    playerDataTasks = new KeyedCoalescedTasks();
    subtitleCuesCache;
    subtitleCuesTasks = new KeyedCoalescedTasks();
    searchCache;
    searchTasks = new KeyedCoalescedTasks();
    anonymousCookies = new Map();
    options;
    constructor(options = {}) {
        this.options = options;
        const clock = () => this.now();
        const videoTtl = options.cacheTtlMs ?? BILIBILI_VIDEO_CACHE_TTL_MS;
        const playerTtl = options.cacheTtlMs ?? BILIBILI_PLAYER_CACHE_TTL_MS;
        const searchTtl = options.cacheTtlMs ?? BILIBILI_SEARCH_CACHE_TTL_MS;
        this.danmakuCache = new TtlLruCache(DANMAKU_CACHE_MAX_ENTRIES, BILIBILI_DANMAKU_CACHE_TTL_MS, clock);
        this.videoCache = new TtlLruCache(VIDEO_CACHE_MAX_ENTRIES, videoTtl, clock);
        this.playerDataCache = new TtlLruCache(PLAYER_CACHE_MAX_ENTRIES, playerTtl, clock);
        this.subtitleCuesCache = new TtlLruCache(SUBTITLE_CUES_CACHE_MAX_ENTRIES, videoTtl, clock);
        this.searchCache = new TtlLruCache(SEARCH_CACHE_MAX_ENTRIES, searchTtl, clock);
    }
    /** Wait for any pending asynchronous handshake state persistence write (useful for clean shutdown/tests). */
    async flushState() {
        await this.stateWriteChain;
    }
    /** Always usable: anonymous access needs no credentials. */
    available() {
        return true;
    }
    /** Search videos; drops rows without a bvid (ad slots) and strips markup. */
    async search(request, signal) {
        const userCookie = await this.resolveEffectiveUserCookie();
        const cacheKey = JSON.stringify([this.authFingerprint(userCookie), request.keyword, request.page, request.pageSize, request.order ?? '']);
        const cached = this.searchCache.get(cacheKey);
        if (cached !== undefined)
            return cached;
        return this.searchTasks.run(cacheKey, async (sharedSignal) => {
            await this.ensureAnonymousCookies(sharedSignal);
            const params = {
                search_type: 'video',
                keyword: request.keyword,
                page: request.page,
                page_size: request.pageSize,
            };
            if (request.order !== undefined)
                params.order = request.order;
            let result;
            try {
                const data = await this.requestJson('/x/web-interface/search/type', params, sharedSignal, false, userCookie ?? null);
                result = mapSearchData(data, request.page, request.pageSize);
            }
            catch (error) {
                // B站会定向风控默认综合排序(totalrank),而 pubdate/dm 排序通常放行:
                // 仅当调用方未显式指定排序时,遇到风控自动降级为 pubdate 重试一次;
                // 显式指定排序(或降级后仍被风控)则原样抛出。
                if (request.order === undefined && error instanceof BilibiliError && error.code === 'BILIBILI_RISK_CONTROL') {
                    const fallbackData = await this.requestJson('/x/web-interface/search/type', { ...params, order: 'pubdate' }, sharedSignal, false, userCookie ?? null);
                    result = mapSearchData(fallbackData, request.page, request.pageSize);
                }
                else {
                    throw error;
                }
            }
            this.searchCache.set(cacheKey, result);
            return result;
        }, signal);
    }
    /** Fetch one video full metadata (auth-isolated short TTL LRU + in-flight coalescing). */
    async video(request, signal) {
        const userCookie = await this.resolveEffectiveUserCookie();
        const cacheKey = this.authFingerprint(userCookie) + '|' + request.bvid;
        const cached = this.videoCache.get(cacheKey);
        if (cached !== undefined)
            return cached;
        return this.videoTasks.run(cacheKey, async (sharedSignal) => {
            const data = await this.requestJson('/x/web-interface/view', { bvid: request.bvid }, sharedSignal, false, userCookie ?? null);
            const detail = mapVideoData(data, request.bvid);
            this.videoCache.set(cacheKey, detail);
            return detail;
        }, signal);
    }
    /** Resolve target part cid and duration: explicit cid wins, then 1-based page, else P1. */
    resolvePageInfo(detail, cid, page) {
        if (cid !== undefined) {
            const matched = detail.pages.find(p => p.cid === cid);
            return { cid, duration: matched?.duration ?? detail.duration };
        }
        if (page !== undefined) {
            const matched = detail.pages.find(p => p.page === page);
            if (matched === undefined) {
                throw new BilibiliError('bilibili video ' + detail.bvid + ' does not have part page=' + String(page) + ' (total parts: ' + String(detail.pages.length) + ')', 'BILIBILI_BAD_REQUEST');
            }
            return { cid: matched.cid, duration: matched.duration };
        }
        return { cid: detail.cid, duration: detail.pages[0]?.duration ?? detail.duration };
    }
    /** Fetch one video's direct mp4 URL (single-segment durl). */
    async playurl(request, signal) {
        const detail = await this.video({ bvid: request.bvid }, signal);
        const target = this.resolvePageInfo(detail, request.cid, request.page);
        const data = await this.requestJson('/x/player/playurl', {
            bvid: request.bvid,
            cid: target.cid,
            qn: request.qn ?? 64,
            fnval: 0,
            platform: 'html5',
            high_quality: 1,
        }, signal);
        return mapPlayUrlData(data, request.bvid, target.cid);
    }
    /**
     * Fetch preview sprite sheet metadata from `/x/player/videoshot`.
     * Falls back to an empty object (so callers use the cover image) when a
     * video has no generated videoshot sprite.
     */
    async playerInfo(request, signal) {
        await this.ensureAnonymousCookies(signal);
        try {
            const data = await this.requestJson('/x/player/videoshot', {
                bvid: request.bvid,
                cid: request.cid,
                index: 1,
            }, signal);
            return mapVideoshotData(data, this.mediaUrlOptions());
        }
        catch (error) {
            if (signal?.aborted === true)
                throw error;
            return {};
        }
    }
    /** Fetch raw bytes from an image CDN (sprite/cover); enforces media URL allowlist and 16 MiB byte limit. */
    async fetchBytes(url, signal) {
        const checkedUrl = assertAllowedMediaUrl(url, this.mediaUrlOptions());
        const absolute = checkedUrl.toString();
        const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS;
        let response;
        try {
            response = await fetchWithRetry(absolute, { redirect: 'manual', headers: browserHeaders(this.userAgent()) }, timeoutMs, signal);
        }
        catch (cause) {
            if (signal?.aborted === true)
                throw cause;
            throw requestFailure(cause, absolute, 'bilibili image fetch failed');
        }
        if (response.status >= 300 && response.status < 400) {
            cancelBody(response);
            throw new BilibiliError('bilibili refused an image redirect (HTTP ' + String(response.status) + ')', 'BILIBILI_REDIRECT_REFUSED');
        }
        if (!response.ok) {
            cancelBody(response);
            throw new BilibiliError('bilibili image returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED');
        }
        return readResponseBytesWithLimit(response, BILIBILI_IMAGE_MAX_BYTES, absolute, 'bilibili image read failed', signal);
    }
    /** WBI-signed player metadata for one video page (used for subtitle tracks and view points). */
    async playerData(bvid, cid, signal) {
        const userCookie = await this.resolveEffectiveUserCookie();
        const cacheKey = this.authFingerprint(userCookie) + '|' + bvid + '|' + String(cid);
        const cached = this.playerDataCache.get(cacheKey);
        if (cached !== undefined)
            return cached;
        return this.playerDataTasks.run(cacheKey, async (sharedSignal) => {
            await this.ensureAnonymousCookies(sharedSignal);
            const data = await this.requestWbiJson('/x/player/wbi/v2', { bvid, cid }, sharedSignal, userCookie ?? null);
            this.playerDataCache.set(cacheKey, data);
            return data;
        }, signal);
    }
    /**
     * Fetch one video subtitle transcript: view for the default cid,
     * WBI-signed player for the track list (and chapter view_points), then the
     * selected track JSON from its CDN host.
     */
    async subtitles(request, signal) {
        const detail = await this.video({ bvid: request.bvid }, signal);
        const target = this.resolvePageInfo(detail, request.cid, request.page);
        const data = await this.playerData(request.bvid, target.cid, signal);
        const viewPoints = parseViewPoints(data);
        const tracks = subtitleTracks(data, this.mediaUrlOptions());
        const track = selectSubtitleTrack(tracks, request.language ?? this.options.subtitleLanguage ?? BILIBILI_DEFAULT_SUBTITLE_LANGUAGE);
        const cues = await this.fetchSubtitleCues(track.url, signal);
        return {
            bvid: request.bvid,
            cid: target.cid,
            language: track.language,
            trackCount: tracks.length,
            cues,
            transcript: cues.map(cue => cue.content).join('\n'),
            ...(viewPoints.length > 0 ? { viewPoints } : {}),
        };
    }
    /**
     * Fetch every danmaku of one video page.
     *
     * The XML list endpoint (`x/v1/dm/list.so`) only returns the first ~600
     * lines, so the complete stream comes from the player's 6-minute protobuf
     * segments (`x/v2/dm/web/seg.so`, segment_index 1..N). The XML endpoint is
     * kept as a fallback when a segment request fails.
     */
    async danmaku(request, signal) {
        const userCookie = await this.resolveEffectiveUserCookie();
        const detail = await this.video({ bvid: request.bvid }, signal);
        const target = this.resolvePageInfo(detail, request.cid, request.page);
        const cid = target.cid;
        const cacheKey = this.authFingerprint(userCookie) + '|' + String(cid);
        const cached = this.danmakuCache.get(cacheKey);
        if (cached !== undefined) {
            return { ...cached, bvid: request.bvid, title: detail.title };
        }
        return this.danmakuTasks.run(cacheKey, async (sharedSignal) => {
            const totalSegments = Math.max(Math.ceil(target.duration / 360), 1);
            const segmentCount = Math.min(totalSegments, BILIBILI_DANMAKU_MAX_SEGMENTS);
            const cappedAtSec = totalSegments > BILIBILI_DANMAKU_MAX_SEGMENTS ? BILIBILI_DANMAKU_MAX_SEGMENTS * 360 : undefined;
            const segmentResults = new Array(segmentCount);
            let incomplete = false;
            let nextIndex = 0;
            const workerCount = Math.min(BILIBILI_DANMAKU_CONCURRENCY, segmentCount);
            const isAborted = () => sharedSignal.aborted;
            const workers = Array.from({ length: workerCount }, async () => {
                while (true) {
                    if (isAborted())
                        throw sharedSignal.reason;
                    const slot = nextIndex++;
                    if (slot >= segmentCount)
                        break;
                    try {
                        const bytes = await this.fetchBinary('/x/v2/dm/web/seg.so', {
                            type: 1,
                            oid: cid,
                            pid: detail.aid,
                            segment_index: slot + 1,
                        }, sharedSignal, userCookie ?? null);
                        segmentResults[slot] = parseDanmakuSegment(bytes);
                    }
                    catch (error) {
                        if (isAborted())
                            throw error;
                        incomplete = true;
                    }
                }
            });
            await Promise.all(workers);
            const entries = [];
            for (const part of segmentResults) {
                if (part !== undefined)
                    entries.push(...part);
            }
            if (entries.length === 0) {
                const xml = await this.fetchText('/x/v1/dm/list.so', { oid: cid }, sharedSignal, userCookie ?? null);
                return {
                    bvid: request.bvid,
                    cid,
                    title: detail.title,
                    entries: parseDanmakuXml(xml),
                    ...(incomplete ? { incomplete: true } : {}),
                };
            }
            entries.sort((a, b) => a.time - b.time);
            const outcome = {
                bvid: request.bvid,
                cid,
                title: detail.title,
                entries,
                ...(incomplete ? { incomplete: true } : {}),
                ...(cappedAtSec === undefined ? {} : { cappedAtSec }),
            };
            if (!incomplete) {
                this.danmakuCache.set(cacheKey, outcome);
            }
            return outcome;
        }, signal);
    }
    /** Fetch one cursor page of top-level comments (WBI-signed main endpoint). */
    async comments(request, signal) {
        await this.ensureAnonymousCookies(signal);
        const resolved = await this.resolveAid(request, signal);
        const offset = request.offset ?? '';
        const data = await this.requestWbiJson('/x/v2/reply/wbi/main', {
            oid: resolved.aid,
            type: 1,
            mode: request.mode === 'time' ? 2 : 3,
            pagination_str: JSON.stringify({ offset }),
            plat: 1,
            web_location: 1315875,
        }, signal);
        return mapCommentsData(data, resolved.bvid, resolved.aid, offset.length === 0);
    }
    /** Fetch one page of replies under a root comment. */
    async commentReplies(request, signal) {
        const resolved = await this.resolveAid(request, signal);
        const page = request.page ?? 1;
        const pageSize = request.pageSize ?? 20;
        const data = await this.requestJson('/x/v2/reply/reply', {
            type: 1,
            oid: resolved.aid,
            root: request.root,
            pn: page,
            ps: pageSize,
        }, signal);
        return mapCommentRepliesData(data, resolved.aid, request.root, page);
    }
    /** Resolve the numeric aid from either an explicit oid or a bvid. */
    async resolveAid(request, signal) {
        if (request.oid !== undefined) {
            return { bvid: request.bvid ?? '', aid: request.oid };
        }
        const bvid = request.bvid?.trim() ?? '';
        if (bvid.length === 0)
            throw new BilibiliError('comments need a bvid or an oid', 'BILIBILI_BAD_REQUEST');
        const detail = await this.video({ bvid }, signal);
        return { bvid, aid: detail.aid };
    }
    /** Fetch one text body (danmaku XML) from the API host, preserving cookies on HTTPS/loopback only. */
    async fetchText(path, params, signal, resolvedCookie) {
        const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params);
        const userCookie = resolvedCookie === undefined ? await this.resolveCookie() : (resolvedCookie ?? undefined);
        const cookie = isCredentialSafeUrl(url) ? this.cookieHeader(userCookie) : undefined;
        const headers = browserHeaders(this.userAgent(), { accept: 'text/xml,application/xml,*/*' });
        if (cookie !== undefined)
            headers.cookie = cookie;
        const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS;
        let response;
        try {
            response = await fetchWithRetry(url, { redirect: 'manual', headers }, timeoutMs, signal);
        }
        catch (cause) {
            if (signal?.aborted === true)
                throw cause;
            throw requestFailure(cause, url);
        }
        this.captureCookies(response);
        if (response.status >= 300 && response.status < 400) {
            cancelBody(response);
            throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED');
        }
        if (!response.ok) {
            cancelBody(response);
            throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED');
        }
        return readResponseTextWithLimit(response, BILIBILI_API_RESPONSE_MAX_BYTES, url, 'bilibili text read failed', signal);
    }
    /** Sign parameters with WBI keys and automatically refresh keys once on -352 risk-control rejection. */
    async requestWbiJson(path, rawParams, signal, resolvedCookie) {
        const pair = await this.resolveWbiKeys(signal);
        const signed = wbiSign(rawParams, pair.imgKey, pair.subKey, this.nowSec());
        try {
            return await this.requestJson(path, signed, signal, false, resolvedCookie);
        }
        catch (error) {
            if (error instanceof BilibiliError && error.bilibiliCode === -352) {
                if (this.wbiKeyPair === pair)
                    this.wbiKeyPair = undefined;
                const fresh = await this.resolveWbiKeys(signal, true);
                const resigned = wbiSign(rawParams, fresh.imgKey, fresh.subKey, this.nowSec());
                return await this.requestJson(path, resigned, signal, false, resolvedCookie);
            }
            throw error;
        }
    }
    /**
     * One GET against the API host, returning the envelope data on code 0.
     * Refuses any redirect (credential-bearing requests must never follow one)
     * and rejects non-JSON bodies and non-zero business codes.
     */
    async requestJson(path, params, signal, allowBusinessError = false, resolvedCookie) {
        const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params);
        const userCookie = resolvedCookie === undefined ? await this.resolveCookie() : (resolvedCookie ?? undefined);
        const cookie = isCredentialSafeUrl(url) ? this.cookieHeader(userCookie) : undefined;
        const headers = browserHeaders(this.userAgent(), { accept: 'application/json' });
        if (cookie !== undefined)
            headers.cookie = cookie;
        const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS;
        let response;
        try {
            response = await fetchWithRetry(url, { redirect: 'manual', headers }, timeoutMs, signal);
        }
        catch (cause) {
            if (signal?.aborted === true)
                throw cause;
            throw requestFailure(cause, url);
        }
        this.captureCookies(response);
        if (response.status >= 300 && response.status < 400) {
            cancelBody(response);
            throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED');
        }
        const rawText = await readResponseTextWithLimit(response, BILIBILI_API_RESPONSE_MAX_BYTES, url, 'bilibili JSON read failed', signal);
        let body;
        try {
            body = JSON.parse(rawText);
        }
        catch (cause) {
            if (!response.ok) {
                const snippet = safeSlice(rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 160);
                const detail = snippet.length > 0 ? ': ' + snippet : '';
                if (response.status === 412) {
                    throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { cause, bilibiliCode: -412 });
                }
                throw new BilibiliError('bilibili returned HTTP ' + String(response.status) + detail, 'BILIBILI_REQUEST_FAILED', { cause });
            }
            throw new BilibiliError('bilibili response was not JSON (HTTP ' + String(response.status) + ')', 'BILIBILI_BAD_RESPONSE', { cause });
        }
        if (!response.ok && (typeof body !== 'object' || body === null || Array.isArray(body) || typeof body.code !== 'number')) {
            const snippet = safeSlice(rawText.replace(/\s+/g, ' ').trim(), 160);
            const detail = snippet.length > 0 ? ': ' + snippet : '';
            if (response.status === 412) {
                throw new BilibiliError('bilibili risk control rejected the request (HTTP 412)' + detail, 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 });
            }
            throw new BilibiliError('bilibili returned HTTP ' + String(response.status) + detail, 'BILIBILI_REQUEST_FAILED');
        }
        const envelope = narrowEnvelope(body);
        // nav 在未登录时返回 -101, 但 data.wbi_img 仍然可用 —— WBI 签名必需的密钥
        // 就在这里, 所以 nav 必须容忍业务错误码。
        if (envelope.code !== 0 && !allowBusinessError)
            throw businessError(envelope);
        if (!response.ok && !allowBusinessError) {
            throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED');
        }
        return envelope.data;
    }
    /** Fetch one binary body (danmaku protobuf) from the API host. */
    async fetchBinary(path, params, signal, resolvedCookie) {
        const url = buildApiUrl(this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL, path, params);
        const userCookie = resolvedCookie === undefined ? await this.resolveCookie() : (resolvedCookie ?? undefined);
        const cookie = isCredentialSafeUrl(url) ? this.cookieHeader(userCookie) : undefined;
        const headers = browserHeaders(this.userAgent(), { accept: '*/*' });
        if (cookie !== undefined)
            headers.cookie = cookie;
        const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS;
        let response;
        try {
            response = await fetchWithRetry(url, { redirect: 'manual', headers }, timeoutMs, signal);
        }
        catch (cause) {
            if (signal?.aborted === true)
                throw cause;
            throw requestFailure(cause, url);
        }
        this.captureCookies(response);
        if (response.status >= 300 && response.status < 400) {
            cancelBody(response);
            throw new BilibiliError('bilibili refused a redirect (HTTP ' + String(response.status) + ') from ' + url.host, 'BILIBILI_REDIRECT_REFUSED');
        }
        if (!response.ok) {
            cancelBody(response);
            throw new BilibiliError('bilibili returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED');
        }
        return readResponseBytesWithLimit(response, BILIBILI_API_RESPONSE_MAX_BYTES, url, 'bilibili binary read failed', signal);
    }
    /** Resolve the WBI key pair, reusing a fresh cached/persisted pair and coalescing concurrent nav requests. */
    async resolveWbiKeys(signal, bypassDisk = false) {
        if (!bypassDisk)
            await this.ensurePersistedStateLoaded(signal);
        const cached = this.wbiKeyPair;
        const now = this.now();
        if (cached !== undefined && now - cached.fetchedAt < BILIBILI_WBI_KEY_TTL_MS)
            return cached;
        return this.wbiKeyTask.run(async (sharedSignal) => {
            const data = await this.requestJson('/x/web-interface/nav', {}, sharedSignal, true);
            const pair = wbiKeysFromData(data, this.now());
            this.wbiKeyPair = pair;
            this.schedulePersistState();
            return pair;
        }, signal);
    }
    /**
     * Fetch one subtitle track JSON cue file from its CDN host. Deliberately
     * sends no cookie: the API credential is scoped to the API host only.
     * Enforces media URL allowlist and a 10 MiB streaming byte ceiling.
     */
    async fetchSubtitleCues(rawUrl, signal) {
        const url = assertAllowedMediaUrl(rawUrl, this.mediaUrlOptions()).toString();
        const cached = this.subtitleCuesCache.get(url);
        if (cached !== undefined)
            return cached;
        return this.subtitleCuesTasks.run(url, async (sharedSignal) => {
            const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS;
            let response;
            try {
                response = await fetchWithRetry(url, { redirect: 'manual', headers: browserHeaders(this.userAgent(), { accept: 'application/json' }) }, timeoutMs, sharedSignal);
            }
            catch (cause) {
                if (sharedSignal.aborted)
                    throw cause;
                throw requestFailure(cause, url, 'bilibili subtitle fetch failed');
            }
            if (response.status >= 300 && response.status < 400) {
                cancelBody(response);
                throw new BilibiliError('bilibili refused a subtitle redirect (HTTP ' + String(response.status) + ')', 'BILIBILI_REDIRECT_REFUSED');
            }
            if (!response.ok) {
                cancelBody(response);
                throw new BilibiliError('bilibili subtitle CDN returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED');
            }
            const rawText = await readResponseTextWithLimit(response, BILIBILI_SUBTITLE_MAX_BYTES, url, 'bilibili subtitle read failed', sharedSignal);
            let body;
            try {
                body = JSON.parse(rawText);
            }
            catch (cause) {
                throw new BilibiliError('bilibili subtitle response was not JSON (HTTP ' + String(response.status) + ')', 'BILIBILI_BAD_RESPONSE', { cause });
            }
            const cues = parseSubtitleCues(body);
            this.subtitleCuesCache.set(url, cues);
            return cues;
        }, signal);
    }
    /**
     * Bootstrap the anonymous buvid3 cookie from the homepage once per
     * instance (coalesced across concurrent callers without sharing AbortSignals).
     */
    async ensureAnonymousCookies(signal) {
        await this.ensurePersistedStateLoaded(signal);
        if (this.anonymousCookies.has('buvid3') || this.bootstrapAttempted)
            return;
        const timeoutMs = this.options.requestTimeoutMs ?? BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS;
        await this.bootstrapTask.run(async (sharedSignal) => {
            if (this.anonymousCookies.has('buvid3') || this.bootstrapAttempted)
                return;
            try {
                const response = await fetchWithRetry(BILIBILI_COOKIE_BOOTSTRAP_URL, {
                    redirect: 'manual',
                    headers: browserHeaders(this.userAgent()),
                }, timeoutMs, sharedSignal);
                const beforeSize = this.anonymousCookies.size;
                this.captureCookies(response);
                cancelBody(response);
                this.bootstrapAttempted = true;
                if (this.anonymousCookies.size > beforeSize) {
                    this.schedulePersistState();
                }
            }
            catch {
                // Only the bootstrap fetch is swallowed: the homepage cookie is an
                // availability aid, never a precondition for execution.
            }
        }, signal);
    }
    /** Merge only allowlisted non-sensitive anonymous Set-Cookie values into the jar (never captures SESSDATA/bili_jct). */
    captureCookies(response) {
        for (const line of response.headers.getSetCookie()) {
            const match = /^([A-Za-z0-9_.-]+)=([^;]*)/.exec(line);
            if (match === null)
                continue;
            const name = match[1] ?? '';
            const value = match[2] ?? '';
            if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && value.length > 0) {
                this.anonymousCookies.set(name, value);
            }
        }
    }
    /** Normalized API host key used to isolate persisted handshake state across baseUrls. */
    stateHostKey() {
        return (this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    }
    /** Load optional persisted non-sensitive handshake state (WBI keys + anonymous buvid3) once asynchronously. */
    async ensurePersistedStateLoaded(signal) {
        const stateFile = this.options.stateFile?.trim();
        if (this.stateLoaded || stateFile === undefined || stateFile.length === 0)
            return;
        await this.stateLoadTask.run(async () => {
            if (this.stateLoaded)
                return;
            try {
                const raw = await readFile(stateFile, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed.version !== 1 || typeof parsed.hosts !== 'object' || parsed.hosts === null)
                    return;
                const entry = parsed.hosts[this.stateHostKey()];
                if (entry === undefined || typeof entry !== 'object' || entry === null)
                    return;
                const now = this.now();
                if (this.wbiKeyPair === undefined &&
                    entry.wbiKeyPair !== undefined &&
                    typeof entry.wbiKeyPair.imgKey === 'string' &&
                    typeof entry.wbiKeyPair.subKey === 'string' &&
                    typeof entry.wbiKeyPair.fetchedAt === 'number' &&
                    entry.wbiKeyPair.imgKey.length > 0 &&
                    entry.wbiKeyPair.subKey.length > 0 &&
                    now - entry.wbiKeyPair.fetchedAt >= 0 &&
                    now - entry.wbiKeyPair.fetchedAt < BILIBILI_WBI_KEY_TTL_MS) {
                    this.wbiKeyPair = {
                        imgKey: entry.wbiKeyPair.imgKey,
                        subKey: entry.wbiKeyPair.subKey,
                        fetchedAt: entry.wbiKeyPair.fetchedAt,
                    };
                }
                if (!this.anonymousCookies.has('buvid3') &&
                    entry.anonymousCookies !== undefined &&
                    typeof entry.anonymousCookies === 'object' &&
                    entry.anonymousCookies !== null &&
                    typeof entry.cookiesSavedAt === 'number' &&
                    now - entry.cookiesSavedAt >= 0 &&
                    now - entry.cookiesSavedAt < ANON_COOKIE_STATE_TTL_MS) {
                    for (const [name, value] of Object.entries(entry.anonymousCookies)) {
                        if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && typeof value === 'string' && value.length > 0) {
                            this.anonymousCookies.set(name, value);
                        }
                    }
                }
            }
            catch {
                // Missing, unreadable, or corrupt state files degrade silently to memory.
            }
            finally {
                this.stateLoaded = true;
            }
        }, signal);
    }
    /** Enqueue an atomic, non-blocking write of non-sensitive handshake state (never persists user SESSDATA). */
    schedulePersistState() {
        const stateFile = this.options.stateFile?.trim();
        if (stateFile === undefined || stateFile.length === 0)
            return;
        const hostKey = this.stateHostKey();
        const wbiSnapshot = this.wbiKeyPair === undefined ? undefined : { ...this.wbiKeyPair };
        const anonSnapshot = {};
        for (const [name, value] of this.anonymousCookies) {
            if (PERSISTED_ANON_COOKIE_ALLOWLIST.has(name) && value.length > 0) {
                anonSnapshot[name] = value;
            }
        }
        const hasAnon = Object.keys(anonSnapshot).length > 0;
        if (wbiSnapshot === undefined && !hasAnon)
            return;
        const savedAt = this.now();
        this.stateWriteChain = this.stateWriteChain.then(async () => {
            try {
                let store = { version: 1, hosts: {} };
                try {
                    const existing = JSON.parse(await readFile(stateFile, 'utf8'));
                    if (existing.version === 1 && typeof existing.hosts === 'object' && existing.hosts !== null) {
                        store = { version: 1, hosts: { ...existing.hosts } };
                    }
                }
                catch {
                    // Fresh store on first write or corrupt file.
                }
                const prev = store.hosts[hostKey] ?? {};
                store.hosts[hostKey] = {
                    ...(wbiSnapshot !== undefined ? { wbiKeyPair: wbiSnapshot } : (prev.wbiKeyPair !== undefined ? { wbiKeyPair: prev.wbiKeyPair } : {})),
                    ...(hasAnon
                        ? { anonymousCookies: anonSnapshot, cookiesSavedAt: savedAt }
                        : (prev.anonymousCookies !== undefined ? { anonymousCookies: prev.anonymousCookies, ...(prev.cookiesSavedAt === undefined ? {} : { cookiesSavedAt: prev.cookiesSavedAt }) } : {})),
                };
                await mkdir(dirname(stateFile), { recursive: true });
                const tmpPath = stateFile + '.tmp.' + String(process.pid) + '.' + Math.random().toString(36).slice(2, 8);
                await writeFile(tmpPath, JSON.stringify(store, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
                try {
                    await rename(tmpPath, stateFile);
                }
                catch {
                    await unlink(tmpPath).catch(() => undefined);
                }
            }
            catch {
                // State persistence failure must never break API requests.
            }
        });
    }
    mediaUrlOptions() {
        return {
            ...(this.options.allowUntrustedMediaHosts === true ? { allowUntrustedMediaHosts: true } : {}),
            ...(this.options.allowedMediaHosts !== undefined ? { allowedMediaHosts: this.options.allowedMediaHosts } : {}),
        };
    }
    /** Return the resolved user cookie only when the configured baseUrl permits sending credentials. */
    async resolveEffectiveUserCookie() {
        const base = new URL((this.options.baseUrl ?? BILIBILI_DEFAULT_BASE_URL).trim());
        if (!isCredentialSafeUrl(base))
            return undefined;
        return this.resolveCookie();
    }
    /** Hash the active user credential for cache-key isolation without storing plaintext secrets. */
    authFingerprint(userCookie) {
        if (userCookie === undefined || userCookie.length === 0)
            return 'anon';
        return createHash('sha256').update(userCookie).digest('hex').slice(0, 16);
    }
    /**
     * One Cookie header joining the anonymous jar with the resolved user
     * credential; undefined when both are empty. A credential already carrying
     * an equals sign passes through as a full cookie header; a bare SESSDATA
     * token is wrapped with its cookie name.
     * @param userCookie - the optional resolved credential.
     * @returns the header value, when anything is present.
     */
    cookieHeader(userCookie) {
        const parts = [];
        for (const [name, value] of this.anonymousCookies)
            parts.push(name + '=' + value);
        if (userCookie !== undefined && userCookie.length > 0) {
            parts.push(userCookie.includes('=') ? userCookie : 'SESSDATA=' + userCookie);
        }
        return parts.length > 0 ? parts.join('; ') : undefined;
    }
    /** The effective user agent for every request this provider makes. */
    userAgent() {
        return this.options.userAgent ?? BILIBILI_DEFAULT_USER_AGENT;
    }
    /**
     * Resolve the optional user credential. The literal option wins, then a
     * readable cookie file (re-read asynchronously on every request, so a rotated
     * token applies without a restart), then the environment variable, then an
     * optional dynamic cookieResolver. A bare SESSDATA token and a full Cookie
     * header are both accepted.
     * @returns the credential text, or undefined for anonymous access.
     */
    async resolveCookie() {
        const literal = this.options.cookie?.trim();
        if (literal !== undefined && literal.length > 0)
            return literal;
        const file = this.options.cookieFile?.trim();
        if (file !== undefined && file.length > 0) {
            try {
                const text = (await readFile(file, 'utf8')).trim();
                if (text.length > 0)
                    return text;
            }
            catch {
                // A missing or unreadable file is not an error: fall through to the environment.
            }
        }
        const envName = this.options.cookieEnv?.trim();
        if (envName !== undefined && envName.length > 0) {
            const value = process.env[envName]?.trim();
            if (value !== undefined && value.length > 0)
                return value;
        }
        if (this.options.cookieResolver !== undefined) {
            try {
                const resolved = (await this.options.cookieResolver())?.trim();
                if (resolved !== undefined && resolved.length > 0)
                    return resolved;
            }
            catch {
                // Dynamic resolver errors degrade gracefully to anonymous access.
            }
        }
        return undefined;
    }
    /** Epoch milliseconds from the injected clock or the real one. */
    now() {
        return this.options.now?.() ?? Date.now();
    }
    /** Unix seconds from the injected clock or the real one. */
    nowSec() {
        return Math.floor(this.now() / 1000);
    }
}
//# sourceMappingURL=provider.js.map