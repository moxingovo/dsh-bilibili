/**
 * dsh-bilibili: one DeepSeek Harness plugin that registers all seven Bilibili
 * tools (bilibili_search / bilibili_video / bilibili_subtitles /
 * bilibili_playurl / bilibili_frames / bilibili_danmaku / bilibili_comments)
 * with its official API provider. Anonymous by default with risk-control
 * bootstrapping; an optional SESSDATA from config, cookieFile, or the
 * environment unlocks login-gated subtitles and higher-quality streams.
 * bilibili_frames returns real video frames as images for image-capable models.
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { BilibiliCredentialScope } from './types.ts';
export { AsyncSemaphore, BilibiliOfficialProvider, BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN, BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES, BILIBILI_API_RESPONSE_MAX_BYTES, BILIBILI_BROWSER_HEADERS, BILIBILI_COOKIE_BOOTSTRAP_URL, BILIBILI_DANMAKU_CACHE_TTL_MS, BILIBILI_DANMAKU_CONCURRENCY, BILIBILI_DANMAKU_MAX_SEGMENTS, BILIBILI_DEFAULT_BASE_URL, BILIBILI_DEFAULT_REQUEST_TIMEOUT_MS, BILIBILI_DEFAULT_RISK_COOLDOWN_MS, BILIBILI_DEFAULT_SUBTITLE_LANGUAGE, BILIBILI_DEFAULT_USER_AGENT, BILIBILI_IMAGE_MAX_BYTES, BILIBILI_PLAYER_CACHE_TTL_MS, BILIBILI_PROVIDER_ID, BILIBILI_SEARCH_CACHE_TTL_MS, BILIBILI_SEARCH_MAX_PAGE_SIZE, BILIBILI_SUBTITLE_MAX_BYTES, BILIBILI_VIDEO_CACHE_TTL_MS, BILIBILI_WBI_KEY_TTL_MS, KeyedCoalescedTasks, TLS_INTERCEPTION_CODES, TtlLruCache, assertAllowedMediaUrl, browserHeaders, buildApiUrl, expandHomePath, hasRiskControlVoucher, isCookieHeaderFormat, isCredentialSafeUrl, isLoopbackHostname, isRedirectStatus, mapDashPlayUrlData, mapPlayUrlData, mapSearchData, mapVideoData, mapVideoshotData, normalizeAllowedMediaHost, normalizeBaseUrlHostKey, parseSubtitleCues, parseViewPoints, previewPicOf, requestFailure, resolveVideoPageTarget, selectSubtitleTrack, subtitleTracks, validateApiBaseUrl } from './provider.ts';
export { avToBv, clearShortLinkCache, extractBvid, resolveBvidInput } from './links.ts';
export type { BilibiliOfficialProviderOptions, BrowserHeaderProfile, MediaUrlCheckOptions } from './provider.ts';
export { BILIBILI_ERROR_CODES, BilibiliError } from './types.ts';
export type { BilibiliComment, BilibiliCommentRepliesResult, BilibiliCommentReply, BilibiliCommentsResult, BilibiliCredentialScope, BilibiliDanmakuEntry, BilibiliDanmakuResult, BilibiliDashStream, BilibiliErrorCode, BilibiliPlayUrlResult, BilibiliPlayerInfo, BilibiliProviderLike, BilibiliSearchOrder, BilibiliSearchRequest, BilibiliSearchResult, BilibiliSubtitleCue, BilibiliSubtitleTrack, BilibiliSubtitlesResult, BilibiliVideoDetail, BilibiliVideoPage, BilibiliVideoSummary, BilibiliViewPoint, } from './types.ts';
export { BILIBILI_SEARCH_DEFAULT_PAGE_SIZE, BILIBILI_SUBTITLES_MAX_CHARS, BVID_PATTERN, PLAYURL_QUALITIES, applyBilibiliSearchTool, applyBilibiliVideoTool, applyBilibiliSubtitleTool, applyBilibiliPlayUrlTool, boundTranscript, formatPlayUrlOutput, formatSearchOutput, formatSubtitleOutput, formatVideoOutput, parsePlayUrlArgs, parseSearchArgs, parseSubtitleArgs, parseVideoArgs, presentSearchCall, presentSearchResult, presentSubtitleCall, presentSubtitleResult, presentVideoCall, presentVideoResult, rethrowBilibiliToolError, sanitizeMarkdownLinkText, subtitleOutput, } from './tools.ts';
export type { BilibiliPlayUrlArgs, BilibiliSearchArgs, BilibiliSubtitleOutput } from './tools.ts';
export { MIXIN_KEY_ENC_TAB, mixinKey, wbiSign } from './wbi.ts';
export { BILIBILI_FRAMES_DEFAULT_COUNT, BILIBILI_FRAMES_DOWNLOAD_TIMEOUT_MS, BILIBILI_FRAMES_EXTRACT_CONCURRENCY, BILIBILI_FRAMES_MAX_COUNT, BILIBILI_FRAMES_MAX_DOWNLOAD_BYTES, DEFAULT_FFMPEG_ENV, FRAME_MODES, applyBilibiliFramesTool, buildExtractFfmpegArgs, buildMinimalSubprocessEnv, downloadExtractStream, downloadVideoToFile, imageMediaTypeOf, parseFramesArgs, resolveFfmpegCommand, runCommand, selectSpriteIndices, } from './frames.ts';
export type { BilibiliFrameImage, BilibiliFrameMode, BilibiliFramesArgs, BilibiliFramesOptions, BilibiliFramesValue } from './frames.ts';
export { BILIBILI_COMMENTS_MAX_CHARS, BILIBILI_DANMAKU_DEFAULT_LIMIT, BILIBILI_DANMAKU_MAX_CHARS, BILIBILI_DANMAKU_MAX_LIMIT, DANMAKU_MODES, applyBilibiliCommentsTool, applyBilibiliDanmakuTool, commentsValue, danmakuValue, parseCommentsArgs, parseDanmakuArgs, } from './social.ts';
export type { BilibiliCommentsArgs, BilibiliDanmakuArgs, BilibiliDanmakuValue } from './social.ts';
export { decodeXmlEntities, mapComment, mapCommentRepliesData, mapCommentReply, mapCommentsData, parseDanmakuSegment, parseDanmakuXml } from './provider.ts';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "dsh-plugin-bilibili";
/** Services required before the plugin starts. */
export declare const inject: string[];
/** Default cooperative tool-call timeout budget (ms). */
export declare const DEFAULT_BILIBILI_TOOL_TIMEOUT_MS = 30000;
/** Default cooperative timeout budget (ms) for `bilibili_frames` (covers stream download + ffmpeg). */
export declare const DEFAULT_BILIBILI_FRAMES_TIMEOUT_MS = 180000;
/** Environment variable naming the optional Bilibili session cookie. */
export declare const DEFAULT_COOKIE_ENV = "BILIBILI_SESSDATA";
/** Plugin config; every field is optional with env and constant defaults. */
export interface Config {
    /** API base URL override; defaults to api.bilibili.com. */
    baseUrl?: string;
    /** Literal Cookie header value; prefer cookieEnv so no secret enters config files. */
    cookie?: string;
    /**
     * File holding a bare SESSDATA token or a full Cookie header. Re-read on
     * every request, so rotating the token needs no restart and no config edit.
     * Takes precedence over cookieEnv; an unreadable file falls through.
     */
    cookieFile?: string;
    /** Environment variable naming the cookie; defaults to BILIBILI_SESSDATA. */
    cookieEnv?: string;
    /** Credential attachment scope (`minimal` default keeps `/nav`, `/videoshot`, `/view`, and danmaku anonymous-first; `all` attaches across standard APIs). */
    credentialScope?: BilibiliCredentialScope;
    /** Optional minimum interval (ms) between outbound API requests (default 0, disabled). */
    minRequestIntervalMs?: number;
    /** Cooldown (ms) applied to subsequent API requests after HTTP 412/429 or risk control (default 1500; 0 disables). */
    riskCooldownMs?: number;
    /** Optional file path to persist non-sensitive anonymous handshake state (WBI keys + allowlisted anonymous cookies such as buvid3; never stores SESSDATA). */
    stateFile?: string;
    /** Optional additional trusted media/CDN domain suffixes (for reverse proxies rewriting media URLs). */
    allowedMediaHosts?: string[];
    /** ffmpeg executable for bilibili_frames extract mode (absolute path or PATH name). */
    ffmpegPath?: string;
    /** User-Agent header. */
    userAgent?: string;
    /** Per-request timeout (ms). */
    requestTimeoutMs?: number;
    /** Preferred subtitle language tag. */
    subtitleLanguage?: string;
    /** Page-size ceiling for bilibili_search. */
    searchMaxPageSize?: number;
    /** Transcript character cap for bilibili_subtitles. */
    subtitleMaxChars?: number;
    /** Cooperative timeout budget (ms) for standard JSON tools. */
    timeoutMs?: number;
    /** Cooperative timeout budget (ms) for bilibili_frames (default 180_000). */
    framesTimeoutMs?: number;
}
export declare const Config: z<Config>;
/**
 * Compute the stream download timeout (ms) for `bilibili_frames` extract mode:
 * at least `max(requestTimeoutMs, BILIBILI_FRAMES_DOWNLOAD_TIMEOUT_MS)`,
 * capped by the cooperative `max(framesTimeoutMs, timeoutMs)` budget.
 */
export declare function resolveFramesDownloadTimeoutMs(requestTimeoutMs: number, timeoutMs: number, framesTimeoutMs: number): number;
/**
 * Register the Bilibili provider and all seven tools. Tool registrations are
 * effect-scoped on the plugin's own fiber, so they unregister cleanly with it.
 */
export declare function apply(ctx: Context, config?: Config): void;
