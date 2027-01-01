/**
 * Pure response narrowing, payload mapping, XML entity/danmaku decoding, and
 * minimal Protobuf wire parsing for Bilibili API payloads. Zero network or
 * filesystem I/O lives in this module.
 */
import { assertAllowedMediaUrl } from "./http.js";
import { BilibiliError } from "./types.js";
/** Strict canonical BV shape used when validating upstream search rows. */
const STRICT_BVID_PATTERN = /^BV[0-9A-Za-z]{10}$/;
/**
 * Map a search/type data payload into one normalized result page.
 * @param data - the envelope data payload.
 * @param page - the requested page.
 * @param pageSize - the requested page size.
 * @returns rows, totals, and whether more pages follow.
 */
export function mapSearchData(data, page, pageSize) {
    const record = asRecord(data);
    const total = finiteNumber(record.numResults, 0);
    const rows = asRecordArray(record.result);
    const items = [];
    for (const row of rows) {
        const bvid = nonEmptyString(row.bvid)?.trim();
        if (bvid === undefined || !STRICT_BVID_PATTERN.test(bvid))
            continue; // ad slots, pagination artifacts, or malformed proxy rows
        items.push({
            bvid,
            aid: finiteNumber(row.aid, 0),
            title: stripHighlight(row.title),
            description: nonEmptyString(row.description) ?? '',
            author: nonEmptyString(row.author) ?? '',
            authorMid: finiteNumber(row.mid, 0),
            play: finiteNumber(row.play, 0),
            danmaku: finiteNumber(row.danmaku, finiteNumber(row.video_review, 0)),
            favorite: finiteNumber(row.favorites, 0),
            comment: finiteNumber(row.review, 0),
            duration: nonEmptyString(row.duration) ?? '',
            publishAt: isoFromUnixSeconds(row.pubdate),
            coverUrl: urlOf(row.pic),
            url: videoUrl(bvid),
        });
    }
    return { items, page, pageSize, total, hasMore: items.length > 0 && page * pageSize < total };
}
/**
 * Map a view data payload into one normalized video detail.
 * @param data - the envelope data payload.
 * @param bvid - the requested bvid (echoed as the canonical identity).
 * @returns the normalized metadata.
 */
export function mapVideoData(data, bvid) {
    const record = asRecord(data);
    const owner = asRecord(record.owner);
    const stat = asRecord(record.stat);
    const pages = [];
    for (const row of asRecordArray(record.pages)) {
        pages.push({
            cid: finiteNumber(row.cid, 0),
            page: finiteNumber(row.page, 0),
            part: nonEmptyString(row.part) ?? '',
            duration: finiteNumber(row.duration, 0),
        });
    }
    const firstPage = pages[0];
    // B站会把 cid 放回 data.cid;个别响应里 pages[0].cid 可能缺失/为 0(如风控裁剪),
    // 此时必须回退到 data.cid,否则后续 playurl/subtitles/frames 全部带 0 请求失败。
    const firstCid = firstPage !== undefined && firstPage.cid > 0 ? firstPage.cid : finiteNumber(record.cid, 0);
    return {
        bvid,
        aid: finiteNumber(record.aid, 0),
        cid: firstCid,
        title: nonEmptyString(record.title) ?? '',
        description: nonEmptyString(record.desc) ?? '',
        author: nonEmptyString(owner.name) ?? '',
        authorMid: finiteNumber(owner.mid, 0),
        play: finiteNumber(stat.view, 0),
        danmaku: finiteNumber(stat.danmaku, 0),
        comment: finiteNumber(stat.reply, 0),
        favorite: finiteNumber(stat.favorite, 0),
        coin: finiteNumber(stat.coin, 0),
        share: finiteNumber(stat.share, 0),
        like: finiteNumber(stat.like, 0),
        duration: finiteNumber(record.duration, 0),
        publishAt: isoFromUnixSeconds(record.pubdate),
        coverUrl: urlOf(record.pic),
        url: videoUrl(bvid),
        typeName: nonEmptyString(record.tname) ?? '',
        pages,
    };
}
/**
 * Resolve one target multi-part video page's `(cid, duration)`:
 * explicit `cid` wins, then 1-based `page` (falling back to `detail.cid` when
 * a risk-trimmed `pages[0].cid` is `0` or `pages` is empty for `page === 1`,
 * and falling back to `detail.duration` when a single-part duration is `0`),
 * else P1 defaults.
 */
