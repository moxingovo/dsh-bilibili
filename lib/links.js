/**
 * Accept the link shapes Bilibili actually shares: a bare BV id, an av<aid>
 * id, a full watch URL, an app share text, or a b23.tv / bili2233.cn short
 * link. Short links are expanded with bounded manual redirects confined to
 * official Bilibili domains.
 */
import { BILIBILI_DEFAULT_USER_AGENT, TtlLruCache, browserHeaders, cancelBody, requestFailure } from "./http.js";
import { BilibiliError } from "./types.js";
/** In-memory short-link resolution cache TTL (1 hour). */
const SHORT_LINK_CACHE_TTL_MS = 60 * 60 * 1000;
const SHORT_LINK_CACHE_MAX_ENTRIES = 128;
const shortLinkCache = new TtlLruCache(SHORT_LINK_CACHE_MAX_ENTRIES, SHORT_LINK_CACHE_TTL_MS);
/** Clear the in-memory short-link resolution cache (mainly for test isolation). */
export function clearShortLinkCache() {
    shortLinkCache.clear();
}
/** The canonical BV shape. */
const BV_PATTERN = /BV[0-9A-Za-z]{10}/;
/** Legacy/numeric av<id> video reference (bare or inside /video/av12345). */
const AV_PATTERN = /(?:^|[^A-Za-z0-9])av([1-9]\d{0,18})(?![A-Za-z0-9])/i;
/** Official Bilibili short-link domains (b23.tv and bili2233.cn). */
const SHORT_URL_PATTERN = /https?:\/\/(b23\.tv|bili2233\.cn)\/([0-9A-Za-z]+)/i;
const BARE_SHORT_PATTERN = /(?:^|\s)(b23\.tv|bili2233\.cn)\/([0-9A-Za-z]+)/i;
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
/** Extract a BV id from arbitrary share text, or convert an av<id> when present. */
export function extractBvid(text) {
    const bv = BV_PATTERN.exec(text)?.[0];
    if (bv !== undefined)
        return bv;
    const avMatch = AV_PATTERN.exec(text);
    if (avMatch?.[1] !== undefined) {
        try {
            return avToBv(BigInt(avMatch[1]));
        }
        catch {
            return undefined;
        }
    }
    return undefined;
}
/** Allow redirects only within official Bilibili domains to prevent SSRF. */
function isAllowedRedirectHost(hostname) {
    const host = hostname.toLowerCase();
    return host === 'b23.tv' || host === 'bili2233.cn' || host === 'bilibili.com' || host.endsWith('.bilibili.com');
}
/**
 * Resolve any accepted video reference to a canonical BV id.
 *
 * Accepted: `BV...`, `av<digits>`, `https://www.bilibili.com/video/BV...|av...`,
 * share text containing any of them, or `b23.tv/<code>` / `bili2233.cn/<code>`.
 */
export async function resolveBvidInput(input, signal, userAgent) {
    const trimmed = input.trim();
    const direct = extractBvid(trimmed);
    if (direct !== undefined)
        return direct;
    const short = SHORT_URL_PATTERN.exec(trimmed) ?? BARE_SHORT_PATTERN.exec(trimmed);
    if (short === null || short[1] === undefined || short[2] === undefined) {
        throw new BilibiliError('bvid must be a BV/av id or a b23.tv / bili2233.cn / bilibili.com video link', 'BILIBILI_BAD_REQUEST');
    }
    const effectiveUa = userAgent !== undefined && userAgent.trim().length > 0 ? userAgent.trim() : BILIBILI_DEFAULT_USER_AGENT;
    const initialUrl = 'https://' + short[1].toLowerCase() + '/' + short[2];
    const cached = shortLinkCache.get(initialUrl);
    if (cached !== undefined)
        return cached;
    let url = initialUrl;
    for (let hop = 0; hop < 3; hop++) {
        const signals = [];
        if (signal !== undefined)
            signals.push(signal);
        signals.push(AbortSignal.timeout(SHORT_LINK_TIMEOUT_MS));
        let response;
        try {
            response = await fetch(url, {
                signal: AbortSignal.any(signals),
                redirect: 'manual',
                headers: browserHeaders(effectiveUa),
            });
        }
        catch (cause) {
            if (signal?.aborted === true)
                throw cause;
            throw requestFailure(cause, url, 'short link could not be resolved');
        }
        const location = response.headers.get('location');
        cancelBody(response);
        if (location === null)
            break;
        const found = extractBvid(location);
        if (found !== undefined) {
            shortLinkCache.set(initialUrl, found);
            return found;
        }
        let nextUrl;
        try {
            nextUrl = new URL(location, url);
        }
        catch (cause) {
            throw new BilibiliError('short link returned an invalid redirect location: ' + location, 'BILIBILI_BAD_RESPONSE', { cause });
        }
        if (!isAllowedRedirectHost(nextUrl.hostname)) {
            throw new BilibiliError('short link redirected outside bilibili domain (' + nextUrl.hostname + ')', 'BILIBILI_REDIRECT_REFUSED');
        }
        if (nextUrl.protocol === 'http:') {
            // 规范升级官方 B 站域名内的明文 http 重定向至 https，杜绝后续跳转走明文传输
            nextUrl.protocol = 'https:';
            if (nextUrl.port === '80')
                nextUrl.port = '';
        }
        else if (nextUrl.protocol !== 'https:') {
            throw new BilibiliError('short link redirected to disallowed protocol (' + nextUrl.protocol + ')', 'BILIBILI_REDIRECT_REFUSED');
        }
        url = nextUrl.toString();
    }
    throw new BilibiliError('short link did not resolve to a bilibili video', 'BILIBILI_BAD_REQUEST');
}
//# sourceMappingURL=links.js.map