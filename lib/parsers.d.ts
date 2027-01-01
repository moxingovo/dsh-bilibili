/**
 * Pure response narrowing, payload mapping, XML entity/danmaku decoding, and
 * minimal Protobuf wire parsing for Bilibili API payloads. Zero network or
 * filesystem I/O lives in this module.
 */
import type { MediaUrlCheckOptions } from './http.ts';
import type { BilibiliComment, BilibiliCommentRepliesResult, BilibiliCommentReply, BilibiliCommentsResult, BilibiliDanmakuEntry, BilibiliPlayUrlResult, BilibiliPlayerInfo, BilibiliSearchResult, BilibiliSubtitleCue, BilibiliSubtitleTrack, BilibiliVideoDetail, BilibiliViewPoint } from './types.ts';
import { BilibiliError } from './types.ts';
/** The code/message envelope every bilibili API response carries. */
export interface BilibiliEnvelope {
    readonly code: number;
    readonly message: string;
    readonly data: unknown;
}
/** Resolved WBI key pair cached between signatures. */
export interface WbiKeyPair {
    readonly imgKey: string;
    readonly subKey: string;
    readonly fetchedAt: number;
}
/**
 * Map a search/type data payload into one normalized result page.
 * @param data - the envelope data payload.
 * @param page - the requested page.
 * @param pageSize - the requested page size.
 * @returns rows, totals, and whether more pages follow.
 */
export declare function mapSearchData(data: unknown, page: number, pageSize: number): BilibiliSearchResult;
/**
 * Map a view data payload into one normalized video detail.
 * @param data - the envelope data payload.
 * @param bvid - the requested bvid (echoed as the canonical identity).
 * @returns the normalized metadata.
 */
export declare function mapVideoData(data: unknown, bvid: string): BilibiliVideoDetail;
/**
 * Resolve one target multi-part video page's `(cid, duration)`:
 * explicit `cid` wins, then 1-based `page` (falling back to `detail.cid` when
 * a risk-trimmed `pages[0].cid` is `0` or `pages` is empty for `page === 1`,
 * and falling back to `detail.duration` when a single-part duration is `0`),
 * else P1 defaults.
 */
export declare function resolveVideoPageTarget(detail: BilibiliVideoDetail, cid?: number, page?: number): {
    readonly cid: number;
    readonly duration: number;
};
/** Map a playurl payload into the normalized direct-URL result (including deduplicated backup_url fallbacks). */
export declare function mapPlayUrlData(data: unknown, bvid: string, cid: number): BilibiliPlayUrlResult;
/**
 * Map a DASH (`fnval=16`) playurl payload into a normalized video + audio stream
 * result. Bilibili serves 1080P and above to logged-in non-VIP accounts only
 * through DASH (separate video-only and audio-only streams); the legacy `durl`
 * endpoint caps those accounts at 720P.
 *
 * @param data - the envelope data payload.
 * @param bvid - video BV id.
 * @param cid - resolved page cid.
 * @param duration - optional video duration in seconds (falls back to `dash.duration` / `timelength`).
 * @param targetQn - optional requested qn ceiling; when supplied, prefers exact `id === targetQn`,
 *   otherwise the highest `id <= targetQn` (preventing VIP accounts from overshooting e.g. to 4K).
 * @returns normalized playurl result carrying the chosen DASH video/audio streams.
 */
export declare function mapDashPlayUrlData(data: unknown, bvid: string, cid: number, duration?: number, targetQn?: number): BilibiliPlayUrlResult;
/** Map `/x/player/videoshot` payload into sprite URLs, grid dimensions, and frame timestamps. */
export declare function mapVideoshotData(data: unknown, mediaOptions?: MediaUrlCheckOptions): BilibiliPlayerInfo;
/** Extract the first preview sprite URL from a videoshot or legacy player payload; undefined when absent. */
export declare function previewPicOf(data: unknown, mediaOptions?: MediaUrlCheckOptions): string | undefined;
/**
 * Extract uploader-marked chapters / view points from `/x/player/wbi/v2` data.
 * Returns an empty array when absent or malformed so subtitle retrieval never fails on it.
 */