export function resolveVideoPageTarget(detail, cid, page) {
    const fallbackDuration = (partDuration) => {
        if (partDuration !== undefined && partDuration > 0)
            return partDuration;
        if (detail.pages.length <= 1 && detail.duration > 0)
            return detail.duration;
        return partDuration ?? detail.duration;
    };
    if (cid !== undefined) {
        const matched = detail.pages.find(p => p.cid === cid);
        return { cid, duration: fallbackDuration(matched?.duration) };
    }
    if (page !== undefined) {
        const matched = detail.pages.find(p => p.page === page);
        if (matched === undefined) {
            if (page === 1 && detail.pages.length === 0 && detail.cid > 0) {
                return { cid: detail.cid, duration: detail.duration };
            }
            throw new BilibiliError('bilibili video ' + detail.bvid + ' does not have part page=' + String(page) +
                ' (total parts: ' + String(detail.pages.length) + ')', 'BILIBILI_BAD_REQUEST');
        }
        const resolvedCid = matched.cid > 0 ? matched.cid : (page === 1 && detail.cid > 0 ? detail.cid : matched.cid);
        return { cid: resolvedCid, duration: fallbackDuration(matched.duration) };
    }
    return { cid: detail.cid, duration: fallbackDuration(detail.pages[0]?.duration) };
}
/** Map a playurl payload into the normalized direct-URL result (including deduplicated backup_url fallbacks). */
export function mapPlayUrlData(data, bvid, cid) {
    const record = asRecord(data);
    const durl = asRecordArray(record.durl);
    const first = durl[0];
    if (first === undefined) {
        throw new BilibiliError('this video exposes no playable mp4 url (login or higher-quality access may be required)', 'BILIBILI_PLAYURL_UNAVAILABLE');
    }
    const firstRecord = asRecord(first);
    const url = nonEmptyString(firstRecord.url)?.trim();
    if (url === undefined || url.length === 0)
        throw new BilibiliError('the playurl payload carries no stream address', 'BILIBILI_PLAYURL_UNAVAILABLE');
    const rawBackups = Array.isArray(firstRecord.backup_url)
        ? firstRecord.backup_url
        : (Array.isArray(firstRecord.backupUrl) ? firstRecord.backupUrl : []);
    const seen = new Set([url]);
    const backupUrls = [];
    for (const item of rawBackups) {
        const candidate = nonEmptyString(item)?.trim();
        if (candidate === undefined || candidate.length === 0 || seen.has(candidate))
            continue;
        seen.add(candidate);
        backupUrls.push(candidate);
    }
    return {
        bvid,
        cid,
        url,
        ...(backupUrls.length > 0 ? { backupUrls } : {}),
        quality: finiteNumber(record.quality, 0),
        size: finiteNumber(firstRecord.size, 0),
    };
}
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
export function mapDashPlayUrlData(data, bvid, cid, duration, targetQn) {
    const record = asRecord(data);
    const dash = asRecord(record.dash);
    const videos = asRecordArray(dash.video);
    const audios = asRecordArray(dash.audio);
    const dashDuration = finiteNumber(dash.duration, 0);
    const timelengthSec = finiteNumber(record.timelength, 0) / 1000;
    const fallbackDuration = duration !== undefined && Number.isFinite(duration) && duration > 0
        ? duration
        : (dashDuration > 0 ? dashDuration : (timelengthSec > 0 ? timelengthSec : 0));
    const pick = (rows, isAudio) => {
        const candidates = rows
            .map((row) => {
            const item = asRecord(row);
            const url = nonEmptyString(item.baseUrl)?.trim() ?? nonEmptyString(item.base_url)?.trim();
            if (url === undefined || url.length === 0)
                return undefined;
            const rawBackups = Array.isArray(item.backup_url) && item.backup_url.length > 0
                ? item.backup_url
                : (Array.isArray(item.backupUrl) ? item.backupUrl : []);
            const backupUrls = [];
            const seen = new Set([url]);
            for (const raw of rawBackups) {
                const candidate = nonEmptyString(raw)?.trim();
                if (candidate === undefined || candidate.length === 0 || seen.has(candidate))
                    continue;
                seen.add(candidate);
                backupUrls.push(candidate);
            }
            const bandwidth = finiteNumber(item.bandwidth, 0);
            const itemDuration = finiteNumber(item.duration, 0);
            const streamDuration = itemDuration > 0 ? itemDuration : fallbackDuration;
            const size = bandwidth > 0 && streamDuration > 0 ? Math.round((bandwidth / 8) * streamDuration) : 0;
            const codecs = nonEmptyString(item.codecs)?.trim();
            const width = isAudio ? 0 : finiteNumber(item.width, 0);
            const height = isAudio ? 0 : finiteNumber(item.height, 0);
            const stream = {
                id: finiteNumber(item.id, 0),
                url,
                ...(backupUrls.length > 0 ? { backupUrls } : {}),
                ...(codecs !== undefined && codecs.length > 0 ? { codecs } : {}),
                ...(width > 0 ? { width } : {}),
                ...(height > 0 ? { height } : {}),
                ...(bandwidth > 0 ? { bandwidth } : {}),
                ...(size > 0 ? { size } : {}),
            };
            return stream;
        })
            .filter((item) => item !== undefined);
        if (candidates.length === 0)
            return undefined;
        if (isAudio) {
            return [...candidates].sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0))[0];
        }
        if (targetQn !== undefined && Number.isFinite(targetQn) && targetQn > 0) {
            const exact = candidates.filter((item) => item.id === targetQn);
            if (exact.length > 0) {
                return [...exact].sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0))[0];
            }
            const atOrBelow = candidates.filter((item) => item.id <= targetQn);
            if (atOrBelow.length > 0) {
                return [...atOrBelow].sort((a, b) => (b.id - a.id) || ((b.bandwidth ?? 0) - (a.bandwidth ?? 0)))[0];
            }
            // Every stream exceeds targetQn: pick the closest quality above targetQn rather than jumping to 4K.
            return [...candidates].sort((a, b) => (a.id - b.id) || ((b.bandwidth ?? 0) - (a.bandwidth ?? 0)))[0];
        }
        return [...candidates].sort((a, b) => (b.id - a.id) || ((b.bandwidth ?? 0) - (a.bandwidth ?? 0)))[0];
    };
    const video = pick(videos, false);
    if (video === undefined) {
        throw new BilibiliError('this video exposes no playable DASH video stream', 'BILIBILI_PLAYURL_UNAVAILABLE');
    }
    const audio = pick(audios, true);
    const acceptQuality = Array.isArray(record.accept_quality)
        ? [...new Set(record.accept_quality.map((q) => finiteNumber(q, 0)).filter((q) => q > 0))].sort((a, b) => b - a)
        : [];
    const quality = video.id > 0 ? video.id : finiteNumber(record.quality, 0);
    return {
        bvid,
        cid,
        url: video.url,
        ...(video.backupUrls !== undefined ? { backupUrls: video.backupUrls } : {}),
        quality,
        size: video.size ?? 0,
        video,
        ...(audio !== undefined ? { audio } : {}),
        ...(acceptQuality.length > 0 ? { acceptQuality } : {}),
    };
}
/** Map `/x/player/videoshot` payload into sprite URLs, grid dimensions, and frame timestamps. */
export function mapVideoshotData(data, mediaOptions) {
    const record = asRecord(data);
    const rawImages = Array.isArray(record.image) ? record.image : [];
    const spriteUrls = [];
    for (const item of rawImages) {
        const raw = nonEmptyString(item);
        if (raw === undefined)
            continue;
        const safeUrl = allowedMediaUrlOf(raw, mediaOptions);
        if (safeUrl !== undefined)
            spriteUrls.push(safeUrl);
    }
    const legacyPic = nonEmptyString(record.preview_pic);
    if (spriteUrls.length === 0 && legacyPic !== undefined) {
        const safeLegacy = allowedMediaUrlOf(legacyPic, mediaOptions);
        if (safeLegacy !== undefined)
            spriteUrls.push(safeLegacy);
    }
    const firstPic = spriteUrls[0];
    if (firstPic === undefined)
        return {};
    const gridX = finiteNumber(record.img_x_len, 0);
    const gridY = finiteNumber(record.img_y_len, 0);
    const rawIndex = Array.isArray(record.index) ? record.index : [];
    const timestamps = [];
    for (const ts of rawIndex) {
        const sec = numeric(ts);
        if (sec !== undefined && sec >= 0)
            timestamps.push(sec);
    }
    // /x/player/videoshot prefixes index with a sentinel 0 before the real frame timestamps ([0, 0, t2, ...]).
    if (timestamps.length >= 2 && timestamps[0] === 0 && timestamps[1] === 0) {
        timestamps.shift();
    }
    return {
        previewPic: firstPic,
        spriteUrls,
        ...(gridX > 0 ? { gridX } : {}),
        ...(gridY > 0 ? { gridY } : {}),
        ...(timestamps.length > 0 ? { timestamps } : {}),
    };
}
/** Extract the first preview sprite URL from a videoshot or legacy player payload; undefined when absent. */
export function previewPicOf(data, mediaOptions) {
    return mapVideoshotData(data, mediaOptions).previewPic;
}
/**
 * Extract uploader-marked chapters / view points from `/x/player/wbi/v2` data.
 * Returns an empty array when absent or malformed so subtitle retrieval never fails on it.
 */
