/**
 * The model-facing `bilibili_danmaku` and `bilibili_comments` tools.
 *
 * Both read the complete dataset in pages instead of a pre-capped sample:
 * - danmaku: 6-minute protobuf segments (`x/v2/dm/web/seg.so`, with XML list
 *   as fallback) cached briefly per cid for instant offset pagination;
 * - comments: the WBI-signed cursor endpoint walks all top-level comments
 *   (including pinned `top_replies`), and `root` expands one comment's replies.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { BilibiliComment, BilibiliDanmakuEntry, BilibiliProviderLike } from './types.ts';
/** Default number of danmaku lines one call returns. */
export declare const BILIBILI_DANMAKU_DEFAULT_LIMIT = 500;
/** Upper bound on danmaku lines one call returns. */
export declare const BILIBILI_DANMAKU_MAX_LIMIT = 3000;
/** Character cap on one danmaku listing. */
export declare const BILIBILI_DANMAKU_MAX_CHARS = 60000;
/** Character cap on one comment listing. */
export declare const BILIBILI_COMMENTS_MAX_CHARS = 40000;
/** The danmaku modes the tool can filter by. */
export declare const DANMAKU_MODES: readonly [1, 4, 5];
/** Validated danmaku arguments. */
export interface BilibiliDanmakuArgs {
    bvid: string;
    cid?: number;
    page?: number;
    offset: number;
    limit: number;
    timeFrom?: number;
    timeTo?: number;
    keyword?: string;
    mode?: number;
}
/** The danmaku tool output value. */
export interface BilibiliDanmakuValue {
    bvid: string;
    cid: number;
    total: number;
    matched: number;
    offset: number;
    limit: number;
    hasMore: boolean;
    truncated: boolean;
    text: string;
}
/**
 * Validate danmaku arguments; every numeric bound is enforced here because
 * the schema DSL only checks types.
 */
export declare function parseDanmakuArgs(args: {
    bvid?: string;
    cid?: number;
    page?: number;
    offset?: number;
    limit?: number;
    timeFrom?: number;
    timeTo?: number;
    keyword?: string;
    mode?: number;
}): BilibiliDanmakuArgs;
/**
 * Select and render the danmaku window while keeping the character cap and
 * computing `hasMore` / next `offset` from the actual rendered line count so
 * character-capped pages never silently drop lines.
 */
export declare function danmakuValue(entries: readonly BilibiliDanmakuEntry[], args: BilibiliDanmakuArgs, title: string, meta?: {
    readonly incomplete?: boolean;
    readonly cappedAtSec?: number;
}): BilibiliDanmakuValue;
/** Validated comment arguments. */
export interface BilibiliCommentsArgs {
    bvid: string;
    mode: 'hot' | 'time';
    offset?: string;
    root?: string;
    page: number;
    includeReplies: boolean;
    repliesLimit: number;
}
/** Validate comment arguments. */
export declare function parseCommentsArgs(args: {
    bvid?: string;
    mode?: string;
    offset?: string;
    root?: string;
    page?: number;
    includeReplies?: boolean;
    repliesLimit?: number;
}): BilibiliCommentsArgs;
/**
 * Render one comments page as bounded text. Oversized individual comments are
 * truncated in place rather than silently skipped, so no comment is lost when
 * advancing to `nextOffset`.
 */
export declare function commentsValue(items: readonly BilibiliComment[], args: BilibiliCommentsArgs, total: number, end: boolean, nextOffset?: string): {
    text: string;
    truncated: boolean;
    shown: number;
};
/** Register the bilibili_danmaku tool. */
export declare function applyBilibiliDanmakuTool(ctx: Context, service: BilibiliProviderLike, timeoutMs: number, userAgent?: string): void;
/** Register the bilibili_comments tool. */
export declare function applyBilibiliCommentsTool(ctx: Context, service: BilibiliProviderLike, timeoutMs: number, userAgent?: string): void;
