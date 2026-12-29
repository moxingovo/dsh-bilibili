/**
 * Accept the link shapes Bilibili actually shares: a bare BV id, an av<aid>
 * id, a full watch URL, an app share text, or a b23.tv / bili2233.cn short
 * link. Short links are expanded with bounded manual redirects confined to
 * official Bilibili domains.
 */
import { BILIBILI_DEFAULT_USER_AGENT, KeyedCoalescedTasks, TtlLruCache, browserHeaders, cancelBody, isRedirectStatus, requestFailure } from "./http.js";
import { BilibiliError } from "./types.js";
/** In-memory short-link resolution cache TTL (1 hour). */
const SHORT_LINK_CACHE_TTL_MS = 60 * 60 * 1000;
const SHORT_LINK_CACHE_MAX_ENTRIES = 128;
const shortLinkCache = new TtlLruCache(SHORT_LINK_CACHE_MAX_ENTRIES, SHORT_LINK_CACHE_TTL_MS);
const shortLinkTasks = new KeyedCoalescedTasks();
/** Clear the in-memory short-link resolution cache (mainly for test isolation). */
export function clearShortLinkCache() {
    shortLinkCache.clear();
}
/** The canonical BV shape with alphanumeric boundaries so longer tokens are not sliced. */
const BV_PATTERN = /(?:^|[^A-Za-z0-9])(BV[0-9A-Za-z]{10})(?![A-Za-z0-9])/;
/** Strict canonical BV id shape for query-parameter checks. */
const STRICT_BVID_PATTERN = /^BV[0-9A-Za-z]{10}$/;
/** Explicit bilibili video URL carrying a canonical BV id (covers bilibili.com/(s/)video/BV... and direct b23.tv/(video/)BV...). */
const BV_URL_PATTERN = /(?:^|[^A-Za-z0-9.-])(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/)?(?:(?:(?:[Ww][Ww][Ww]|[Mm])\.)?[Bb][Ii][Ll][Ii][Bb][Ii][Ll][Ii]\.[Cc][Oo][Mm]\/(?:[Ss]\/)?[Vv][Ii][Dd][Ee][Oo]\/|(?:[Bb]23\.[Tt][Vv]|[Bb][Ii][Ll][Ii]2233\.[Cc][Nn])\/(?:[Vv][Ii][Dd][Ee][Oo]\/)?)(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/;
/** Explicit bilibili video URL carrying an av<id> (covers bilibili.com/(s/)video/av... and direct b23.tv/(video/)av...). */
const AV_URL_PATTERN = /(?:^|[^A-Za-z0-9.-])(?:https?:\/\/)?(?:(?:(?:www|m)\.)?bilibili\.com\/(?:s\/)?video\/|(?:b23\.tv|bili2233\.cn)\/(?:video\/)?)av([1-9]\d{0,18})(?![0-9A-Za-z])/i;
/** Bare av<id> input (only matched when the entire trimmed input is an av id). */
const BARE_AV_PATTERN = /^av([1-9]\d{0,18})$/i;
/** Official Bilibili short-link domains (b23.tv and bili2233.cn); excludes multi-segment paths such as /video/... while allowing trailing `/`. */
const SHORT_URL_PATTERN = /https?:\/\/(b23\.tv|bili2233\.cn)\/([0-9A-Za-z]+)(?![0-9A-Za-z]|\/[0-9A-Za-z])/i;
const BARE_SHORT_PATTERN = /(?:^|[^A-Za-z0-9./-])(b23\.tv|bili2233\.cn)\/([0-9A-Za-z]+)(?![0-9A-Za-z]|\/[0-9A-Za-z])/i;
/** Per-hop timeout for short-link redirect probes (ms). */
const SHORT_LINK_TIMEOUT_MS = 10_000;
const BV_XOR_CODE = 23442827791579n;
const BV_MAX_AID = 1n << 51n;
const BV_BASE = 58n;
const BV_ALPHABET = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf';
/** Deterministically convert a numeric aid (av number) into its canonical BV1... id. */
export function avToBv(aid) {
    if (typeof aid === 'number' && !Number.isFinite(aid)) {
        throw new BilibiliError('invalid av number: ' + String(aid), 'BILIBILI_BAD_REQUEST');
    }
    const big = typeof aid === 'bigint' ? aid : BigInt(Math.trunc(aid));
    if (big <= 0n || big >= BV_MAX_AID) {
        throw new BilibiliError('invalid av number: ' + String(aid), 'BILIBILI_BAD_REQUEST');
    }
    const chars = ['B', 'V', '1', '0', '0', '0', '0', '0', '0', '0', '0', '0'];
    let idx = chars.length - 1;
    let tmp = (BV_MAX_AID | big) ^ BV_XOR_CODE;
    while (tmp > 0n && idx >= 3) {
        chars[idx] = BV_ALPHABET[Number(tmp % BV_BASE)] ?? '0';
        tmp /= BV_BASE;
        idx -= 1;
    }
    ;
    [chars[3], chars[9]] = [chars[9], chars[3]];
    [chars[4], chars[7]] = [chars[7], chars[4]];
    return chars.join('');
}
/** Extract a BV id only from an explicit `bilibili.com/video/(BV...|av...)` URL. */
function extractExplicitVideoUrlBvid(text) {
    const bvUrlMatch = BV_URL_PATTERN.exec(text);
    const avUrlMatch = AV_URL_PATTERN.exec(text);
    const bvCandidate = bvUrlMatch?.[1] !== undefined
        ? { index: bvUrlMatch.index, bvid: bvUrlMatch[1] }
        : undefined;
    let avCandidate;
    if (avUrlMatch?.[1] !== undefined) {
        try {
            avCandidate = { index: avUrlMatch.index, bvid: avToBv(BigInt(avUrlMatch[1])) };
        }
        catch {
            avCandidate = undefined;
        }
    }
    if (bvCandidate !== undefined && avCandidate !== undefined) {
        return bvCandidate.index <= avCandidate.index ? bvCandidate.bvid : avCandidate.bvid;
    }
    return bvCandidate?.bvid ?? avCandidate?.bvid;
}
/**
 * Extract a BV id from arbitrary share text, prioritizing explicit
 * `bilibili.com/video/BV...` / `bilibili.com/video/av<id>` URLs over free-text
 * BV tokens inside titles, then falling back to free-text BV or bare `av<id>`.
 * Plain text tokens such as "AV1" inside a share title are deliberately ignored.
 */
export function extractBvid(text) {
    const fromUrl = extractExplicitVideoUrlBvid(text);
    if (fromUrl !== undefined)
        return fromUrl;
    const bv = BV_PATTERN.exec(text)?.[1];
    if (bv !== undefined)
        return bv;
    const bareAvMatch = BARE_AV_PATTERN.exec(text.trim());
    if (bareAvMatch?.[1] !== undefined) {
        try {
            return avToBv(BigInt(bareAvMatch[1]));
        }
        catch {
            return undefined;
        }
    }
    return undefined;
}
/** Extract a BV id strictly from a redirect target URL's video path or `bvid` query parameter (never arbitrary query strings). */
function extractRedirectTargetBvid(targetUrl) {
    const host = targetUrl.hostname.toLowerCase().replace(/\.+$/, '');
    const fromPath = extractExplicitVideoUrlBvid(targetUrl.protocol + '//' + host + targetUrl.pathname);
    if (fromPath !== undefined)
        return fromPath;
    const queryBvid = targetUrl.searchParams.get('bvid')?.trim();
    if (queryBvid !== undefined && STRICT_BVID_PATTERN.test(queryBvid))
        return queryBvid;
    return undefined;
}
/** Allow redirects only within official Bilibili domains to prevent SSRF. */
function isAllowedRedirectHost(hostname) {
    const host = hostname.trim().toLowerCase().replace(/\.+$/, '');
    return host === 'b23.tv' || host === 'bili2233.cn' || host === 'bilibili.com' || host.endsWith('.bilibili.com');
}
/**
 * Resolve any accepted video reference to a canonical BV id.
 *
 * Priority order:
 * 1. Explicit `bilibili.com/video/BV...|av...` URL;
 * 2. Official short link (`b23.tv/<code>` / `bili2233.cn/<code>`), so a BV id
 *    mentioned inside a share title never hijacks the real target short link;
 * 3. Free-text `BV...` or bare `av<digits>`.
 */
export async function resolveBvidInput(input, signal, userAgent) {
    const trimmed = input.trim();
    const explicitUrl = extractExplicitVideoUrlBvid(trimmed);
    if (explicitUrl !== undefined)
        return explicitUrl;
    const short = SHORT_URL_PATTERN.exec(trimmed) ?? BARE_SHORT_PATTERN.exec(trimmed);
    if (short === null || short[1] === undefined || short[2] === undefined) {
        const direct = extractBvid(trimmed);
        if (direct !== undefined)
            return direct;
        throw new BilibiliError('bvid must be a BV/av id or a b23.tv / bili2233.cn / bilibili.com video link', 'BILIBILI_BAD_REQUEST');
    }
    const effectiveUa = userAgent !== undefined && userAgent.trim().length > 0 ? userAgent.trim() : BILIBILI_DEFAULT_USER_AGENT;
    const initialUrl = 'https://' + short[1].toLowerCase() + '/' + short[2];
    const cached = shortLinkCache.get(initialUrl);
    if (cached !== undefined)
        return cached;
    return shortLinkTasks.run(initialUrl, async (sharedSignal) => {
        const again = shortLinkCache.get(initialUrl);
        if (again !== undefined)
            return again;
        let url = initialUrl;
        for (let hop = 0; hop < 3; hop++) {
            const signals = [sharedSignal, AbortSignal.timeout(SHORT_LINK_TIMEOUT_MS)];
            let response;
            try {
                response = await fetch(url, {
                    signal: AbortSignal.any(signals),
                    redirect: 'manual',
                    headers: browserHeaders(effectiveUa, {}, 'navigate'),
                });
            }
            catch (cause) {
                if (sharedSignal.aborted)
                    throw cause;
                throw requestFailure(cause, url, 'short link could not be resolved');
            }
            if (response.status === 412) {
                cancelBody(response);
                throw new BilibiliError('short link rejected by bilibili risk control (HTTP 412)', 'BILIBILI_RISK_CONTROL', { bilibiliCode: -412 });
            }
            if (response.status === 429) {
                cancelBody(response);
                throw new BilibiliError('short link rate limited by bilibili (HTTP 429)', 'BILIBILI_RISK_CONTROL');
            }
            if (response.status >= 500) {
                cancelBody(response);
                throw new BilibiliError('short link server returned HTTP ' + String(response.status), 'BILIBILI_REQUEST_FAILED');
            }
            const location = isRedirectStatus(response.status) ? response.headers.get('location') : null;
            cancelBody(response);
            if (location === null)
                break;
            let nextUrl;
            try {
                nextUrl = new URL(location, url);
            }
            catch (cause) {
                throw new BilibiliError('short link returned an invalid redirect location: ' + location, 'BILIBILI_BAD_RESPONSE', { cause });
            }
            if (nextUrl.username.length > 0 || nextUrl.password.length > 0) {
                throw new BilibiliError('short link redirected to URL with embedded credentials', 'BILIBILI_REDIRECT_REFUSED');
            }
            if (!isAllowedRedirectHost(nextUrl.hostname)) {
                throw new BilibiliError('short link redirected outside bilibili domain (' + nextUrl.hostname + ')', 'BILIBILI_REDIRECT_REFUSED');
            }
            if (nextUrl.protocol === 'http:') {
                if (nextUrl.port !== '' && nextUrl.port !== '80') {
                    throw new BilibiliError('short link redirected to non-HTTPS URL on non-default port (' + nextUrl.host + ')', 'BILIBILI_REDIRECT_REFUSED');
                }
                // 规范升级官方 B 站域名内的明文 http 重定向至 https，杜绝后续跳转走明文传输
                nextUrl.protocol = 'https:';
                nextUrl.port = '';
            }
            else if (nextUrl.protocol !== 'https:') {
                throw new BilibiliError('short link redirected to disallowed protocol (' + nextUrl.protocol + ')', 'BILIBILI_REDIRECT_REFUSED');
            }
            const normalizedNext = nextUrl.toString();
            const found = extractRedirectTargetBvid(nextUrl);
            if (found !== undefined) {
                shortLinkCache.set(initialUrl, found);
                return found;
            }
            url = normalizedNext;
        }
        throw new BilibiliError('short link did not resolve to a bilibili video', 'BILIBILI_BAD_REQUEST');
    }, signal);
}