export function parseViewPoints(data) {
    const rows = asRecordArray(asRecord(data).view_points);
    const points = [];
    for (const row of rows) {
        const content = nonEmptyString(row.content)?.trim();
        const from = numeric(row.from);
        if (content === undefined || content.length === 0 || from === undefined || from < 0)
            continue;
        const rawTo = numeric(row.to);
        const to = rawTo !== undefined && rawTo >= from ? rawTo : from;
        const rawImg = nonEmptyString(row.imgUrl) ?? nonEmptyString(row.img_url);
        const imgUrl = rawImg === undefined ? undefined : urlOf(rawImg);
        points.push({
            type: finiteNumber(row.type, 2),
            from,
            to,
            content,
            ...(imgUrl !== undefined && imgUrl.length > 0 ? { imgUrl } : {}),
        });
    }
    points.sort((a, b) => a.from - b.from);
    return points;
}
/**
 * Extract the track list from a player endpoint data payload.
 * Untrusted or non-HTTPS subtitle URLs are filtered out via `assertAllowedMediaUrl`.
 * @param data - the envelope data payload.
 * @returns the available tracks.
 * @throws BilibiliError BILIBILI_SUBTITLES_UNAVAILABLE for a missing or empty list.
 */
export function subtitleTracks(data, mediaOptions) {
    const record = asRecord(data);
    const subtitle = asRecord(record.subtitle);
    const rows = asRecordArray(subtitle.subtitles);
    const tracks = [];
    for (const row of rows) {
        const language = nonEmptyString(row.lan);
        const rawUrl = nonEmptyString(row.subtitle_url);
        if (language === undefined || rawUrl === undefined)
            continue;
        const safeUrl = allowedMediaUrlOf(rawUrl, mediaOptions);
        if (safeUrl === undefined)
            continue;
        tracks.push({ language, languageDoc: nonEmptyString(row.lan_doc) ?? '', url: safeUrl });
    }
    if (tracks.length === 0) {
        throw new BilibiliError('this video exposes no accessible subtitle track (many tracks require a logged-in cookie); do not retry blindly; use bilibili_video, bilibili_frames, bilibili_danmaku, or bilibili_comments instead', 'BILIBILI_SUBTITLES_UNAVAILABLE');
    }
    return tracks;
}
/**
 * Select one track: an exact language match wins; otherwise the first.
 * @param tracks - the available tracks.
 * @param preferred - the preferred language tag.
 * @returns the selected track.
 */