export declare function parseViewPoints(data: unknown): readonly BilibiliViewPoint[];
/**
 * Extract the track list from a player endpoint data payload.
 * Untrusted or non-HTTPS subtitle URLs are filtered out via `assertAllowedMediaUrl`.
 * @param data - the envelope data payload.
 * @returns the available tracks.
 * @throws BilibiliError BILIBILI_SUBTITLES_UNAVAILABLE for a missing or empty list.
 */
export declare function subtitleTracks(data: unknown, mediaOptions?: MediaUrlCheckOptions): BilibiliSubtitleTrack[];
/**
 * Select one track: an exact language match wins; otherwise the first.
 * @param tracks - the available tracks.
 * @param preferred - the preferred language tag.
 * @returns the selected track.
 */
export declare function selectSubtitleTrack(tracks: readonly BilibiliSubtitleTrack[], preferred: string): BilibiliSubtitleTrack;
/**
 * Parse a subtitle JSON body into validated cues (malformed rows dropped).
 * @param body - the track file parsed JSON.
 * @returns the cues in file order.
 * @throws BilibiliError BILIBILI_SUBTITLES_UNAVAILABLE for a body without cues.
 */
export declare function parseSubtitleCues(body: unknown): readonly BilibiliSubtitleCue[];
/** Narrow an envelope, rejecting bodies missing the code field. */
export declare function narrowEnvelope(body: unknown): BilibiliEnvelope;
/** Map a non-zero envelope code into the structured error. */
export declare function businessError(envelope: BilibiliEnvelope): BilibiliError;
/**
 * Detect silent HTTP 200 / `code: 0` risk-control payloads carrying a non-empty
 * `v_voucher` verification challenge in place of normal business fields.
 */
export declare function hasRiskControlVoucher(data: unknown): boolean;
/**
 * Extract the WBI key filename stems from a nav data payload.
 * @param data - the envelope data payload.
 * @param fetchedAt - epoch milliseconds this pair resolves at (the injected clock).
 * @returns the resolved pair stamped for TTL reuse.
 */
export declare function wbiKeysFromData(data: unknown, fetchedAt: number): WbiKeyPair;
/** Decode the minimal XML entities bilibili emits inside danmaku text in a single pass (no double-decoding). */
export declare function decodeXmlEntities(value: string): string;
/**
 * Parse the danmaku XML list into time-ordered entries.
 * A row is `<d p="time,mode,size,color,ts,pool,sender,rowid">text</d>`.
 * Malformed rows are dropped; the endpoint carries no envelope.
 * @param xml - the raw XML body.
 * @returns entries ordered by time ascending.
 */
export declare function parseDanmakuXml(xml: string): BilibiliDanmakuEntry[];
/**
 * Parse one 6-minute danmaku segment protobuf (`DmSegMobileReply`).
 *
 * Only the fields the tool needs are decoded: DanmakuElem.progress (2),
 * mode (3), color (5), midHash (6), content (7). Unknown fields are skipped,
 * so a newer server-side schema does not break parsing.
 * @param bytes - the raw segment body.
 * @returns parsed entries (rows without content are dropped).
 */
export declare function parseDanmakuSegment(bytes: Uint8Array): BilibiliDanmakuEntry[];
/** Map one reply row into the narrow reply shape. */
export declare function mapCommentReply(row: Record<string, unknown>): BilibiliCommentReply;
/** Map one top-level reply row into the comment shape. */
export declare function mapComment(row: Record<string, unknown>, pinned?: boolean): BilibiliComment;
/**
 * Map the WBI main endpoint payload into one cursor page, prepending pinned
 * comments (`top_replies` / `top.upper`) on the initial page without duplicates.
 */
export declare function mapCommentsData(data: unknown, bvid: string, aid: number, includePinned?: boolean): BilibiliCommentsResult;
/**
 * Map the reply/reply endpoint payload into one reply page.
 * @param data - the envelope data payload.
 * @param aid - the numeric oid used.
 * @param root - the root comment rpid.
 * @param page - the requested page number.
 * @returns the normalized reply page.
 */
export declare function mapCommentRepliesData(data: unknown, aid: number, root: string, page: number): BilibiliCommentRepliesResult;
