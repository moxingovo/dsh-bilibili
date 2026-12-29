/**
 * The model-facing `bilibili_frames` tool: sample a video's real frames and
 * return them as image blocks so an image-capable model can "watch" a video
 * instead of relying on subtitles alone.
 *
 * Two frame sources, tried in order by `auto` mode:
 * - `/x/player/videoshot` preview sprite sheet(s): JPEG grid(s) of sampled
 *   frames with frame timestamps — no ffmpeg or video stream download needed;
 * - the video cover image as a single-frame fallback.
 *
 * `extract` mode streams a compact 480P mp4 to disk (enforcing a strict 100MB
 * byte ceiling on the fly and falling back once to 360P on oversize) and runs
 * ffmpeg to extract evenly spaced PNG frames, optionally bounded to `[startSec, endSec]`.
 *
 * Optional peer packages (`@deepseek-ai/dsh-attachment`, `@deepseek-ai/dsh-llm`)
 * are imported as types only at module load time (and dynamically inside
 * `execute` when needed), so hosts without image attachments still load the
 * remaining six tools cleanly.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment';
import type { MediaUrlCheckOptions } from './http.ts';
import type { BilibiliProviderLike } from './types.ts';
declare module '@deepseek-ai/dsh-llm/types' {
    interface MessageSourceMap {
        /** Real video frames a `bilibili_frames` call attached to its own turn. */
        'bilibili-frames': {
            kind: 'bilibili-frames';
        };
    }
}
/** Default frame count for `extract` mode. */
export declare const BILIBILI_FRAMES_DEFAULT_COUNT = 8;
/** Maximum concurrent stream downloads / ffmpeg extractions per plugin instance. */
export declare const BILIBILI_FRAMES_EXTRACT_CONCURRENCY = 2;
/** Environment variable naming an explicit ffmpeg executable. */
export declare const DEFAULT_FFMPEG_ENV = "BILI_FFMPEG";
/** Options for the frames tool beyond the provider instance. */
export interface BilibiliFramesOptions {
    /** ffmpeg executable: an absolute path or a PATH name; defaults to `ffmpeg`. */
    ffmpegPath?: string;
    /** Environment variable consulted when `ffmpegPath` is unset; defaults to BILI_FFMPEG. */
    ffmpegEnv?: string;
    /** Stream download timeout (ms); takes precedence over `requestTimeoutMs` and defaults to 60_000. */
    downloadTimeoutMs?: number;
    /** Legacy per-request stream download timeout (ms); falls back to 60_000 when omitted. */
    requestTimeoutMs?: number;
    /** Custom User-Agent forwarded to short-link expansion and stream downloads. */
    userAgent?: string;
    /** Additional trusted media/CDN domain suffixes forwarded to `downloadVideoToFile`. */
    allowedMediaHosts?: readonly string[];
    /** Optional media URL validation options (overrides/augments `allowedMediaHosts`). */
    mediaUrlOptions?: MediaUrlCheckOptions;
    /** Maximum concurrent extract downloads and ffmpeg processes (defaults to 2). */
    extractConcurrency?: number;
    /** Optional command runner override (for cross-platform unit tests; defaults to built-in `runCommand`). */
    runCommand?: (command: string, args: readonly string[], signal?: AbortSignal) => Promise<string>;
}
/**
 * Resolve the ffmpeg executable the `extract` mode runs.
 */