export function selectSubtitleTrack(tracks, preferred) {
    const first = tracks[0];
    if (first === undefined)
        throw new BilibiliError('no subtitle track to select', 'BILIBILI_SUBTITLES_UNAVAILABLE');
    const exact = tracks.find(track => track.language === preferred);
    return exact ?? first;
}
/**
 * Parse a subtitle JSON body into validated cues (malformed rows dropped).
 * @param body - the track file parsed JSON.
 * @returns the cues in file order.
 * @throws BilibiliError BILIBILI_SUBTITLES_UNAVAILABLE for a body without cues.
 */
export function parseSubtitleCues(body) {
    const rows = asRecordArray(asRecord(body).body);
    const cues = [];
    for (const row of rows) {
        const content = nonEmptyString(row.content);
        if (content === undefined)
            continue;
        const from = numeric(row.from);
        const to = numeric(row.to);
        if (from === undefined || to === undefined)
            continue;
        cues.push({ from, to, content });
    }
    if (cues.length === 0) {
        throw new BilibiliError('the subtitle track body contains no usable cues; do not retry blindly; use bilibili_video, bilibili_frames, bilibili_danmaku, or bilibili_comments instead', 'BILIBILI_SUBTITLES_UNAVAILABLE');
    }
    return cues;
}
/** Narrow an envelope, rejecting bodies missing the code field. */
export function narrowEnvelope(body) {
    const record = asRecord(body);
    const code = numeric(record.code);
    if (code === undefined)
        throw new BilibiliError('bilibili response lacks a numeric code field', 'BILIBILI_BAD_RESPONSE');
    return { code, message: nonEmptyString(record.message) ?? '', data: record.data };
}
/** Map a non-zero envelope code into the structured error. */
export function businessError(envelope) {
    const detail = envelope.message.length > 0 ? ': ' + envelope.message : '';
    switch (envelope.code) {
        case -352:
        case -412: return new BilibiliError('bilibili risk control rejected the request' + detail, 'BILIBILI_RISK_CONTROL', { bilibiliCode: envelope.code });
        case -799:
        case -509: return new BilibiliError('bilibili rate limited the request' + detail, 'BILIBILI_RISK_CONTROL', { bilibiliCode: envelope.code });
        case -403: return new BilibiliError('bilibili denied the request' + detail, 'BILIBILI_FORBIDDEN', { bilibiliCode: envelope.code });
        case -404: return new BilibiliError('bilibili could not find the video' + detail, 'BILIBILI_NOT_FOUND', { bilibiliCode: envelope.code });
        case -101: return new BilibiliError('bilibili requires a logged-in cookie for this data' + detail + '; set plugin config cookieFile (recommended, chmod 600) or BILIBILI_SESSDATA in ~/.dsh/.env (bare value)', 'BILIBILI_LOGIN_REQUIRED', { bilibiliCode: envelope.code });
        default: return new BilibiliError('bilibili API error ' + String(envelope.code) + detail, 'BILIBILI_API_ERROR', { bilibiliCode: envelope.code });
    }
}
/**
 * Detect silent HTTP 200 / `code: 0` risk-control payloads carrying a non-empty
 * `v_voucher` verification challenge in place of normal business fields.
 */
