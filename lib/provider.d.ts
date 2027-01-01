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
import type { BilibiliCommentRepliesResult, BilibiliCommentsResult, BilibiliCredentialScope, BilibiliDanmakuResult, BilibiliPlayUrlResult, BilibiliPlayerInfo, BilibiliSearchRequest, BilibiliSearchResult, BilibiliSubtitlesResult, BilibiliVideoDetail } from './types.ts';
export { BILIBILI_ERROR_CODES, BilibiliError } from './types.ts';
export type { BilibiliCredentialScope, BilibiliErrorCode } from './types.ts';
export { AsyncSemaphore, BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN, BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES, BILIBILI_API_RESPONSE_MAX_BYTES, BILIBILI_BROWSER_HEADERS, BILIBILI_DEFAULT_USER_AGENT, BILIBILI_IMAGE_MAX_BYTES, BILIBILI_SUBTITLE_MAX_BYTES, CoalescedTask, KeyedCoalescedTasks, TLS_INTERCEPTION_CODES, TtlLruCache, assertAllowedMediaUrl, browserHeaders, buildApiUrl, expandHomePath, isCredentialSafeUrl, isLoopbackHostname, isRedirectStatus, normalizeAllowedMediaHost, normalizeBaseUrlHostKey, requestFailure, safeSlice, validateApiBaseUrl, } from './http.ts';
export type { BrowserHeaderProfile, MediaUrlCheckOptions } from './http.ts';
export { decodeXmlEntities, hasRiskControlVoucher, mapComment, mapCommentRepliesData, mapCommentReply, mapCommentsData, mapDashPlayUrlData, mapPlayUrlData, mapSearchData, mapVideoData, mapVideoshotData, parseDanmakuSegment, parseDanmakuXml, parseSubtitleCues, parseViewPoints, previewPicOf, resolveVideoPageTarget, selectSubtitleTrack, subtitleTracks, } from './parsers.ts';
/** Provider registry id for the official API implementation. */
export declare const BILIBILI_PROVIDER_ID = "bilibili-official";
/** Default API base URL. */
export declare const BILIBILI_DEFAULT_BASE_URL = "https://api.bilibili.com";
/** Default per-request cooperative timeout (ms). */
export declare const BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS = 30000;
/** How long resolved WBI keys are reused before re-fetching from the nav API. */
export declare const BILIBILI_WBI_KEY_TTL_MS: number;
/** The search endpoint hard ceiling on page size. */
export declare const BILIBILI_SEARCH_MAX_PAGE_SIZE = 50;
/** Default subtitle language preference tag. */
export declare const BILIBILI_DEFAULT_SUBTITLE_LANGUAGE = "zh-CN";
/** Homepage URL whose Set-Cookie supplies the anonymous buvid3 bootstrap. */
export declare const BILIBILI_COOKIE_BOOTSTRAP_URL = "https://www.bilibili.com/";
/** Maximum 6-minute danmaku protobuf segments fetched per video part (180 minutes). */
export declare const BILIBILI_DANMAKU_MAX_SEGMENTS = 30;
/** Bounded concurrency when fetching danmaku protobuf segments. */
export declare const BILIBILI_DANMAKU_CONCURRENCY = 5;
/** In-memory TTL for cached per-cid danmaku datasets so offset pagination is instant. */
export declare const BILIBILI_DANMAKU_CACHE_TTL_MS: number;
/** In-memory TTL for cached `/x/web-interface/view` video metadata and subtitle cue payloads. */
export declare const BILIBILI_VIDEO_CACHE_TTL_MS: number;
/** In-memory TTL for cached `/x/player/wbi/v2` player metadata (subtitle tracks + view points). */
export declare const BILIBILI_PLAYER_CACHE_TTL_MS: number;
/** In-memory TTL for cached video search pages. */
export declare const BILIBILI_SEARCH_CACHE_TTL_MS: number;
/** Default cooldown applied to subsequent API requests after HTTP 412/429 or risk-control rejection (ms). */
export declare const BILIBILI_DEFAULT_RISK_COOLDOWN_MS = 1500;
/**
 * Distinguish a full Cookie header (`SESSDATA=...; buvid3=...` or `name=value`)
 * from a bare SESSDATA token (including tokens that happen to end with Base64
 * `=` / `==` padding or contain non-key characters such as commas before `=`).
 */