export declare function resolveFfmpegCommand(options?: BilibiliFramesOptions, env?: Readonly<Record<string, string | undefined>>): string;
/** Upper bound on requested frames; the per-message image cap still applies. */
export declare const BILIBILI_FRAMES_MAX_COUNT = 12;
/** Upper bound on mp4 stream size downloaded by `extract` mode (100 MB). */
export declare const BILIBILI_FRAMES_MAX_DOWNLOAD_BYTES: number;
/** Default download timeout for the mp4 video stream (ms). */
export declare const BILIBILI_FRAMES_DOWNLOAD_TIMEOUT_MS = 60000;
/** The modes `bilibili_frames` accepts. */
export declare const FRAME_MODES: readonly ["auto", "extract"];
export type BilibiliFrameMode = (typeof FRAME_MODES)[number];
/** Validated `bilibili_frames` arguments. */
export interface BilibiliFramesArgs {
    bvid: string;
    mode: BilibiliFrameMode;
    count: number;
    cid?: number;
    page?: number;
    startSec?: number;
    endSec?: number;
}
/** One committed frame image in a `bilibili_frames` outcome. */
export interface BilibiliFrameImage {
    attachmentId: string;
    mediaType: ImageMediaType;
    bytes: number;
    width: number;
    height: number;
    name?: string;
}
/** The tool output value: committed frame images plus provenance. */
export interface BilibiliFramesValue {
    images: BilibiliFrameImage[];
    meta: {
        bvid: string;
        title: string;
        source: 'preview' | 'cover' | 'extract';
        grid?: string;
        timeSpan?: string;
    };
}
/**
 * Validate `bilibili_frames` arguments: a non-blank bvid, a known mode,
 * and a bounded integer frame count.
 */
export declare function parseFramesArgs(args: {
    bvid?: string;
    mode?: string;
    count?: number;
    cid?: number;
    page?: number;
    startSec?: number;
    endSec?: number;
}): BilibiliFramesArgs;
/** Map a raw image URL (stripping query/hash) to a declared media type by extension; jpeg fallback. */
export declare function imageMediaTypeOf(url: string): ImageMediaType;
/**
 * Construct a minimal environment for external subprocesses (ffmpeg), keeping
 * only essential OS/path variables and stripping NODE_OPTIONS and credentials.
 */
export declare function buildMinimalSubprocessEnv(sourceEnv?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv;
/**
 * Run one command to completion while bounding buffered output and preserving
 * AbortSignal cancellation semantics (cancelled invocations propagate their
 * abort reason rather than turning into `BILIBILI_FRAMES_UNAVAILABLE`).
 */
export declare function runCommand(command: string, args: readonly string[], signal?: AbortSignal): Promise<string>;
/**
 * Stream a video URL directly to disk with a per-request timeout and an
 * enforced live byte ceiling so missing/zero API `size` metadata can never
 * bypass the 100 MB guard or double memory usage.
 */
export declare function downloadVideoToFile(url: string, destPath: string, maxBytes: number, timeoutMs: number, signal?: AbortSignal, userAgent?: string, mediaUrlOptions?: MediaUrlCheckOptions): Promise<number>;
/** Build deterministic ffmpeg extract arguments (exported for cross-platform unit testing). */
export declare function buildExtractFfmpegArgs(videoPath: string, outDir: string, duration: number, count: number, startSec?: number, endSec?: number): string[];
/**
 * Pick at most `maxSprites` sprite sheet indices for `auto` mode:
 * - when `[startSec, endSec]` is given and timestamps are available, select sheets intersecting the window;
 * - when total sheets exceed `maxSprites` with no range filter, sample evenly across start/middle/end so long videos are fully covered.
 */
export declare function selectSpriteIndices(spriteCount: number, maxSprites: number, gridPerSheet: number, timestamps?: readonly number[], startSec?: number, endSec?: number): number[];
/**
 * Download one extractable mp4 stream to `videoPath`, trying `[url, ...backupUrls]`
 * candidates in order and falling back once from 480P (qn=32) to 360P (qn=16) when
 * 480P exceeds the 100 MB extract guard.
 */
export declare function downloadExtractStream(service: Pick<BilibiliProviderLike, 'playurl'>, bvid: string, cid: number, videoPath: string, options?: BilibiliFramesOptions, signal?: AbortSignal): Promise<number>;
/**
 * Register the `bilibili_frames` tool directly on the plugin's own fiber so
 * host-domain mounts reach agent scopes; execution checks `ctx.get('attachments')`
 * and gates on the calling route's declared image input.
 */
export declare function applyBilibiliFramesTool(ctx: Context, service: BilibiliProviderLike, timeoutMs: number, options?: BilibiliFramesOptions): void;
