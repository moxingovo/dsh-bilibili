/**
 * Vocabulary for the dsh-bilibili plugin: video search, video metadata,
 * and subtitle transcript retrieval over the public bilibili web APIs.
 */
/** Complete machine-routable error code vocabulary emitted by this plugin. */
export const BILIBILI_ERROR_CODES = [
    'BILIBILI_API_ERROR',
    'BILIBILI_BAD_REQUEST',
    'BILIBILI_BAD_RESPONSE',
    'BILIBILI_FORBIDDEN',
    'BILIBILI_FRAMES_UNAVAILABLE',
    'BILIBILI_LOGIN_REQUIRED',
    'BILIBILI_NOT_FOUND',
    'BILIBILI_PLAYURL_UNAVAILABLE',
    'BILIBILI_REDIRECT_REFUSED',
    'BILIBILI_REQUEST_FAILED',
    'BILIBILI_RISK_CONTROL',
    'BILIBILI_SUBTITLES_UNAVAILABLE',
    'BILIBILI_TLS_UNTRUSTED',
    'BILIBILI_WBI_KEYS_UNAVAILABLE',
];
/**
 * Typed Bilibili error with a machine-routable error code union and
 * chained cause. Codes cover redirect refusal, risk control, missing
 * videos, login-gated data, unavailable subtitles, and malformed responses.
 */
export class BilibiliError extends Error {
    /** Machine-routable error code. */
    code;
    /** The bilibili business code (code envelope field) when one applied. */
    bilibiliCode;
    constructor(message, code, options = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'BilibiliError';
        this.code = code;
        if (options.bilibiliCode !== undefined)
            this.bilibiliCode = options.bilibiliCode;
    }
}
//# sourceMappingURL=types.js.map