export declare function isCookieHeaderFormat(value: string): boolean;
/** Options for one provider instance; the plugin resolves the cookie. */
export interface BilibiliOfficialProviderOptions {
    /** API base URL; defaults to BILIBILI_DEFAULT_BASE_URL. */
    baseUrl?: string;
    /** Optional Cookie header value resolved by the plugin from the environment. */
    cookie?: string;
    /**
     * File holding a bare SESSDATA token or a full Cookie header. Re-read on
     * every request, so a rotated token applies without restarting the app; a
     * missing or unreadable file is ignored.
     */
    cookieFile?: string;
    /** Environment variable naming the cookie, read when neither cookie nor cookieFile resolves. */
    cookieEnv?: string;
    /** Optional async/sync dynamic cookie resolver checked after cookie/cookieFile/cookieEnv. */
    cookieResolver?: () => Promise<string | undefined> | string | undefined;
    /**
     * Optional file path for persisting non-sensitive anonymous handshake state
     * (WBI keys + anonymous buvid3 jar) across process restarts. Never stores
     * user credentials (SESSDATA). Disabled by default when omitted.
     */
    stateFile?: string;
    /** Optional override for short-lived response cache TTL (ms); set 0 to disable video/player/search caches. */
    cacheTtlMs?: number;
    /** User-Agent header; defaults to BILIBILI_DEFAULT_USER_AGENT. */
    userAgent?: string;
    /** Per-request timeout (ms); defaults to BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS. */
    requestTimeoutMs?: number;
    /** Preferred subtitle language tag; exact match wins, else the first track. */
    subtitleLanguage?: string;
    /** Epoch-milliseconds clock, injected for deterministic key-ttl tests. */
    now?: () => number;
    /** Explicit test-only switch allowing non-allowlisted HTTP(S) media/subtitle hosts. */
    allowUntrustedMediaHosts?: boolean;
    /** Optional additional trusted media/CDN domain suffixes. */
    allowedMediaHosts?: readonly string[];
    /**
     * Controls which endpoints attach optional user credentials (`SESSDATA`):
     * - `'minimal'` (default): `/nav` and `/videoshot` are strictly anonymous;
     *   `/view` and danmaku run anonymous-first (`/view` auto-upgrades to `SESSDATA`
     *   once on `-101`); `subtitles`, `playurl`, `comments`, and `search` attach
     *   `SESSDATA` when configured.
     * - `'all'`: attaches `SESSDATA` across standard API endpoints (except `/nav`
     *   and `/videoshot`).
     */
    credentialScope?: BilibiliCredentialScope;
    /** Optional minimum spacing (ms) between outbound API requests; default 0 (disabled). */
    minRequestIntervalMs?: number;
    /** Cooldown (ms) applied to subsequent API requests after HTTP 412/429 or risk control; default 1500. Set 0 to disable. */
    riskCooldownMs?: number;
}
/**
 * The official provider. One instance per plugin; WBI keys, anonymous cookies,
 * video metadata, player data, subtitle cues, search pages, and danmaku are
 * cached with bounded LRU TTL and caller-isolated Promise coalescing.
 */
