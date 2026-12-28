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
 * Extract a BV id from arbitrary share text, or convert an explicit
 * `bilibili.com/video/av<id>` URL or bare `av<id>` input.
 * Plain text tokens such as "AV1" inside a share title are deliberately ignored.
 */
export declare function extractBvid(text: string): string | undefined;
/**
 * Resolve any accepted video reference to a canonical BV id.
 *
 * Accepted: `BV...`, `av<digits>`, `https://www.bilibili.com/video/BV...|av...`,
 * share text containing any of them, or `b23.tv/<code>` / `bili2233.cn/<code>`.
 */
export declare function resolveBvidInput(input: string, signal?: AbortSignal, userAgent?: string): Promise<string>;
