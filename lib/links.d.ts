/**
 * Accept the link shapes Bilibili actually shares: a bare BV id, an av<aid>
 * id, a full watch URL, an app share text, or a b23.tv / bili2233.cn short
 * link. Short links are expanded with bounded manual redirects confined to
 * official Bilibili domains.
 */
/** Clear the in-memory short-link resolution cache (mainly for test isolation). */
export declare function clearShortLinkCache(): void;
/** Deterministically convert a numeric aid (av number) into its canonical BV1... id. */
export declare function avToBv(aid: number | bigint): string;
/**
 * Extract a BV id from arbitrary share text, prioritizing explicit
 * `bilibili.com/video/BV...` / `bilibili.com/video/av<id>` URLs over free-text
 * BV tokens inside titles, then falling back to free-text BV or bare `av<id>`.
 * Plain text tokens such as "AV1" inside a share title are deliberately ignored.
 */
export declare function extractBvid(text: string): string | undefined;
/**
 * Resolve any accepted video reference to a canonical BV id.
 *
 * Priority order:
 * 1. Explicit `bilibili.com/video/BV...|av...` URL;
 * 2. Official short link (`b23.tv/<code>` / `bili2233.cn/<code>`), so a BV id
 *    mentioned inside a share title never hijacks the real target short link;
 * 3. Free-text `BV...` or bare `av<digits>`.
 */
export declare function resolveBvidInput(input: string, signal?: AbortSignal, userAgent?: string): Promise<string>;