export function hasRiskControlVoucher(data) {
    const record = asRecord(data);
    const voucher = nonEmptyString(record.v_voucher)?.trim();
    if (voucher === undefined || voucher.length === 0)
        return false;
    if (Array.isArray(record.result) && record.result.length > 0)
        return false;
    if (Array.isArray(record.replies) && record.replies.length > 0)
        return false;
    if (Array.isArray(record.durl) && record.durl.length > 0)
        return false;
    if (Array.isArray(record.pages) && record.pages.length > 0)
        return false;
    const subtitleRows = asRecord(record.subtitle).subtitles;
    if (Array.isArray(subtitleRows) && subtitleRows.length > 0)
        return false;
    return true;
}
/**
 * Extract the WBI key filename stems from a nav data payload.
 * @param data - the envelope data payload.
 * @param fetchedAt - epoch milliseconds this pair resolves at (the injected clock).
 * @returns the resolved pair stamped for TTL reuse.
 */
export function wbiKeysFromData(data, fetchedAt) {
    const wbiImg = asRecord(asRecord(data).wbi_img);
    const imgUrl = nonEmptyString(wbiImg.img_url);
    const subUrl = nonEmptyString(wbiImg.sub_url);
    const imgKey = keyStem(imgUrl);
    const subKey = keyStem(subUrl);
    if (imgKey === undefined || subKey === undefined || imgKey.length + subKey.length < 64) {
        throw new BilibiliError('bilibili returned no usable WBI key material', 'BILIBILI_WBI_KEYS_UNAVAILABLE');
    }
    return { imgKey, subKey, fetchedAt };
}
/** The filename stem between the final slash and final dot, when present. */
function keyStem(url) {
    if (url === undefined)
        return undefined;
    const lastSlash = url.lastIndexOf('/');
    if (lastSlash === -1)
        return undefined;
    const base = url.slice(lastSlash + 1);
    const lastDot = base.lastIndexOf('.');
    const stem = lastDot === -1 ? base : base.slice(0, lastDot);
    return stem.length > 0 ? stem : undefined;
}
/** Wrap a record-like value; non-objects become an empty record. */
function asRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}
/** Wrap an array-like value; non-arrays become an empty array. */
function asRecordArray(value) {
    if (!Array.isArray(value))
        return [];
    return value.filter((item) => typeof item === 'object' && item !== null && !Array.isArray(item));
}
/** A finite number, with the supplied fallback for absent or non-numeric values. */
function finiteNumber(value, fallback) {
    const parsed = numeric(value);
    return parsed === undefined ? fallback : parsed;
}
/** A finite numeric reading of the value, when the value is numeric. */
function numeric(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return undefined;
    return value;
}
/** A non-blank string reading of the value, when it is one. */
function nonEmptyString(value) {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
/** Strip bilibili keyword highlight markup (`<em>...</em>`) and decode HTML/XML entities in a search title. */
function stripHighlight(title) {
    const text = nonEmptyString(title) ?? '';
    return decodeXmlEntities(text.replace(/<\/?em(?:\s[^>]*)?>/gi, ''));
}
/** Unix-seconds into an ISO-8601 string, empty when the value is invalid. */
function isoFromUnixSeconds(value) {
    const seconds = numeric(value);
    if (seconds === undefined || seconds <= 0)
        return '';
    const date = new Date(seconds * 1000);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}
/** A http(s) URL reading (normalizing protocol-relative `//...` to `https://...`), empty for anything else. */
function urlOf(value) {
    const text = nonEmptyString(value)?.trim();
    if (text === undefined || text.length === 0)
        return '';
    const normalized = text.startsWith('//') ? 'https:' + text : text;
    try {
        const parsed = new URL(normalized);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? normalized : '';
    }
    catch {
        return '';
    }
}
/** Validate a media/CDN URL through `assertAllowedMediaUrl`, returning undefined when rejected. */
function allowedMediaUrlOf(rawUrl, mediaOptions) {
    try {
        return assertAllowedMediaUrl(rawUrl, mediaOptions).toString();
    }
    catch {
        return undefined;
    }
}
/** The canonical watch URL for a bvid. */
function videoUrl(bvid) {
    return 'https://www.bilibili.com/video/' + bvid;
}
function isValidUnicodeScalar(cp) {
    return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);
}
/** Collapse line breaks and surrounding whitespace in a single danmaku line so it cannot forge timestamp rows. */
function normalizeDanmakuText(raw) {
    return raw.replace(/[\r\n]+/g, ' ').trim();
}
/** Decode the minimal XML entities bilibili emits inside danmaku text in a single pass (no double-decoding). */
export function decodeXmlEntities(value) {
    return value.replace(/&(?:(nbsp|lt|gt|quot|apos|amp|#39)|#x([0-9a-fA-F]+)|#(\d+));/g, (match, named, hex, dec) => {
        if (named !== undefined) {
            switch (named) {
                case 'nbsp': return ' ';
                case 'lt': return '<';
                case 'gt': return '>';
                case 'quot': return '"';
                case 'apos':
                case '#39': return "'";
                case 'amp': return '&';
                default: return match;
            }
        }
        if (hex !== undefined) {
            const cp = Number.parseInt(hex, 16);
            return isValidUnicodeScalar(cp) ? String.fromCodePoint(cp) : match;
        }
        if (dec !== undefined) {
            const cp = Number(dec);
            return isValidUnicodeScalar(cp) ? String.fromCodePoint(cp) : match;
        }
        return match;
    });
}
/**
 * Parse the danmaku XML list into time-ordered entries.
 * A row is `<d p="time,mode,size,color,ts,pool,sender,rowid">text</d>`.
 * Malformed rows are dropped; the endpoint carries no envelope.
 * @param xml - the raw XML body.
 * @returns entries ordered by time ascending.
 */
export function parseDanmakuXml(xml) {
    const entries = [];
    const rowPattern = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g;
    for (const match of xml.matchAll(rowPattern)) {
        const fields = (match[1] ?? '').split(',');
        const rawTime = fields[0]?.trim() ?? '';
        const time = rawTime.length > 0 ? Number(rawTime) : Number.NaN;
        if (!Number.isFinite(time) || time < 0)
            continue;
        const text = normalizeDanmakuText(decodeXmlEntities(match[2] ?? ''));
        if (text.length === 0)
            continue;
        const rawMode = fields[1]?.trim() ?? '';
        const rawColor = fields[3]?.trim() ?? '';
        const mode = rawMode.length > 0 ? Number(rawMode) : Number.NaN;
        const color = rawColor.length > 0 ? Number(rawColor) : Number.NaN;
        entries.push({
            time,
            mode: Number.isFinite(mode) ? mode : 1,
            color: Number.isFinite(color) ? color : 0xffffff,
            sender: fields[6] ?? '',
            text,
        });
    }
    entries.sort((a, b) => a.time - b.time);
    return entries;
}
/** Read one base-128 varint; protobuf lengths/values never exceed 2^53 here. */
function readVarint(bytes, cursor) {
    let shift = 0;
    let value = 0;
    while (cursor.position < bytes.length) {
        const byte = bytes[cursor.position++] ?? 0;
        value += (byte & 0x7f) * Math.pow(2, shift);
        if ((byte & 0x80) === 0)
            return value;
        shift += 7;
        // int64 fields (danmaku id) need up to 10 bytes; values beyond 2^53 lose
        // precision, but those fields are only skipped, never used as numbers.
        if (shift > 63)
            break;
    }
    throw new BilibiliError('danmaku protobuf varint is truncated', 'BILIBILI_BAD_RESPONSE');
}
/** Skip one protobuf field of an unknown/irrelevant tag. */
function skipField(bytes, cursor, wireType) {
    if (wireType === 0) {
        readVarint(bytes, cursor);
    }
    else if (wireType === 1) {
        cursor.position += 8;
    }
    else if (wireType === 2) {
        // Read varint before adding to cursor.position: `cursor.position += readVarint(...)`
        // evaluates the LHS before readVarint advances cursor.position, losing the varint byte length.
        const length = readVarint(bytes, cursor);
        cursor.position += length;
    }
    else if (wireType === 5) {
        cursor.position += 4;
    }
    else {
        throw new BilibiliError('danmaku protobuf contains unsupported wire type ' + String(wireType), 'BILIBILI_BAD_RESPONSE');
    }
    if (cursor.position > bytes.length) {
        throw new BilibiliError('danmaku protobuf is truncated', 'BILIBILI_BAD_RESPONSE');
    }
}
/**
 * Parse one 6-minute danmaku segment protobuf (`DmSegMobileReply`).
 *
 * Only the fields the tool needs are decoded: DanmakuElem.progress (2),
 * mode (3), color (5), midHash (6), content (7). Unknown fields are skipped,
 * so a newer server-side schema does not break parsing.
 * @param bytes - the raw segment body.
 * @returns parsed entries (rows without content are dropped).
 */
export function parseDanmakuSegment(bytes) {
    const decoder = new TextDecoder();
    const entries = [];
    const cursor = { position: 0 };
    try {
        while (cursor.position < bytes.length) {
            const key = readVarint(bytes, cursor);
            const field = Math.floor(key / 8);
            const wireType = key % 8;
            if (field !== 1 || wireType !== 2) {
                skipField(bytes, cursor, wireType);
                continue;
            }
            const length = readVarint(bytes, cursor);
            const end = cursor.position + length;
            if (end > bytes.length)
                throw new BilibiliError('danmaku protobuf element is truncated', 'BILIBILI_BAD_RESPONSE');
            const elemBytes = bytes.subarray(cursor.position, end);
            cursor.position = end;
            // 个别元素会带服务端新增字段; 单条解析失败不应丢掉整段。
            const elemCursor = { position: 0 };
            try {
                // Proto3 omits scalar fields at default 0 (e.g. progress === 0ms at video start).
                let progress = 0;
                let mode = 1;
                let color = 0xffffff;
                let sender = '';
                let text = '';
                while (elemCursor.position < elemBytes.length) {
                    const elemKey = readVarint(elemBytes, elemCursor);
                    const elemField = Math.floor(elemKey / 8);
                    const elemWire = elemKey % 8;
                    if (elemWire === 0) {
                        const value = readVarint(elemBytes, elemCursor);
                        if (elemField === 2)
                            progress = value;
                        else if (elemField === 3)
                            mode = value;
                        else if (elemField === 5)
                            color = value;
                    }
                    else if (elemWire === 2) {
                        const elementLength = readVarint(elemBytes, elemCursor);
                        const start = elemCursor.position;
                        if (start + elementLength > elemBytes.length) {
                            throw new BilibiliError('danmaku protobuf field is truncated', 'BILIBILI_BAD_RESPONSE');
                        }
                        elemCursor.position = start + elementLength;
                        if (elemField === 6)
                            sender = decoder.decode(elemBytes.subarray(start, elemCursor.position));
                        else if (elemField === 7)
                            text = decoder.decode(elemBytes.subarray(start, elemCursor.position));
                    }
                    else {
                        skipField(elemBytes, elemCursor, elemWire);
                    }
                }
                const normalizedText = normalizeDanmakuText(text);
                if (progress < 0 || progress >= 0x80000000 || normalizedText.length === 0)
                    continue;
                entries.push({ time: progress / 1000, mode, color, sender, text: normalizedText });
            }
            catch {
                continue;
            }
        }
    }
    catch (error) {
        // 响应非空但一条合法条目都未能解出(例如风控 JSON / 损坏字节流): 重抛以触发 incomplete 与 XML 回退, 绝不缓存空结果。
        if (bytes.length > 0 && entries.length === 0)
            throw error;
        // 段尾/新字段导致的后段失步: 保留前序已解析出的条目。
    }
    return entries;
}
/** Map one reply row into the narrow reply shape. */
export function mapCommentReply(row) {
    const member = asRecord(row.member);
    const content = asRecord(row.content);
    return {
        rpid: nonEmptyString(row.rpid_str) ?? String(finiteNumber(row.rpid, 0)),
        author: nonEmptyString(member.uname) ?? '',
        content: nonEmptyString(content.message) ?? '',
        like: finiteNumber(row.like, 0),
        createdAt: finiteNumber(row.ctime, 0),
    };
}
/** Parse comment author mid across numeric member.mid, numeric row.mid, and positive integer string member.mid. */
function parseCommentAuthorMid(memberMid, rowMid) {
    const fromMember = numeric(memberMid);
    if (fromMember !== undefined)
        return fromMember;
    const fromRow = numeric(rowMid);
    if (fromRow !== undefined && fromRow > 0)
        return fromRow;
    if (typeof memberMid === 'string') {
        const trimmed = memberMid.trim();
        if (/^[1-9]\d*$/.test(trimmed)) {
            const parsed = Number(trimmed);
            if (Number.isSafeInteger(parsed))
                return parsed;
        }
    }
    return fromRow !== undefined ? fromRow : 0;
}
/** Map one top-level reply row into the comment shape. */
export function mapComment(row, pinned = false) {
    const member = asRecord(row.member);
    const content = asRecord(row.content);
    return {
        rpid: nonEmptyString(row.rpid_str) ?? String(finiteNumber(row.rpid, 0)),
        author: nonEmptyString(member.uname) ?? '',
        authorMid: parseCommentAuthorMid(member.mid, row.mid),
        content: nonEmptyString(content.message) ?? '',
        like: finiteNumber(row.like, 0),
        replyCount: finiteNumber(row.rcount, 0),
        createdAt: finiteNumber(row.ctime, 0),
        replies: asRecordArray(row.replies).map(mapCommentReply),
        ...(pinned ? { pinned: true } : {}),
    };
}
/**
 * Map the WBI main endpoint payload into one cursor page, prepending pinned
 * comments (`top_replies` / `top.upper`) on the initial page without duplicates.
 */
export function mapCommentsData(data, bvid, aid, includePinned = true) {
    const record = asRecord(data);
    const cursor = asRecord(record.cursor);
    const legacyPage = asRecord(record.page);
    const total = finiteNumber(cursor.all_count, finiteNumber(legacyPage.acount, 0));
    const nextOffset = nonEmptyString(asRecord(cursor.pagination_reply).next_offset);
    const seen = new Set();
    const items = [];
    if (includePinned) {
        const pinnedRaw = [...asRecordArray(record.top_replies)];
        const topUpper = asRecord(record.top).upper;
        if (typeof topUpper === 'object' && topUpper !== null && !Array.isArray(topUpper)) {
            pinnedRaw.push(topUpper);
        }
        for (const row of pinnedRaw) {
            const mapped = mapComment(row, true);
            if (mapped.rpid !== '0' && !seen.has(mapped.rpid)) {
                seen.add(mapped.rpid);
                items.push(mapped);
            }
        }
    }
    const regularReplies = asRecordArray(record.replies);
    for (const row of regularReplies) {
        const mapped = mapComment(row, false);
        if (!seen.has(mapped.rpid)) {
            seen.add(mapped.rpid);
            items.push(mapped);
        }
    }
    // 热门排序有时会在末页之后再多给一个空页(next_offset 仍存在); 空页即视为结束。
    const exhausted = regularReplies.length === 0 && items.length === 0;
    const isEnd = cursor.is_end === true || nextOffset === undefined || exhausted;
    return {
        bvid,
        aid,
        total,
        items,
        ...(isEnd || nextOffset === undefined ? {} : { nextOffset }),
        isEnd,
    };
}
/**
 * Map the reply/reply endpoint payload into one reply page.
 * @param data - the envelope data payload.
 * @param aid - the numeric oid used.
 * @param root - the root comment rpid.
 * @param page - the requested page number.
 * @returns the normalized reply page.
 */
export function mapCommentRepliesData(data, aid, root, page) {
    const record = asRecord(data);
    const pageInfo = asRecord(record.page);
    const items = asRecordArray(record.replies).map(mapCommentReply);
    const total = finiteNumber(pageInfo.count, items.length);
    const size = finiteNumber(pageInfo.size, items.length);
    const num = finiteNumber(pageInfo.num, page);
    return {
        aid,
        root,
        total,
        items,
        page,
        hasMore: items.length > 0 && size > 0 && num * size < total,
    };
}