export declare class BilibiliOfficialProvider {
    readonly id = "bilibili-official";
    private wbiKeyPair;
    private readonly wbiKeyTask;
    private readonly bootstrapTask;
    private readonly stateLoadTask;
    private stateLoaded;
    private bootstrapAttempted;
    private stateWriteChain;
    private readonly apiPacerGate;
    private lastApiDispatchAt;
    private riskCooldownUntil;
    private readonly danmakuCache;
    private readonly danmakuTasks;
    private readonly videoCache;
    private readonly videoTasks;
    private readonly playerDataCache;
    private readonly playerDataTasks;
    private readonly subtitleCuesCache;
    private readonly subtitleCuesTasks;
    private readonly searchCache;
    private readonly searchTasks;
    private readonly anonymousCookies;
    private anonymousCookiesSavedAt;
    private anonStateEpoch;
    private readonly options;
    constructor(options?: BilibiliOfficialProviderOptions);
    /** Wait for any pending asynchronous handshake state persistence write (useful for clean shutdown/tests). */
    flushState(): Promise<void>;
    /** Always usable: anonymous access needs no credentials. */
    available(): boolean;
    /** Search videos; drops rows without a bvid (ad slots) and strips markup. */
    search(request: BilibiliSearchRequest, signal?: AbortSignal): Promise<BilibiliSearchResult>;
    /** Fetch one video full metadata (auth-isolated short TTL LRU + in-flight coalescing). */
    video(request: {
        readonly bvid: string;
    }, signal?: AbortSignal): Promise<BilibiliVideoDetail>;
    /** Resolve target part cid and duration: explicit cid wins, then 1-based page, else P1. */
    private resolvePageInfo;
    /**
     * Fetch one video's playable stream URL.
     * For qn >= 80 (1080P+) tries DASH first (fnval=16), because Bilibili only
     * exposes 1080P to logged-in non-VIP accounts via separate video+audio DASH
     * streams; falls back to single-segment durl mp4 when DASH is unavailable or
     * does not grant the requested quality. Lower qualities (<= 720P) stay on the
     * compact single-segment durl endpoint, keeping `bilibili_frames` extract
     * mode on single-file mp4 streams.
     */
    playurl(request: {
        readonly bvid: string;
        readonly cid?: number;
        readonly page?: number;
        readonly qn?: number;
    }, signal?: AbortSignal): Promise<BilibiliPlayUrlResult>;
    /** Promote the first media-allowlisted URL to primary (normalizing default-port http->https) while keeping remaining candidates in backupUrls. */
    private preferAllowedCandidates;
    /** Apply media-host allowlist promotion and http->https normalization to one DASH stream track. */
    private preferAllowedDashStream;
    /** Promote the first media-allowlisted candidate URL to primary (normalizing default-port http->https) across durl and DASH video/audio streams while keeping remaining candidates in backupUrls. */
    private preferAllowedPlayUrl;
    /**
     * Fetch preview sprite sheet metadata from `/x/player/videoshot`.
     * Runs strictly anonymous (never attaches user SESSDATA) and falls back to an
     * empty object when a video has no generated videoshot sprite.
     */
    playerInfo(request: {
        readonly bvid: string;
        readonly cid: number;
    }, signal?: AbortSignal): Promise<BilibiliPlayerInfo>;
    /** Fetch raw bytes from an image CDN (sprite/cover); enforces media URL allowlist and 16 MiB byte limit. */
    fetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array>;
    /** WBI-signed player metadata for one video page (used for subtitle tracks and view points). */
    private playerData;
    /**
     * Fetch one video subtitle transcript: view for the default cid,
     * WBI-signed player for the track list (and chapter view_points), then the
     * selected track JSON from its CDN host.
     */
    subtitles(request: {
        readonly bvid: string;
        readonly cid?: number;
        readonly page?: number;
        readonly language?: string;
    }, signal?: AbortSignal): Promise<BilibiliSubtitlesResult>;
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
    danmaku(request: {
        readonly bvid: string;
        readonly cid?: number;
        readonly page?: number;
    }, signal?: AbortSignal): Promise<BilibiliDanmakuResult>;
    /** Fetch one cursor page of top-level comments (WBI-signed main endpoint). */
    comments(request: {
        readonly bvid?: string;
        readonly oid?: number;
        readonly mode?: 'hot' | 'time';
        readonly offset?: string;
    }, signal?: AbortSignal): Promise<BilibiliCommentsResult>;
    /** Fetch one page of replies under a root comment. */
    commentReplies(request: {
        readonly bvid?: string;
        readonly oid?: number;
        readonly root: string;
        readonly page?: number;
        readonly pageSize?: number;
    }, signal?: AbortSignal): Promise<BilibiliCommentRepliesResult>;
    /** Resolve the numeric aid from either an explicit oid or a bvid. */
    private resolveAid;
    /** Fetch one text body (danmaku XML) from the API host, preserving cookies on HTTPS/loopback only. */
    private fetchText;
    /** Sign parameters with WBI keys and automatically refresh keys once on -352 risk-control rejection. */
    private requestWbiJson;
    /**
     * One GET against the API host, returning the envelope data on code 0.
     * Refuses any redirect (credential-bearing requests must never follow one),
     * detects silent `v_voucher` risk-control responses, and rejects non-JSON
     * bodies and non-zero business codes (except explicitly allowlisted codes).
     */
    private requestJson;
    /** Fetch one binary body (danmaku protobuf) from the API host. */
    private fetchBinary;
    /** Resolve the WBI key pair, reusing a fresh cached/persisted pair and coalescing concurrent nav requests (strictly anonymous). */
    private resolveWbiKeys;
    /**
     * Fetch one subtitle track JSON cue file from its CDN host. Deliberately
     * sends no cookie: the API credential is scoped to the API host only.
     * Enforces media URL allowlist and a 10 MiB streaming byte ceiling.
     */
    private fetchSubtitleCues;
    /**
     * Bootstrap the anonymous buvid3 cookie from the homepage once per
     * instance (coalesced across concurrent callers without sharing AbortSignals).
     * Skips direct homepage probing when baseUrl points at a non-official proxy.
     */
    private ensureAnonymousCookies;
    /** Clear risk-flagged anonymous cookies (both in memory and in stateFile) so future requests re-bootstrap cleanly. */
    private invalidateAnonymousRiskState;
    /** Merge only allowlisted non-sensitive anonymous Set-Cookie values into the jar (never captures SESSDATA/bili_jct). */
    private captureCookies;
    /** Normalized API host key used to isolate persisted handshake state across baseUrls. */
    private stateHostKey;
    /** Resolved stateFile path with leading `~/` expanded, or undefined when disabled. */
    private resolvedStateFile;
    /** Load optional persisted non-sensitive handshake state (WBI keys + anonymous buvid3) once asynchronously. */
    private ensurePersistedStateLoaded;
    /** Enqueue an atomic, non-blocking write of non-sensitive handshake state (never persists user SESSDATA). */
    private schedulePersistState;
    private credentialScope;
    /** Record a short cooldown window after risk-control or rate-limit responses. */
    private recordRiskCooldown;
    /**
     * Enforce optional client-side minimum spacing (`minRequestIntervalMs`) and
     * post-risk-control cooldown (`riskCooldownMs`) before outbound API calls.
     * Uses an abort-aware single-permit gate so cancelled waiters leave cleanly
     * without inflating delay for subsequent callers, and re-checks cooldown
     * updates after waking so newly triggered 412/429 windows are honored.
     */
    private paceApiRequest;
    private mediaUrlOptions;
    /** Return the resolved user cookie only when the configured baseUrl permits sending credentials. */
    private resolveEffectiveUserCookie;
    /** Hash the active user credential for cache-key isolation without storing plaintext secrets. */
    private authFingerprint;
    /**
     * One Cookie header joining the anonymous jar with the resolved user
     * credential; undefined when both are empty. Keys already supplied inside a
     * full user Cookie header take precedence over anonymous defaults (avoiding
     * duplicate `buvid3=anon; buvid3=real`). A bare SESSDATA token (including
     * Base64-padded tokens ending with `=`) is wrapped with `SESSDATA=`.
     * @param userCookie - the optional resolved credential.
     * @returns the header value, when anything is present.
     */
    private cookieHeader;
    /** The effective user agent for every request this provider makes. */
    private userAgent;
    /**
     * Resolve the optional user credential. The literal option wins, then a
     * readable cookie file (re-read asynchronously on every request, expanding
     * leading `~/` and ignoring blank/`#` comment lines), then the environment
     * variable, then an optional dynamic cookieResolver. A bare SESSDATA token
     * and a full Cookie header are both accepted.
     * @returns the credential text, or undefined for anonymous access.
     */
    private resolveCookie;
    /** Epoch milliseconds from the injected clock or the real one. */
    private now;
    /** Unix seconds from the injected clock or the real one. */
    private nowSec;
}
