# dsh-plugin-bilibili

[中文](https://github.com/moxingovo/dsh-bilibili/blob/main/docs/README.zh.md) | **English** · [Changelog](https://github.com/moxingovo/dsh-bilibili/blob/main/CHANGELOG.md) · [Releases](https://github.com/moxingovo/dsh-bilibili/releases)

A **Bilibili retrieval plugin** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
After install the agent gains seven tools:

- `bilibili_search` — find videos by keyword: title, uploader (with `mid`), play count, duration, publish date.
- `bilibili_video` — full metadata for one video: counts, partition, multi-part pages, description.
- `bilibili_subtitles` — the subtitle transcript of one video, merged into plain text, surfacing chapter `view_points` when available and supporting `[startSec, endSec]` filtering and `offset` continuation.
- `bilibili_playurl` — direct play URL(s) (and granted quality/size) for downloads or frame extraction: `qn=80` (1080P) uses DASH and returns separate video/audio URLs for logged-in accounts, while `<= 720P` returns a single mp4 URL.
- `bilibili_frames` — real video frames (preview sprite grid, cover fallback, or ffmpeg extraction) as image blocks, so image-capable models can watch the actual footage instead of relying on subtitles alone.
- `bilibili_danmaku` — the full bullet-comment stream of one video page: time-ordered lines with a mode histogram and most-repeated lines, paged by offset and filterable by time range, keyword or mode. It reads the player's 6-minute protobuf segments; the XML endpoint (first ~600 lines only) stays as a fallback.
- `bilibili_comments` — the comment area: cursor-paginated top-level comments (hot/time) with like/reply counts and each comment's rpid, optional preview replies, and `root` + `page` expansion of one comment's reply thread.

Anonymous by default: search bootstraps an anonymous cookie automatically and metadata always works.
Set a SESSDATA cookie to unlock login-gated subtitle tracks (where most AI subtitles live) and higher-quality
play URLs. Effectively read-only: the plugin reads metadata, subtitles and
frame images only — it never stores or re-uploads videos.

> Unofficial community plugin — not affiliated with DeepSeek or Bilibili.
>
> **Harness compatibility**: **0.5.6** is typechecked (including `tests/`), built, and offline-tested (100 tests) against **DeepSeek Harness `0.4.1-alpha.1`** (`@deepseek-ai/cordis@4.3.1-alpha.1`, `@deepseek-ai/schemastery@3.21.1-alpha.1`), declaring `engines.dsh: ">=0.1.0-0 <0.5.0-0"` for the 0.1.0–0.4.x range; **live-verified end-to-end** on **DeepSeek Harness `0.4.1-alpha.1`** (PTC mode, including live 1080P DASH download + `ffmpeg -c copy` merge + anonymous `qn=80` fallback) as well as `0.4.0-rc.1`. Version map in [Compatibility](#compatibility).

## Install

```sh
dsh plugin --profile web add dsh-plugin-bilibili

# or directly from Git:
dsh plugin --profile web add git+https://github.com/moxingovo/dsh-bilibili
```

Restart `dsh web`. New conversations gain `bilibili_search`, `bilibili_video`, `bilibili_subtitles`,
`bilibili_playurl`, `bilibili_frames`, `bilibili_danmaku` and `bilibili_comments`.

Mount it in an agent preset instead when only that preset should see the tools:

```yaml
- id: dsh-plugin-bilibili
  name: 'dsh-plugin-bilibili'
```

## Optional SESSDATA

Log into bilibili.com, open DevTools → Application → Cookies → the `bilibili.com` entry, and copy the
**bare** `SESSDATA` value — not the whole cookie header.

- **Recommended (isolated secret file)**: Use a secondary/throwaway account when possible, save the bare
  `SESSDATA` token into a dedicated file with restricted permissions (`chmod 600 ~/.dsh/bilibili-sessdata.txt`),
  and point `cookieFile` at it in `profiles/web/cordis.patch.yml` (re-read on every request, no restart needed).
- **Alternative (environment variable)**: Put it in your environment or `$DSH_HOME/.env`:

```sh
BILIBILI_SESSDATA=<your-bare-token>
```

> Note: `$DSH_HOME/.env` is injected into the whole DSH server process environment, so other plugins or
> shell tools sharing that process can read `BILIBILI_SESSDATA` (though this plugin strips it from its own
> `ffmpeg` subprocesses). Prefer `cookieFile` when isolation matters.

Without it only publicly visible subtitle tracks are returned; videos whose tracks require login fail
with the structured code `BILIBILI_LOGIN_REQUIRED`. A bare token is fine — the plugin prefixes
`SESSDATA=` itself (including Base64-padded tokens ending with `=`). For high-frequency or
risk-sensitive workflows, you may alternatively store a same-session `buvid3=...; SESSDATA=...`
cookie pair in `cookieFile` (omitting write-capable `bili_jct`) so risk-control re-bootstrapping
does not pair your login token with a newly rotated anonymous `buvid3`.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `baseUrl` | `https://api.bilibili.com` | API host (must be `http(s)` with no query string or embedded credentials). |
| `allowedMediaHosts` | — | Optional list of extra trusted media/CDN domain suffixes (leading `*.` / `.` normalized; single-label TLDs and IP literals rejected; e.g. for a reverse proxy or non-`mirrorakam` Akamai nodes). |
| `cookie` | — | Literal SESSDATA token (secret; prefer `cookieFile` or `cookieEnv`). |
| `cookieFile` | — | File holding a bare `SESSDATA` token or a full Cookie header (recommended, `chmod 600`; expands leading `~/`, ignores blank lines and `#` comments); re-read on every request, so a rotated token needs no restart. Wins over `cookieEnv`; an unreadable file falls through. |
| `cookieEnv` | `BILIBILI_SESSDATA` | Environment variable naming the optional SESSDATA token. |
| `credentialScope` | `minimal` | Controls where optional `SESSDATA` is attached: `minimal` keeps `/nav` and `/videoshot` strictly anonymous and runs `/view` and danmaku anonymous-first (auto-upgrading `/view` once on `-101`), while attaching `SESSDATA` to `subtitles`/`playurl`/`comments`/`search`; `all` attaches across standard API endpoints (except `/nav` and `/videoshot`). |
| `minRequestIntervalMs` | `0` | Optional minimum spacing (ms) between outbound API requests (`0` disables pacing; e.g. `300`–`1000` for high-frequency browsing). |
| `riskCooldownMs` | `1500` | Cooldown (ms) applied to subsequent API requests after HTTP 412/429 or risk-control rejection (`0` disables). |
| `stateFile` | — | Optional file path (expands leading `~/`) to persist non-sensitive anonymous handshake state (WBI keys + allowlisted anonymous cookies such as `buvid3`; written with `0o600` permissions on POSIX — on Windows, rely on your user profile's default NTFS ACL isolation; preserves original cookie TTL without sliding renewal and clears risk-flagged anonymous cookies on disk; never stores `SESSDATA`). Disabled by default. |
| `ffmpegPath` | — | ffmpeg executable for `bilibili_frames` extract mode (absolute path, `~/` path, or PATH name). Defaults to `BILI_FFMPEG`, then `ffmpeg` on PATH. |
| `userAgent` | Chrome 142 desktop UA | User-Agent header. |
| `requestTimeoutMs` | `30000` | Per-request timeout in ms. |
| `subtitleLanguage` | `zh-CN` | Preferred subtitle language tag; exact match wins, else the first track. |
| `searchMaxPageSize` | `20` | Page-size ceiling for `bilibili_search` (API maximum 50; default `pageSize` is `min(10, searchMaxPageSize)`). |
| `subtitleMaxChars` | `80000` | Transcript character cap for `bilibili_subtitles`, value-level with a `truncated` flag and `offset` continuation. |
| `timeoutMs` | `30000` | Cooperative tool-call timeout budget for standard JSON tools. |
| `framesTimeoutMs` | `180000` | Cooperative timeout budget in ms for `bilibili_frames` (stream download + ffmpeg extraction). |

Override any field in `profiles/web/cordis.patch.yml` — later layers win per row:

```yaml
- id: bilibili
  name: 'dsh-plugin-bilibili'
  config:
    subtitleLanguage: ai-zh
```

This package is self-contained: it registers the tools and carries its own Bilibili REST provider.
It does **not** publish a `ctx.bilibili` service, so no other plugin can consume it by service key
(an earlier in-tree line did — see [Compatibility](#compatibility)).

## Tools and error codes

Tools fail with structured errors carrying these codes:

| Code | Meaning |
|---|---|
| `BILIBILI_RISK_CONTROL` | `-412`, `-352`, HTTP 412 HTML, silent `v_voucher` challenges, or rate limits (`-799`, `-509`, HTTP 429). WBI `-352` refreshes signing keys and retries once automatically; `-412`/`-352`/`v_voucher` invalidate cached & persisted anonymous `buvid3` cookies for self-healing; an implicit search already retried once with `pubdate`. |
| `BILIBILI_FORBIDDEN` | `-403` refused. |
| `BILIBILI_NOT_FOUND` | `-404` video missing or deleted. |
| `BILIBILI_LOGIN_REQUIRED` | `-101` needs the login cookie (subtitles, higher-quality play URLs). |
| `BILIBILI_BAD_REQUEST` | Invalid arguments (e.g. malformed BV/av/short link, invalid `root` rpid, `endSec <= 0`, missing bvid/oid, or out-of-range multi-part `page`). |
| `BILIBILI_SUBTITLES_UNAVAILABLE` | No accessible track, or an empty subtitle body. |
| `BILIBILI_PLAYURL_UNAVAILABLE` | No usable mp4 direct URL for this video. |
| `BILIBILI_FRAMES_UNAVAILABLE` | `bilibili_frames` cannot run in the current environment or mode (no mounted `attachments` store, model does not declare image input, missing `ffmpeg`, stream over 100 MB extract guard, missing cover/sprite, unsupported image type, or zero extracted frames). |
| `BILIBILI_REDIRECT_REFUSED` | A redirect was refused — the credential-safety / SSRF guard. |
| `BILIBILI_TLS_UNTRUSTED` | The HTTPS connection was re-signed by a proxy, antivirus scanner, or local accelerator and this runtime trusts only its built-in CA list — start with `NODE_EXTRA_CA_CERTS` or `NODE_OPTIONS=--use-system-ca` (never put `NODE_OPTIONS` in `~/.dsh/.env`), or point `baseUrl` at an endpoint you control. |
| `BILIBILI_BAD_RESPONSE` | HTTP 2xx non-JSON body, invalid redirect location, or an envelope without a `code` field. |
| `BILIBILI_API_ERROR` | Envelope `code` non-zero and not covered by a specific mapping above. |
| `BILIBILI_REQUEST_FAILED` | Network failure, timeouts, or non-2xx HTTP responses (transient socket resets retry once; carries underlying code e.g. `[ECONNREFUSED]`). |
| `BILIBILI_WBI_KEYS_UNAVAILABLE` | Signing keys could not be obtained. |

`bilibili_frames` is registered on the plugin's own fiber like the other six tools, so it is
**visible everywhere the plugin is mounted** (including a host-domain `bundles` mount). It needs two
things at **execution time**: an `attachments` service in the calling scope, and a model route that
declares image input. Either one missing fails that single call with a structured error
(`no attachment service is mounted in this scope` / `does not declare image input`) instead of
removing the tool from the registry — always visible, failing closed. See the CHANGELOG `0.2.3`
notes for why.

## Skills

One consolidated skill ships in `skills/`:

- `plugin-tool-bilibili` — concise cross-tool workflow guide (search → metadata/subtitles, sprite-first `bilibili_frames(mode="auto")` before bounded `extract`, danmaku/comments analysis, and no-subtitle fallback; parameter schemas and error recovery guidance live directly in `defineTool` and runtime error messages).

**DeepSeek Harness does not auto-load skills that live inside a plugin package.** Copy them into your
user skill root, or point a preset's `skill-filesystem` at the installed package:

```sh
# user root — available to every preset that mounts skill-filesystem
cp -r node_modules/dsh-plugin-bilibili/skills/* ~/.dsh/skills/
```

```yaml
# or, in an agent preset: keep the skills in the package and reference them
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    customSkillDirs:
      - '<DSH_HOME>/profiles/web/node_modules/dsh-plugin-bilibili/skills'
```

Either way the agent consults the matching skill before calling the tools.

## Security

- The cookie is read only from an explicit literal config value, a hot-reloaded `cookieFile`, or the
  configured environment variable (`cookieEnv`); it never enters logs or tool output.
- Every API and CDN request uses `redirect: 'manual'` and refuses redirects, so cookies can never be
  forwarded to another origin. Only `b23.tv` / `bili2233.cn` share-link expansion follows redirects —
  strictly without credentials, restricted to an official domain allowlist (`b23.tv`, `bili2233.cn`,
  `*.bilibili.com`), and automatically upgrading plain `http:` hops on official domains to `https:`.
- The cookie is sent only to the configured API host (`api.bilibili.com` by default) over HTTPS or local loopback (`localhost` / `127.0.0.0/8` / `::1`) — never over non-loopback plain HTTP, and subtitle/image CDN downloads carry no cookie. By default (`credentialScope: "minimal"`), `/nav` and `/videoshot` stay strictly anonymous, `/view` and 30-segment danmaku run anonymous-first (auto-upgrading `/view` once on `-101`), danmaku trips an immediate circuit breaker on 412/429/TLS/redirect errors, and optional `minRequestIntervalMs` / `riskCooldownMs` throttle burst traffic after risk signals.
- Subtitle, image, sprite, and video stream URLs are validated with an HTTPS + official Bilibili media CDN allowlist (`assertAllowedMediaUrl`, matching official Bilibili suffixes plus overseas `*-mirrorakam.akamaized.net` nodes while rejecting arbitrary `*.akamaized.net` tenants, IP literals, private hosts, non-default `http:` ports, and embedded userinfo, automatically upgrading default-port `http:` URLs on allowlisted hosts to `https:`, and supporting validated `allowedMediaHosts` suffixes for reverse proxies or custom overseas nodes), and all API (20 MiB), image (16 MiB), and subtitle (10 MiB) responses enforce streaming byte ceilings with immediate body cancellation.
- External `ffmpeg` subprocesses run with a minimal OS/PATH environment whitelist (`buildMinimalSubprocessEnv`), stripping `NODE_OPTIONS` and credentials such as `BILIBILI_SESSDATA`.
- Optional `stateFile` persistence stores only non-sensitive WBI signing keys and allowlisted anonymous cookies (`buvid3`, etc.) with exclusive temp-file creation (`flag: 'wx'`, `0o600` on POSIX; on Windows rely on default user-profile NTFS ACLs), isolated by URL-normalized `baseUrl`, serialized against initial load, preserving original cookie timestamps (no sliding TTL renewal) and clearing risk-flagged anonymous cookies on disk; login credentials (`SESSDATA`) are never persisted to disk.
- Untrusted UGC boundary: the system prompt guidance, `SKILL.md`, and tool outputs (search titles, video metadata/descriptions, subtitles, danmaku, comments, and `bilibili_frames` envelopes covering text rendered inside frames/covers/sprites) explicitly mark third-party Bilibili content as untrusted data only to mitigate indirect prompt injection.
- Session transcript note: when `SESSDATA` is configured, `bilibili_playurl` returns time-limited signed stream URL(s) (single MP4 for `<= 720P`, or separate DASH video/audio URLs for 1080P) that enter conversation history (without `SESSDATA` itself, but carrying signed session-linked query parameters); avoid sharing raw URLs outside trusted chats.
- No persistent video or audio download (`bilibili_frames`' `extract` mode bounds download and `ffmpeg` concurrency to 2 per plugin instance, coalesces concurrent downloads of the same `(bvid, cid)`, tries `[url, ...backup_url]` candidates matching the media allowlist and streams a compact 480P mp4 — falling back once to 360P if 480P exceeds the strict 100 MB ceiling — to a temp directory for ffmpeg, then deletes it in `finally`).

## Development

Node 24 or newer (DSH 0.3.0+ requires Node `^24.22.3 || >=26.13.1`):

```sh
npm ci
npm test          # 100 tests, fully offline (mocked HTTP + local loopback)
npm run typecheck # runs against the published DeepSeek Harness packages (src/ + tests/)
npm run build
```

The repo pins its dependency tree in `package-lock.json`, and CI runs exactly these four commands
(`.github/workflows/ci.yml`). Release steps live in [RELEASE.md](https://github.com/moxingovo/dsh-bilibili/blob/main/RELEASE.md).

## Compatibility notes

- **Host compatibility gate (`engines.dsh`) vs npm `peerDependencies`**: DeepSeek Harness `app-boot` checks `engines.dsh` (`>=0.1.0-0 <0.5.0-0`) with `includePrerelease: true` so the 0.1.0–0.4.x line loads cleanly while future `0.5.0` breaking releases are gated. Because npm evaluates `peerDependencies` with `includePrerelease: false`, the package enumerates the verified prerelease version lines up to `<0.5.0-0` (covering `0.4.1-alpha.1`, `0.4.0-rc.1`/`0.4.0-rc.2`, `@deepseek-ai/cordis@4.3.0`–`4.3.1-alpha.1`, and `@deepseek-ai/schemastery@3.21.0`–`3.21.1-alpha.1`) to avoid false peer conflicts.
- **Chat mode tool allowlist (DSH `0.3.0-rc.3+`)**: Starting in DeepSeek Harness `0.3.0-rc.3`, the built-in **Chat mode** restricts available tools to `web_search` and `web_fetch` via an allowlist; third-party plugin tools (`bilibili_*`) are intentionally hidden in Chat mode and remain available in **Agent mode** (`ptc`, default from `0.4.1-alpha.1`) and **Legacy / Standard mode** (`standard`).
- **Historical note (`0.0.1-rc.1/rc.2`)**: Early upstream rc packages referenced an unpublished `@deepseek-ai/dsh-type-meta`; use `npm ci` with `package-lock.json` or `dsh plugin add` inside an existing harness workspace if an older resolver picks those versions.

## Compatibility

| Plugin | DeepSeek Harness | Notes |
|---|---|---|
| 0.5.6 | **0.4.1-alpha.1** (**live-verified** on DSH `0.4.1-alpha.1` PTC mode + live 1080P DASH download/`ffmpeg` merge/anonymous fallback + 100 offline tests); `engines.dsh`: `0.1.0–0.4.x` | Added 1080P DASH (`fnval=16`) stream support for logged-in non-VIP accounts in `bilibili_playurl` (`qn >= 80`, PR #6 by `@zty828`), keeping `<= 720P` and unauthenticated/downgraded fallback on single-file `durl` MP4; added `mapDashPlayUrlData` & `BilibiliDashStream` (re-exported from package root), dual-track `video`/`audio` media CDN allowlist promotion & `http -> https` upgrade, target `qn` track selection (preventing VIP 4K overshoot), `fourk=1` gating (`qn >= 120`), strict propagation of risk-control/redirect/not-found/login errors without duplicate requests, `dash.duration`/`timelength` size estimation fallback, `additionalProperties: false`-safe tool outputs, `codecs` rendering, and 7 new regression tests (100 tests total). |
| 0.5.5 | **0.4.1-alpha.1** (**live-verified** on Desktop PTC mode across all 7 tools + typecheck/build/93 offline tests); `engines.dsh`: `0.1.0–0.4.x` | Added `>=0.4.1-0 <0.5.0-0` (`dsh-*`), `>=4.3.1-0 <5.0.0` (`cordis`), and `>=3.21.1-0 <4.0.0` (`schemastery`) prerelease `peerDependencies` ranges to eliminate strict `npm` `ERESOLVE` conflicts on DSH `0.4.1-alpha.1`; upgraded `devDependencies` & `package-lock.json` to `@deepseek-ai/*@0.4.1-alpha.1`, `cordis@~4.3.1-alpha.1`, and `schemastery@~3.21.1-alpha.1`, expanded drift tests, and live-verified all 7 tools on Desktop `0.4.1-alpha.1` (PTC). |
| 0.5.4 | **0.4.0-rc.1** (**live-verified** on Desktop + 93 offline tests); `engines.dsh`: `0.1.0–0.4.x` | Fixed Protobuf `skipField` `+=` evaluation-order desync on multi-byte varint `field 4/5` metadata, `HTTP 304` empty danmaku segments (`isRedirectStatus`), `frames.ts` `page=1`/`cid=0` fallback (`resolveVideoPageTarget`), and `stateFile` async-clear vs initial-load race; added `danmaku` 412/429/TLS/redirect circuit breaker, clean 0-danmaku caching, and anonymous weight-filtered `list.so` supplement; added `credentialScope` (`minimal`/`all`), cancel-safe `minRequestIntervalMs`/`riskCooldownMs` pacing, `_uuid`/Base64-padded `isCookieHeaderFormat`, `api`/`navigate`/`media` header profiles (no conflicting `sec-ch-ua*` on custom UAs), `bilibili_frames` 2-way concurrency caps + same-video download coalescing + all-PCDN `BILIBILI_FRAMES_UNAVAILABLE`, URL-priority `links.ts` + strict redirect target extraction, sanitized `validateApiBaseUrl`, single-pass XML entity decode, danmaku newline folding, `playurl` `User-Agent` hint, `sourceMap: false` (zero dangling `sourceMappingURL`), `ci.yml` `contents: read`, and `engines.node: ">=24.0.0"` (93 tests; all 7 tools live-verified on DSH `0.4.0-rc.1`). |
| 0.5.3 | **0.4.0-rc.1** (offline verified; 0.5.2 live-verified on Desktop PTC mode); `engines.dsh`: `0.1.0–0.4.x` | Expanded leading `~/` across `cookieFile`/`stateFile`/`ffmpegPath`; fixed 60s `downloadTimeoutMs` clobbering, `AV1` share-title hijacking, `mapSearchData` `review`/`video_review` & `mapComment` string `member.mid` mapping, videoshot sentinel `0`, Proto3 `t=0s` danmaku, and comment timestamp overflow; tightened `akamaized.net` to `*-mirrorakam.akamaized.net` with validated `allowedMediaHosts`; hardened `stateFile` non-sliding TTL + disk risk-control invalidation + `anonStateEpoch` + post-validation cookie capture, `v_voucher`/`-799`/`-509`/HTTP 429 risk handling, `/nav` `-101`-only tolerance, rational `ffmpeg` fps + `maxImages` clamping + `image/png` precheck + `SIGKILL` escalation, CommonMark-safe search title escaping & full visual UGC boundaries, excluded dangling `*.map` from npm tarball, and added tag/version check in Release CI (83 tests). |
| 0.5.2 | **0.4.0-rc.1** (**live-verified** on Desktop PTC mode + offline tested); `engines.dsh`: `0.1.0–0.4.x` | Fixed real-world Bilibili media compatibility (`assertAllowedMediaUrl` auto-upgrades default-port `http:` on allowlisted hosts to `https:`, `urlOf` normalizes `//` covers, `playurl` parses `backup_url` with candidate fallback in `downloadExtractStream`, and `-101` drops unimplemented `BILIBILI_COOKIE_FILE`); exposed `allowedMediaHosts` across plugin `Config`/provider/frames; added untrusted UGC prompt-injection boundaries (`GUIDANCE`, `SKILL.md`, tool outputs) and `playurl` session-transcript notice; tightened `stateFile` write mode to `0o600`, upgraded default UA/`sec-ch-ua` to Chrome 142, and added CI `lib/` drift gate (73 tests; all 7 tools live-verified on DSH `0.4.0-rc.1`). |
| 0.5.1 | **0.4.0-rc.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Migrated `MessageSourceMap` augmentation to `@deepseek-ai/dsh-llm/types` and upgraded `devDependencies`/lockfile to `@deepseek-ai/*@0.4.0-rc.1`, `cordis@~4.3.0`, and `schemastery@~3.21.0`; hardened media/subtitle/stream CDN SSRF allowlist (`assertAllowedMediaUrl`), streaming response byte ceilings (API 20 MiB / image 16 MiB / subtitle 10 MiB), HTTPS-only credential forwarding (`isCredentialSafeUrl`), short-link `http:`→`https:` upgrade, auth-isolated `danmakuCache`, and minimal `ffmpeg` subprocess env (`buildMinimalSubprocessEnv`) (70 tests). |
| 0.5.0 | **0.4.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Added auth-isolated bounded LRU caches + per-key Promise coalescing across `video`/`playerData`/subtitle cues/`search`/`danmaku` and short-link cache (`b23.tv`/`bili2233.cn`); surfaced `/x/player/wbi/v2` `view_points` chapters and `[startSec, endSec]` filtering in `bilibili_subtitles`; upgraded `bilibili_frames` with interval/even long-video sprite sampling and 480P→360P 100 MB fallback; added uploader `mid` to `bilibili_search` text output and optional non-sensitive `stateFile` handshake persistence (65 tests). |
| 0.4.8 | **0.4.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Raised `engines.dsh` (`>=0.1.0-0 <0.5.0-0`) and prerelease `peerDependencies` (`>=0.3.1-0`, `>=0.4.0-0`, `cordis >=4.2.2-alpha.0`, `schemastery >=3.20.2-alpha.0`); upgraded `devDependencies` & `package-lock.json` to `@deepseek-ai/*@0.4.0-alpha.1` + `cordis@~4.2.2-alpha.3` + `schemastery@~3.20.2-alpha.3`; tightened `BilibiliErrorCode` union (14 codes) with self-explanatory runtime hints, trimmed runtime `SKILL.md` to concise cross-tool strategy, documented DSH `0.3.0-rc.3+` Chat mode allowlist, and expanded drift/regression tests (60 tests). |
| 0.4.7 | **0.3.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.3.x` | Added `engines.dsh` (`>=0.1.0-0 <0.4.0-0`) & `engines.node`, precise prerelease `peerDependencies`, `HarnessError` + `[CODE]` error propagation, `BILIBILI_TLS_UNTRUSTED` diagnostic, `tsconfig.typecheck.json` covering `tests/`, `order: 2150`, `bilibili_frames` cancellation/check-order/route-fallback hardening, HTTP 412 HTML & body-read hardening, and `@types/node` 24 (59 tests). |
| 0.4.6 | **0.3.0-alpha.1** (offline verified); earlier 0.1.6–0.2.2 live-verified | Declared `host: 'independent'` on all 7 tools (verified via `setHosts` remote-host test), added `retirement` + `interpolate: false` on system prompt (verified on unload), unified all tool arg parsers (`BVID_PATTERN` + `BILIBILI_BAD_REQUEST`) and `frames.ts` errors (`BILIBILI_FRAMES_UNAVAILABLE`), upgraded `devDependencies`/`peerDependencies` and both `ci.yml`/`release.yml` to `0.3.0-alpha.1` & Node 24 (49 tests). |
| 0.4.5 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Isolated caller `AbortSignal` during coalesced WBI/bootstrap requests, cancelled bootstrap response body, added subtitle CDN `response.ok` guard, split `provider.ts` into `http.ts`/`parsers.ts`/`provider.ts`, switched `cookieFile` reads to async `readFile`, cleaned up comments/formatting & unused `tsdown` (46 tests). |
| 0.4.4 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Aligned `bilibili_video`/`bilibili_playurl` `bvid` schema descriptions; added 4 P1/P2 regression tests (44 total); fixed npm homepage (`readmeFilename`) and synchronized bilingual READMEs. |
| 0.4.3 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Real `/x/player/videoshot` sprite sheets, fixed danmaku/comment truncation, dynamic optional peer imports, 5-way concurrent danmaku + 5m cache, WBI `-352` auto-refresh, `av` & `bili2233.cn` support. |
| 0.4.1–0.4.2 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Full browser headers against risk control, hot-reloaded `cookieFile`, `ffmpegPath`/`BILI_FFMPEG`, WBI signing consistency & SSRF allowlist for short links. |
| 0.4.0 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | End-to-end multi-part support, timestamped subtitles, 480P 100 MB frame extraction guard, consolidated single `plugin-tool-bilibili` skill. |
| 0.3.0 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Added `bilibili_danmaku` (protobuf segments) and `bilibili_comments` (WBI cursor + reply threads). |
| 0.2.4 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Verified on DSH 0.2.0-rc.2 (official desktop runtime); `devDependencies` target `@deepseek-ai/*@0.2.0-rc.2`. |
| 0.2.3 | 0.1.7-rc.2, 0.1.6-alpha.2 | `bilibili_frames` declares its own `bilibili-frames` message-source kind; one build serves both. |
| 0.2.2 | 0.1.6-alpha.2 | Verified, no code change (the plugin does not use the typert codec API). |
| 0.2.0–0.2.1 | 0.1.0 – 0.1.6 | `bilibili_playurl` and `bilibili_frames` landed here. |
| 0.1.x | 0.1.0 line | `bilibili_search` / `bilibili_video` / `bilibili_subtitles` only. |

Typecheck (covering `src/` and `tests/`), build, and all 100 offline tests pass against `@deepseek-ai/*@0.4.1-alpha.1` (`cordis@4.3.1-alpha.1`, `schemastery@3.21.1-alpha.1`), and the plugin is live-verified end-to-end on DeepSeek Harness `0.4.1-alpha.1` (PTC) as well as `0.4.0-rc.1`.

## License

MIT — see [LICENSE](https://github.com/moxingovo/dsh-bilibili/blob/main/LICENSE).
