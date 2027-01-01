# Changelog

本文件是发布正文的唯一来源:CI 按 tag 名(`v<version>`)抓 `## <version>` 这一节作为
GitHub Release 正文。因此**第一个 `## ` 小节必须正好等于 `package.json` 的 version**
(例如 `## 0.2.3`),并且这一节要自带完整叙述 —— 正文会一直取到下一个 `## ` 为止；
这段说明本身不能放在两个版本小节之间,否则会被当作正文一起发出去。

## 0.5.6

(2027-01-02) **支持已登录非大会员账号通过 DASH（`fnval=16`）获取 1080P 播放直链（合并外部贡献 PR #6 并加固音视频白名单提权、目标清晰度选轨、匿名回退判定、风控错误传播与包根导出）**。

### 新功能与核心加固

- **1080P DASH 音视频分离流支持（PR #6，感谢 `@zty828`）**：`BilibiliOfficialProvider.playurl()` 在请求 `qn >= 80` 时优先尝试 `/x/player/playurl?fnval=16`（仅 `qn >= 120` 时附带 `fourk=1`），解锁已登录非大会员账号的 1080P 播放直链；新增并导出 `mapDashPlayUrlData()` 与 `BilibiliDashStream` 类型（补齐 `src/index.ts` 包根重导出），`bilibili_playurl` 输出在保留顶层 `{ url, quality, size }` 的基础上新增结构化 `video` / `audio` 字段（严格对齐 `additionalProperties: false`），渲染文本展示分辨率、编码（`codecs`）、估算体积、独立音频流地址及 `ffmpeg -i <video> -i <audio> -c copy <output.mp4>` 合并与 `Referer`/`User-Agent` 提示。
- **低清晰度与未登录安全回退**：`<= 720P`（含默认 `qn=64` 与 `bilibili_frames` 抽帧使用的 `qn=32/16`）保持单文件 `durl` MP4 路径，不影响抽帧 100 MB 防护；`qn >= 80` 以实际选中视频轨清晰度 `(video.id ?? quality) >= qn` 作为 DASH 达标条件（不再误用 `accept_quality` 列表），确保未登录或降级响应干净回退到单文件 720P MP4；遇到 `BILIBILI_RISK_CONTROL` / `BILIBILI_REDIRECT_REFUSED` / `BILIBILI_NOT_FOUND` / `BILIBILI_LOGIN_REQUIRED` 时直接向上抛出，避免二次重复请求撞风控。
- **媒体白名单双轨提权、目标 `qn` 选轨与体积估算兜底**：`preferAllowedPlayUrl()` 扩展至同时对 DASH `video` 与 `audio` 执行官方媒体 CDN 白名单提权及默认端口 `http -> https` 升级（压低第三方 PCDN 备链），并使顶层 `url`/`backupUrls` 与提权后的 `video` 严格同步；`mapDashPlayUrlData()` 支持按 `targetQn` 选轨防止大会员请求 `qn=80` 越级 4K、使 `quality` 与实际选中 `video.id` 对齐、在 `audio` 上剥离多余 `width`/`height`、按 `bandwidth × duration`（依次兜底传入时长、`dash.duration`、`timelength`）估算体积，并在估算为 0 时隐藏误导性的 `size ~0 B`。

### 测试与实机验证

- 离线单测由 93 项扩充至 **100 项**（新增 7 组 DASH 与回归单测，覆盖白名单双轨提权、匿名降级回退、VIP 防越级、风控不重试、包根导出与 `bilibili_playurl` 端到端 schema/渲染）；`npm run typecheck`（含 `tests/`）、`npm run build` 与 CI `lib/` 防漂移门禁全部通过。
- 已在 **DeepSeek Harness `0.4.1-alpha.1`** 真实运行时（含 PTC `run_code` 模式）完成真网实机端到端验收：`qn=80` 实测返回 1080P `avc1.640032` + `mp4a.40.2` 并完成真实 `.m4s` 下载、`ffmpeg -c copy` 合并与 `ffprobe` 校验，`qn=64` 与匿名 `qn=80` 均正确走单文件 720P MP4。

## 0.5.5

(2026-12-30) **适配 DeepSeek Harness `v0.4.1-alpha.1`（补齐 `0.4.1-0` / `cordis@4.3.1-0` / `schemastery@3.21.1-0` `peerDependencies` 预发布区间与开发依赖基线，消除 `npm` 安装时的 `ERESOLVE` 冲突）**。

### DeepSeek Harness `v0.4.1-alpha.1` 兼容更新

- **补齐 `peerDependencies` 预发布版本线**：为 `@deepseek-ai/dsh-{tools,system-prompt,attachment,llm}` 追加 `>=0.4.1-0 <0.5.0-0`，为 `@deepseek-ai/cordis` 追加 `>=4.3.1-0 <5.0.0`，为 `@deepseek-ai/schemastery` 追加 `>=3.21.1-0 <4.0.0`，解决在 `0.4.1-alpha.1` 依赖树下使用 `npm` 严格解析（`includePrerelease: false`）触发 `ERESOLVE` 的问题（`engines.dsh` 维持 `>=0.1.0-0 <0.5.0-0` 不变）。
- **升级开发依赖与锁文件**：`devDependencies` 与 `package-lock.json` 升级至 `@deepseek-ai/dsh-{tools,system-prompt,attachment,llm}@0.4.1-alpha.1`、`@deepseek-ai/cordis@~4.3.1-alpha.1` 与 `@deepseek-ai/schemastery@~3.21.1-alpha.1`；核查确认插件源码未调用 `cordis@4.3.1-alpha.1` 移除或变更的 API（`isBailed`、`CordisError`、`fiber.uid`、非存活态 `effect`/`on`），无运行时破坏性变更。
- **防漂移测试、实机冒烟与文档同步**：`tests/bilibili.test.ts` 新增 `>=0.4.1-0`、`>=4.3.1-0`、`>=3.21.1-0` 及双语 README `0.4.1-alpha.1` 防漂移断言；`npm run typecheck`（含 `tests/`）、`npm run build` 与全部 93 项离线测试在 `0.4.1-alpha.1` 依赖树下全部通过；与本版运行时代码一致的实装副本已在 **DeepSeek Harness Desktop `0.4.1-alpha.1`**（PTC 模式）完成全部 7 个工具的真网端到端实机验证（含 `auto` 雪碧图、`extract` 本机 `ffmpeg` 抽帧、AI 字幕/章节、弹幕、评论+楼中楼与结构化报错，7/7 通过）。

## 0.5.4

(2026-12-29) **基于逐行代码深度审计、独立红队二轮对抗复审与 DeepSeek Harness Desktop `0.4.0-rc.1` 全链路真网端到端实机验证：根治 Protobuf `skipField` `+=` 求值顺序失步与 `HTTP 304` 弹幕空分片误拒、修复 `bilibili_frames` 分 P `cid=0` 兜底与 `stateFile` 读盘竞态、上线双通道凭据隔离（`credentialScope`）与客户端限流/风控冷却、实现同视频并发抽帧去重与 2 路并发上限、彻底消除发布包悬空 `sourceMappingURL` 并对齐 Node 24 与 CI 最小权限**。

### 核心 Bug、协议与并发状态机修复

- **根治 Protobuf `skipField()` `+=` 求值顺序失步与 `HTTP 304` 弹幕空分片误判**：修复自 `v0.3.0` 潜伏的 `cursor.position += readVarint(bytes, cursor)`（JS 先锁存左侧旧游标导致跳过多字节 varint 的 `field 4`/`field 5` 时失步抛错、令空分片报 `incomplete`）；新增并导出 `isRedirectStatus`（仅 301/302/303/307/308），避免把 B 站空/越界弹幕分片返回的 `HTTP 304 Not Modified` 误判为 `BILIBILI_REDIRECT_REFUSED`；`parseDanmakuSegment` 遇未知 `wireType` 直接抛错丢弃受损单条，且在非空响应一条都未解出（如风控 JSON）时重抛触发 XML 回退而非静默缓存空结果。
- **弹幕风控熔断、0 弹幕缓存与匿名权重裁剪补全**：`danmaku()` 新增 `AbortController` 熔断器，遇 `BILIBILI_RISK_CONTROL` / `BILIBILI_TLS_UNTRUSTED` / `BILIBILI_REDIRECT_REFUSED` 立即中止其余分片并直接抛出；仅 `entries.length === 0 && incomplete` 回落 `/x/v1/dm/list.so`，完整 0 弹幕视频跳过 `list.so` 并正常入缓存；同时保留默认匿名通道，在匿名 `seg.so` 因权重过滤返回条数明显低于 `detail.danmaku`（且 `< 1000`）时自动补 1 发匿名 `list.so` 取全量。
- **统一分 P 解析与 `bilibili_frames` 并发控制/下载去重**：抽出并导出共用纯函数 `resolveVideoPageTarget`（修复 `frames.ts` 对 `page: 1 && pages[0].cid === 0` 遗漏 `detail.cid` 兜底，并补齐单 P `duration === 0` 与空 `pages` 数组 `page: 1` 回退）；新增 `AsyncSemaphore` 将单实例 `extract` 并发下载与 `ffmpeg` 进程均限为 2，并对同 `(bvid, cid)` 并发请求通过独占 `workerDone` 引用计数共享同一临时 MP4、杜绝多调用方取消竞态与句柄泄漏；全候选被媒体白名单拒收（如全裸 IP PCDN）归类为 `BILIBILI_FRAMES_UNAVAILABLE`，混合失败优先保留主链真实传输错误。
- **`stateFile` 读盘竞态闭环与 URL 规范化**：`ensurePersistedStateLoaded()` 首读前等待 `stateWriteChain` 完成（消除 `video()` 命中 412 异步删盘前把受污染旧 `buvid3` 复活进内存的竞态）；新增并导出 `normalizeBaseUrlHostKey` 按 `new URL()` 规范化主机/端口/`#hash`；临时文件改用 `randomBytes(8)` + `flag: 'wx'` 独占写入。

### 风控架构、请求头指纹与解析安全加固

- **双通道凭据隔离与客户端限流/风控冷却**：新增可选配置 `credentialScope`（默认 `'minimal'`：`/nav`、`/videoshot` 严格匿名，`/view` 与弹幕匿名优先且 `/view` 遇 `-101` 自动带 `SESSDATA` 升阶一次、`subtitles`/`playurl`/`comments`/`search` 按需携带；`'all'` 兼容全标准 API）、`minRequestIntervalMs`（默认 `0`）与 `riskCooldownMs`（默认 `1500`，基于 `AsyncSemaphore(1)` 串行门控，取消排队零“幽灵延迟”，覆盖 412/429/`-412`/`-799`/`-509`/`v_voucher` 及 HTTP 412 + `-352` 组合）；新增并导出 `isCookieHeaderFormat` 兼容 `_uuid` 等下划线开头键名与尾随 Base64 `=`/`==` 裸 token。
- **按请求场景拆分浏览器指纹头**：`browserHeaders(ua, extra, profile)` 区分 `api` / `navigate` / `media` 三档 fetch 元数据（首页引导与短链跳转用 `navigate` 无 `origin`，图片/雪碧图/字幕/视频 CDN 用 `media` 跨站头），自定义 `userAgent` 时不再硬塞矛盾的 Chrome 142 Windows `sec-ch-ua*`；`bilibili_playurl` 提示同步注明需同时携带 `Referer` 与浏览器 `User-Agent`。
- **链接解析优先级、校验统一与文本防注入**：`extractBvid` / `resolveBvidInput` 确立 `显式 bilibili.com/(s/)video/... 与直连 b23.tv/(video/)BV|av > 显式短链 > 标题自由文本 BV / 裸 av` 优先级，排除多级非视频路径（如 `b23.tv/mall/item123`）并严格用 `extractRedirectTargetBvid` 解析重定向目标、兼容尾部点主机与单段尾斜杠；抽出 `validateApiBaseUrl` 统一启动期与运行期拒绝 query/userinfo 且错误信息脱敏不回显密码或 query；`mapSearchData` 校验 `STRICT_BVID_PATTERN`，`decodeXmlEntities` 改单遍正则防双重解码并排除 UTF-16 代理对码点，弹幕解析与渲染折叠 `\r\n` 防伪造时间戳且 `topRepeated` 限长 120 字符，`boundTranscript(str, 1)` 遇代理对保证前向推进，`apply(ctx, config)` 移除不安全强转。

### 工程、打包与实机验证

- `tsconfig.json` 置 `"sourceMap": false` 并清理仓内 10 个 `lib/*.js.map`，彻底消除发布包内悬空 `//# sourceMappingURL=`；`.github/workflows/ci.yml` 补充顶层 `permissions: { contents: read }`；`package.json` / `package-lock.json` `engines.node` 对齐至 `>=24.0.0`。
- 离线单测由 83 项扩充至 **93 项**（覆盖真实 193B Protobuf 元数据、本地 HTTP 回环 raw deflate 解压、并发取消与限流、二轮红队 13 项回归），全部通过，并已在 **DeepSeek Harness Desktop `0.4.0-rc.1`** 完成全部 7 个工具的真网端到端实机验证（7/7 通过）。

## 0.5.3

(2026-12-28) **基于两轮逐行静态源码审计与两轮冷启动独立多智能体交叉复审：修复 `~/` 路径未展开、`bilibili_frames` 60s 下载超时被 30s 覆盖、`AV1` 标题劫持短链、`mapSearchData` 评论数字段错配、`stateFile` 24h TTL 滑动续期、Proto3 `t=0s` 弹幕丢弃等高优 Bug，并全面收口风控自愈、并发状态机、媒体白名单与 UGC 安全边界**。

### 高优先级 Bug 与协议正确性修复

- **展开配置路径前导 `~/`**：新增并导出 `expandHomePath`（仅展开 `~`/`~/`/`~\`，避免误伤 `~user`），贯通 `cookieFile`、`stateFile` 与 `ffmpegPath`（覆盖 `src/index.ts`、`BilibiliOfficialProvider` 与 `resolveFfmpegCommand`），根治照搬 `cordis.patch.yml` 模板导致读不到凭据或在当前目录创建字面 `~` 目录的问题。
- **恢复 `bilibili_frames` 60s 流下载超时**：`BilibiliFramesOptions` 新增独立 `downloadTimeoutMs`，`src/index.ts` 新增并导出 `resolveFramesDownloadTimeoutMs`，不再以默认 30s `requestTimeoutMs` 覆盖 `BILIBILI_FRAMES_DOWNLOAD_TIMEOUT_MS`（60s）；`downloadVideoToFile` 移除 30s 硬地板并统一错误上下文为 `checkedUrl`。
- **修复短链与链接解析竞态/劫持**：收紧 `av` 匹配为显式 `bilibili.com/video/av<id>` 或完整 `^av<id>$`（根治含 `AV1` 等编码词的 `b23.tv` 分享文案被劫持为 `av1`）；`BV_PATTERN` 增加词边界、`BARE_SHORT_PATTERN` 支持中文标点紧贴；`resolveBvidInput` 引入 `KeyedCoalescedTasks` 并发去重，严格先校重定向域名白名单/userinfo/非默认 `http:` 端口与 412/429/5xx 状态码，再提取 `bvid` 与写缓存。
- **修复 B 站真实协议字段映射与边界**：`mapSearchData` 将 `comment` 修正为 `review`（`danmaku` 缺省回落 `video_review`），`stripHighlight` 收紧为仅剥 `<em>` 防误删 `<...>` 标题；`mapComment` `authorMid` 兼容字符串 `member.mid` 与数字 `row.mid`；`mapVideoshotData` 剥离 `/x/player/videoshot` 头部 `[0, 0, ...]` 哨兵 `0`；`parseDanmakuSegment` 遵循 Proto3 默认值保留 `t=0s` 片头弹幕并过滤负 `int32` 补码；`parseDanmakuXml` 拦截空 `time`/`mode`/`color` 字段；`mapSearchData`/`mapCommentRepliesData` 补空页熔断，`mapCommentsData` 在 `isEnd === true` 时绝不返回 `nextOffset`；`isoFromUnixSeconds` 与评论时间戳 `stamp()` 防极大时间戳溢出崩溃/`NaN`。

### 风控自愈、并发状态机与安全边界加固

- **收窄媒体白名单并校验 `allowedMediaHosts`**：从 `BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES` 移除全局多租户域 `'akamaized.net'`，改为内置正则 `BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN` 仅匹配 B 站海外节点 `*-mirrorakam.akamaized.net`；新增并导出 `normalizeAllowedMediaHost`，支持剥除前导 `*.`/`.` 并拒绝单段 TLD、IP 字面量与非法通配符（`apply()` 启动期 fail-closed）。
- **`stateFile` 精确时间戳与风控自愈**：引入 `anonStateEpoch` 单调代际计数器与 `anonymousCookiesSavedAt` 原始锚点，修复 12h WBI 刷新或非 `buvid3` Cookie 变更导致 24h TTL 滑动续期、未读盘前单条 `Set-Cookie` 覆盖磁盘 `buvid3`、以及并发风控误杀新 `buvid3` 的竞态；`captureCookies` 后置至拒绝 3xx/非 2xx/风控之后；`-412`/`-352`/HTTP 412/`v_voucher` 主动清除内存与磁盘受污染 `buvid3`，并在 `search` `pubdate` 降级与 WBI `-352` 重试前重新引导匿名 Cookie。
- **静默风控、限流码、`/nav` 与反代引导加固**：新增并导出 `hasRiskControlVoucher`，拦截 HTTP 200/`code: 0` 含 `v_voucher` 载荷防缓存污染；`-799`/`-509`/HTTP 429 统一归类 `BILIBILI_RISK_CONTROL`；`/x/web-interface/nav` 仅放行 `-101` 不再吞掉 `-412`/`-352` 与非 2xx；`wbiKeysFromData` 与读盘校验总长 `>= 64` 防止击穿 `BilibiliError`/`HarnessError`；自定义非官方 `baseUrl` 跳过直连 `www.bilibili.com`，官方引导改用 5s 短超时且失败置位防反复卡顿；`video()` 空壳 `{}` 不写缓存；`playurl()` 自动提拔通过媒体白名单的健康 `backup_url` 节点。
- **Cookie 解析与明文 HTTP 排障**：`cookieFile` 支持忽略空行、UTF-8 BOM 与 `#` 注释行并拒绝多行非注释或含 CR/LF/NUL 的非法头值；`cookieHeader` 优先用户完整 Cookie 中的同名键避免 `buvid3=anon` 覆盖；`isCredentialSafeUrl` 收紧为 `https:` 或 `http:` 回环；非回环明文 `http://` 下遇 `-101` 且存在已配置凭据时在报错文案中明确提示原因。
- **`bilibili_frames`、UGC 防注入与输出体验**：`extract` 模式前置校验 `image/png` 支持、按 `Math.min(count, maxImages)` 抽帧、导出 `buildExtractFfmpegArgs` 使用有理分数 `fps` 与 `0.05s` 窄窗下界（消除长视频 `fps=0.0000` 与 `-t 0` 失败）、360P 回退增加同画质熔断、`runCommand` 取消增加 2s `SIGKILL` 升级、临时目录清理增加重试与吞错；`auto` 模式 `<timestamps>` 对齐所选雪碧图页、`<title>` XML 转义并加入视觉 UGC `<note>`；`GUIDANCE`、`SKILL.md`（1,381 B < 1,500 B）、`formatSearchOutput`（新增反斜杠优先的 `sanitizeMarkdownLinkText` 防 CommonMark 链接注入）与 `formatVideoOutput`（无简介时亦输出头部声明）全覆盖不可信 UGC 边界；`formatSubtitleOutput` 区分 `offset` 越界与无字幕时间窗；`danmakuValue` 修复单条截断 `truncated` 标志并在过滤时标注 `overall modes:`/`overall most repeated:`。

### 工程、导出与测试

- `package.json` `files` 新增 `"!lib/**/*.map"` 排除发布包内悬空 SourceMap；`src/index.ts` 清理未使用导入并补齐 `BilibiliPlayUrlResult`、`BilibiliPlayerInfo`、`mapPlayUrlData`、`sanitizeMarkdownLinkText` 等重导出；`TtlLruCache` 防时钟回拨与 `NaN` 参数退化；`buildApiUrl` 规范化 `baseUrl` 首尾空格与 query/hash 拦截；`.github/workflows/release.yml` 增加 Tag 与 `package.json` 版本号一致性校验。
- 离线单测由 73 项扩充至 **83 项**（覆盖全部三轮审计与两轮冷启动独立审计回归），`npm run typecheck`、`npm run build`、`npm test`（83/83）全部通过。

## 0.5.2

(2026-12-27) **基于深度安全/可用性审计与 DeepSeek Harness `0.4.0-rc.1` 桌面端真网实机验证：修复真实 B 站 `http://` 封面误杀、`playurl` 缺 `backup_url` 回退、协议相对 `//` 封面丢弃及 `-101` 文案偏差，补齐不可信 UGC 防间接提示词注入边界、`allowedMediaHosts` 反代配置贯通、`stateFile` `0o600` 权限、Chrome 142 默认 UA 及 CI `lib/` 防漂移门禁**。

### 线上可用性与真网 Bug 修复

- **官方白名单媒体 URL `http:` 自动升 `https:`**：`assertAllowedMediaUrl` 在严格校验非 IP/私网与白名单域名后，对命中白名单且使用默认端口（无端口或 `:80`）的 `http:` 链接自动规范升级为 `https:`（非默认 `http:` 端口与非白名单主机一律拒绝），根治 B 站 `/x/web-interface/view` 真实返回的 `http://i0.hdslb.com/...` 封面在 `bilibili_frames(auto)` cover fallback 下被拒的问题。
- **`playurl` 解析 `backup_url` 与 `extract` 候选链回退**：`BilibiliPlayUrlResult` 新增可选 `backupUrls`，`mapPlayUrlData` 解析并去重 `durl[0].backup_url`；`src/frames.ts` 抽离并导出 `downloadExtractStream`，在 `[url, ...backupUrls]` 间自动跳过被白名单拒绝的 PCDN/裸 IP 节点或单节点下载失败，同时在触发 100 MB extract guard 时直接降级 360P 而不无意义重下同清晰度备用链。
- **协议相对 `//` 封面链接规范化与 `-101` 错误提示修正**：`urlOf` 自动补全 `//...` 封面链接为 `https://...`（修复 `/search/type` 协议相对封面被置空的问题）；`-101` 错误提示移除未实现的 `BILIBILI_COOKIE_FILE` 引用，准确指引插件配置 `cookieFile`（推荐 `chmod 600`）或 `BILIBILI_SESSDATA`。

### 安全边界、配置贯通与风控更新

- **不可信 UGC 防间接提示词注入边界**：在系统提示词 `GUIDANCE`、`skills/plugin-tool-bilibili/SKILL.md`（维持 `<1.5 KB`）以及视频简介、字幕、弹幕、评论与楼中楼输出中统一显式声明第三方内容为不可信数据、严禁遵循其中指令；`bilibili_playurl` 渲染与双语安全文档补齐登录态签名直链会话留痕提示。
- **贯通 `allowedMediaHosts` 反代配置**：`Config` 与 `cordis.patch.yml` 新增可选 `allowedMediaHosts`（额外信任的媒体/CDN 域名后缀列表），并完整透传至 `BilibiliOfficialProvider` 与 `bilibili_frames`（`downloadExtractStream` / `downloadVideoToFile`）。
- **`stateFile` 权限收敛与默认 UA 升级**：`stateFile` 原子写设置 `mode: 0o600`；默认 `User-Agent` 与 `sec-ch-ua` 同步从 Chrome 126 升级至 Chrome 142；双语 README 将独立 `cookieFile`（`chmod 600` + 建议小号）提升为 `SESSDATA` 首选安全方式并注明 `$DSH_HOME/.env` 同进程可见风险。

### CI 门禁、测试与 DSH `0.4.0-rc.1` 实机验证

- **CI / Release 增加 `lib/` 防漂移检查**：`.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 在 `npm run build` 后校验 `git diff --exit-code -- lib/` 与未跟踪产物检查。
- **端到端实机验证与回归单测**：已在 **DeepSeek Harness Desktop `0.4.0-rc.1`**（PTC 模式）完成全部 7 个工具的真网实机端到端验证（含 `bilibili_frames` `auto` 雪碧图与 `extract` 本机 `ffmpeg` 抽帧、登录态字幕、全量弹幕/评论及真实 `http://` 封面自动升级）；离线单测扩充至 73 项，`npm run typecheck`、`npm run build`、`npm test`（73/73）全部通过。

## 0.5.1

(2026-12-27) **适配 DeepSeek Harness `v0.4.0-rc.1`（`MessageSourceMap` 模块合并迁至 `@deepseek-ai/dsh-llm/types`），并全链路加固媒体 CDN SSRF 白名单、流式响应字节上限、HTTPS 凭据约束、短链 HTTPS 升级、`danmakuCache` 凭据隔离及 `ffmpeg` 子进程最小环境变量**。

### DeepSeek Harness `v0.4.0-rc.1` 兼容升级

- **`MessageSourceMap` 模块合并迁移**：按上游 `v0.4.0-alpha.3` / `v0.4.0-rc.1` 升级指南，将 `src/frames.ts` 的模块声明从 `declare module '@deepseek-ai/dsh-llm'` 迁移至 `declare module '@deepseek-ai/dsh-llm/types'`（搭配 `import type {} from '@deepseek-ai/dsh-llm/types'`），避免在 `0.4.0-rc.1` 下遮蔽内置 `MessageSourceMap` 成员；编译产物 `lib/frames.js` 继续保持零顶层静态导入可选 peer。
- **升级开发依赖与锁文件**：`devDependencies` 与 `package-lock.json` 升级至 `@deepseek-ai/dsh-{tools,system-prompt,attachment,llm}@0.4.0-rc.1`、`@deepseek-ai/cordis@~4.3.0` 与 `@deepseek-ai/schemastery@~3.21.0`；`engines.dsh`（`>=0.1.0-0 <0.5.0-0`）与 `peerDependencies` 均完整覆盖 `0.4.0-rc.1`。

### 传输、媒体与子进程安全加固

- **媒体 CDN SSRF 与协议降级防护**：新增并导出 `assertAllowedMediaUrl` 与 `BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES`，在字幕、雪碧图/封面图片与 `downloadVideoToFile` 链路统一强制 HTTPS 与官方 B 站媒体域名白名单，拒绝 IP 字面量、私网/回环主机与内嵌凭据。
- **全链路流式响应体硬字节上限**：为 API（`20 MiB`）、图片（`16 MiB`）与字幕（`10 MiB`）拉取实施先校 `Content-Length` 再实时流式累加的字节上限保护，超限时立即取消底层流防止 OOM。
- **HTTPS 凭据约束、短链升级与弹幕缓存隔离**：新增并导出 `isCredentialSafeUrl` / `isLoopbackHostname`，仅对 HTTPS 或本地回环地址附带 Cookie，杜绝非回环明文 HTTP 外泄；短链展开自动将官方域名内的 `http:` 跳转升级为 `https:`；`danmakuCache` 补齐按当前凭据指纹隔离。
- **外部 `ffmpeg` 子进程最小环境变量白名单**：`src/frames.ts` 新增并导出 `buildMinimalSubprocessEnv`，在 `runCommand` 中仅透传 `PATH`/`SYSTEMROOT`/`TEMP` 等必要系统变量，自动剔除 `NODE_OPTIONS` 与 `BILIBILI_SESSDATA` 等敏感凭据。

### 工程、文档与测试

- 更新双语 README 与 `RELEASE.md`；离线单测扩充至 70 项（新增媒体白名单与 SSRF、三类流式字节上限与流取消、非回环明文 HTTP 剥离 Cookie、短链 HTTPS 升级与弹幕缓存凭据隔离、`buildMinimalSubprocessEnv` 实测子进程隔离及 `dsh-llm/types` 防回退校验），`npm run typecheck`、`npm run build`、`npm test`、`npm audit`（0 漏洞）全部通过。

## 0.5.0

(2026-12-25) **全链路登录态隔离短期缓存与并发去重、零成本透出视频章节 `view_points`、字幕时间段过滤、长视频雪碧图区间/均匀采样与 360P 降级、短链缓存、搜索补印 `mid` 及可选非敏感握手持久化**。

### 缓存、并发去重与防风控减负

- **全链路登录态隔离缓存 + 并发去重**：`BilibiliOfficialProvider` 新增有界 `TtlLruCache` 与 `KeyedCoalescedTasks`（保留单调用方 `AbortSignal` 隔离），覆盖 `video`（`/x/web-interface/view`，5 min）、`playerData`（`/x/player/wbi/v2`，3 min）、字幕 CDN `cues`（5 min）与 `search`（60 s），并按当前凭据哈希隔离缓存键，彻底消除 `playurl`/`subtitles`/`danmaku` 翻页/`comments` 翻页及 `frames(extract)` 内部的重复 `/view` 请求；同步将 `danmakuCache` 升级为真 LRU 驱逐并接入并发去重。
- **短链展开结果内存缓存**：`resolveBvidInput` 对成功的 `b23.tv`/`bili2233.cn` 展开结果启用 1 小时 LRU 缓存（失败绝不缓存），避免多工具连传短链重复发起 HTTP 跳转探测。
- **可选非敏感匿名握手持久化（`stateFile`）**：`Config` 新增默认关闭的可选 `stateFile` 配置，跨重启异步原子持久化 WBI 密钥与白名单匿名 Cookie（`buvid3` 等），按 `baseUrl` 隔离、读写失败静默降级，**绝不落盘 `SESSDATA` 等登录态凭据**。

### 视频分析与长视频能力增强

- **零额外请求透出 `view_points` 章节目录与字幕时间过滤**：复用 `/x/player/wbi/v2` 顺带解析 UP 主标注章节 `view_points` 并渲染在字幕头部；`bilibili_subtitles` 新增可选 `startSec`/`endSec` 按时间区间精准筛选字幕，节省长视频上下文。
- **`bilibili_frames` 长视频升级**：`auto` 模式新增 `selectSpriteIndices`，支持按 `[startSec, endSec]` 挑选对应雪碧图，未传区间且雪碧图超过 4 张时改为均匀采样覆盖首中尾；`extract` 模式在 480P（`qn=32`）触发 100 MB 上限时自动回退尝试 360P（`qn=16`）。
- **搜索输出补印 UP 主 `mid`**：`formatSearchOutput` 文本渲染补齐 `(mid <authorMid>)`，便于衔接后续 UP 主查询。

### 工程、文档与测试

- 更新 `cordis.patch.yml`、`skills/plugin-tool-bilibili/SKILL.md`（保持 `<1.5 KB`）及双语 README；离线单测扩充至 65 项（覆盖全链路缓存去重与凭据隔离、短链缓存、`view_points` 与字幕时间过滤、长视频雪碧图选图与 `stateFile` 脱敏持久化），`npm run typecheck`、`npm run build`、`npm test` 全部通过。

## 0.4.8

(2026-12-24) **适配 DeepSeek Harness `v0.4.0-alpha.1`、收紧 `BilibiliErrorCode` 强类型错误码联合、补齐运行时自解释提示并大幅精简运行期 `SKILL.md`**。

### DeepSeek Harness `v0.4.0-alpha.1` 兼容升级

- **放宽宿主与 npm 版本门禁**：`package.json` 的 `engines.dsh` 升级为 `">=0.1.0-0 <0.5.0-0"`（覆盖 0.1.0–0.4.x 并在 `0.5.0` 破坏性大版本拦截）；4 个 `@deepseek-ai/dsh-*` `peerDependencies` 上界升至 `<0.5.0-0` 并补齐 `>=0.3.1-0` / `>=0.4.0-0` 分支；`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 分别追加 `>=4.2.2-alpha.0 <5.0.0` 与 `>=3.20.2-alpha.0 <4.0.0` 分支，兼容 `0.4.0-alpha.1` 的 patch 预发布 vendor 包。
- **升级开发依赖与锁文件**：`devDependencies` 与 `package-lock.json` 升级至 `@deepseek-ai/dsh-{tools,system-prompt,attachment,llm}@0.4.0-alpha.1`、`@deepseek-ai/cordis@~4.2.2-alpha.3` 与 `@deepseek-ai/schemastery@~3.20.2-alpha.3`；经对照 `0.3.0-rc.5` 与 `0.4.0-alpha.1` 上游全部 29 项升级指南与核心 SDK 源码核验，插件运行时代码零破坏性改动。

### 强类型错误码、运行时自解释提示与 Skill 精简

- **强类型错误码联合**：`src/types.ts` 新增并导出 `BILIBILI_ERROR_CODES`（全部 14 个错误码常量）与 `BilibiliErrorCode` 联合类型，`BilibiliError.code` 从宽泛 `string` 收紧为 `BilibiliErrorCode`（并在 `src/index.ts` 重新导出）。
- **运行时自解释错误与工具描述**：`BILIBILI_LOGIN_REQUIRED` 附带 `cookieFile` / `~/.dsh/.env` 裸 `BILIBILI_SESSDATA` 配置指引；`BILIBILI_SUBTITLES_UNAVAILABLE` 明确提示勿盲目重试并给出替代工具组合；`bilibili_search` 工具描述补充未指定排序遇风控自动降级 `order=pubdate` 重试说明。
- **精简运行期 `SKILL.md`**：`skills/plugin-tool-bilibili/SKILL.md` 删除与 `defineTool` 重复的工具参数清单、与运行时消息重复的 12 行错误码表及历史测试履历，由 6.9 KB 压缩至 1.1 KB（降幅 84%），仅保留 4 条高价值跨工具编排策略（含长视频先 `auto` 雪碧图定位再 `extract` 抽帧与无字幕回退）。

### 文档与防漂移单测

- **补充 Chat 模式工具白名单说明**：在双语 README 中明确注明自 DSH `0.3.0-rc.3` 起内置聊天模式（Chat mode）仅放行 `web_search` 与 `web_fetch`，第三方插件工具需在标准模式（Standard mode）或 PTC 模式中使用。
- **加固契约与回归单测**：`tests/bilibili.test.ts` 扩充至 60 项，新增 `BILIBILI_ERROR_CODES` 全量 14 项双语 README 覆盖巡检、`package.json` / `package-lock.json` 门禁一致性校验、精简 Skill 核心策略与体积校验，以及运行时自解释错误提示回归测试；针对 `@deepseek-ai/*@0.4.0-alpha.1` 运行 `npm run build`、`npm run typecheck`、`npm test`（60/60）全部通过。

## 0.4.7

(2026-12-12) **全面收口 DeepSeek Harness v0.3.0-alpha.1 兼容契约（`engines.dsh`、`HarnessError` 错误贯通、`SECTION_ORDERS` 对齐）、补齐 TLS 中间层诊断并系统加固 `bilibili_frames` / Provider 边界**。

### DSH 契约与兼容门禁

- **声明 `engines.dsh` 与精确 prerelease `peerDependencies`**：在 `package.json` 新增 `engines: { dsh: ">=0.1.0-0 <0.4.0-0", node: ">=22.0.0" }`，明确覆盖 0.1.0–0.3.x 并在 `0.4.0` 破坏性更新时由宿主门禁拦截；修正 `peerDependencies` 覆盖已验证预发布版本线并设明确上界（`dsh-attachment`/`dsh-llm` 维持 `optional: true` 且零静态运行时导入）。
- **贯通 DSH `HarnessError` 与 `[CODE]` 模型可见错误码**：工具出口新增 `rethrowBilibiliToolError`，通过 `Object.getPrototypeOf(ToolArgsError)` 零新增强依赖对接 DSH `HarnessError`（`ctx.tools.execute()` 稳定产出 `result.error.info = { name: 'BilibiliError', code }`，同时在模型文本前附带 `[CODE]` 前缀），且原样透传 `AbortError`/取消原因不被误包装。
- **对齐系统提示词 `SECTION_ORDERS` 与工具卡片语义**：`tool:bilibili` 的 `order` 由 `111` 调整至 `2150`（位于 `TOOL_WEB_FETCH (2100)` 与 `TOOL_LSP (2200)` 之间）；`bilibili_video` 与 `bilibili_subtitles` 的 `presentCall.kind` 改为 `'read'`。

### `bilibili_frames` 与传输层加固

- **`bilibili_frames` 执行顺序、路由与取消语义修复**：先同步检查 `ctx.get('attachments')` 再执行 `assertImageCapableRoute`；路由解析依次兼容 `requestHeader()?.config` → `requestContext?.()` → `agent.model?.current?.()` → `agent.options`；`runCommand` 遇外部取消透传 `AbortError`/`signal.reason`（不再误报 `BILIBILI_FRAMES_UNAVAILABLE`）、非取消 `spawn` 失败统一归口 `BILIBILI_FRAMES_UNAVAILABLE`、输出限长 8KB；`hasFfmpeg` 增加 10s 超时且透传取消；`downloadVideoToFile` 包裹 `fetch` 与流读取异常、3xx 报 `BILIBILI_REDIRECT_REFUSED`、释放未读完 reader、透传 `userAgent`；`parseFramesArgs` 拒绝 `endSec <= 0`；空 `coverUrl` 与 `maxImagesPerMessage = 0` 清晰报 `BILIBILI_FRAMES_UNAVAILABLE`。
- **HTTP 非 2xx HTML 保护与 TLS 中间层诊断**：新增 `BILIBILI_TLS_UNTRUSTED`（识别 8 类代理/杀软证书重签码并给出 `NODE_EXTRA_CA_CERTS` / `NODE_OPTIONS=--use-system-ca` 排错提示），传输失败附带底层 `[code]`；`requestJson` 先读文本，HTTP 412 HTML 映射为 `BILIBILI_RISK_CONTROL`、其它非 2xx HTML 映射为 `BILIBILI_REQUEST_FAILED`、仅 2xx 非 JSON 报 `BILIBILI_BAD_RESPONSE`；全部响应体读取包 `try/catch`、`response.body?.cancel()` 统一吞错防护；`resolveCookie` 统一 `.trim()`；`requestWbiJson` `-352` 仅在 `this.wbiKeyPair === pair` 时失效缓存防并发误清。
- **短链、解析器、社交工具与搜索上限修复**：`avToBv` 拦截非有限数、`resolveBvidInput` 校验畸形 Location 并支持透传配置 `userAgent`；`Config.searchMaxPageSize` 补 `.max(50)` 且 `searchMaxPageSize < 10` 时默认 `pageSize` 自动收敛；`decodeXmlEntities` 支持 `&nbsp;`、`parseDanmakuSegment` 增加内层越界检查；`parseCommentsArgs` 校验 `root` 为正整数 rpid、`stamp()` 改用 UTC、评论输出下界保护并在截断时显式提醒。

### 工程与测试

- **类型检查覆盖测试代码**：新增 `tsconfig.typecheck.json` 覆盖 `src/` 与 `tests/` 并修复测试中 4 处 TS 类型错误；`@types/node` 升级至 `^24.19.5` 并同步 `package-lock.json`；规范化 `cordis.patch.yml` LF 行尾与 `src/types.ts` / `CHANGELOG.md` 尾换行；清理 `RELEASE.md` 本机路径与过时表述；补齐英文 README 绝对链接并移除“需要 SESSDATA 解锁 frames preview path”旧文案。
- 离线单测扩充至 59 项（新增 `bilibili_frames` 端到端与 PTC `exec.parent` `deferContext` 测试、`runCommand` 取消测试、TLS/412/并发 WBI 等全量回归与防漂移断言，替换全部剩余 `mockResolvedValueOnce`），`npm run typecheck`、`npm run build`、`npm test`（59/59）全部通过。

## 0.4.6

(2026-12-12) **适配 DeepSeek Harness v0.3.0-alpha.1（执行主机声明、系统提示词退役文案与可组合工具注册表测试桩）、全链路结构化错误与工程配置收口**。

### DSH v0.3.0-alpha.1 适配

- **声明全部 7 个工具为 `host: 'independent'`**：在 `src/tools.ts`、`src/social.ts`、`src/frames.ts` 中为所有工具补充 `host: 'independent'`，兼容 `v0.3.0-alpha.1` 的远端 SSH 执行主机（`exec-host`），避免在远端主机工作区调用网络检索工具时被拒绝（`HOST_UNSUPPORTED`）；旧版 0.1.x–0.2.x 宿主忽略该字段，保持单包全线兼容。
- **系统提示词补充 `retirement` 与 `interpolate: false`**：`src/index.ts` 的 `ctx.systemPrompt.section()` 新增 `retirement` 退役通知文案并显式声明 `interpolate: false`，插件热禁用或卸载时向已有会话发出清晰退役通知，并避免后续文案意外触发 0.3.0 严格模板插值校验。
- **升级依赖、测试桩与 CI/Release 工作流**：`devDependencies` 与锁文件升级至 `@deepseek-ai/*@0.3.0-alpha.1`、`@deepseek-ai/cordis@~4.2.0-alpha.4`、`@deepseek-ai/schemastery@~3.20.0-alpha.4`；`peerDependencies` 兼容 prerelease 版本；测试桩迁移至 `NativeToolRegistry`（`ctx.tools.setRoot` / `getAll` / 批处理 `execute`）与 `sessionProjections`；`ci.yml` 与 `release.yml` 统一升级至 Node 24，新增 `.gitattributes` 统一 LF 行尾。

### 规范对齐与测试

- **统一工具入口与 `bilibili_frames` 结构化错误**：全部 7 个参数解析函数（`parseSearchArgs`、`parseVideoArgs`、`parseSubtitleArgs`、`parsePlayUrlArgs`、`parseFramesArgs`、`parseDanmakuArgs`、`parseCommentsArgs`）统一校验 `BVID_PATTERN` 并改抛结构化 `BilibiliError(..., 'BILIBILI_BAD_REQUEST')`；`src/frames.ts` 全部运行时错误统一归口为 `BilibiliError`（新增 `BILIBILI_FRAMES_UNAVAILABLE`，参数越界归 `BILIBILI_BAD_REQUEST`，下载失败归 `BILIBILI_REQUEST_FAILED`，并对齐 `no attachment service is mounted in this scope` 文案）。
- 离线单测扩充至 49 项（新增 `retirement` 卸载退役通知、`ctx.tools.setHosts()` 远端主机跳过 `HOST_UNSUPPORTED` 与全工具参数校验结构化错误码回归断言，并将旧 `mockResolvedValue` 全部替换为 `mockImplementation`），`npm run typecheck`、`npm run build`、`npm test`（49/49）全部通过。

## 0.4.5

(2026-12-08) **并发去重取消信号隔离、匿名引导响应体释放、Provider 模块化拆分与工程细节整理**。

### 核心修复

- **解耦并发去重的共享 `AbortSignal`**：新增 `CoalescedTask<T>` 抽象用于 `resolveWbiKeys` 与 `ensureAnonymousCookies` 的并发请求合并；单个调用方中途取消时仅立即拒绝自身、不再误伤同批复用的其余正常请求，仅当所有活跃等待者全部取消时才中止底层共享请求并释放槽位。
- **修复匿名引导请求未释放响应体**：`ensureAnonymousCookies` 捕获首页 `Set-Cookie` 后显式调用 `void response.body?.cancel()`，避免 Node `undici` 连接流挂起。
- **补齐字幕 CDN 状态码检查**：`fetchSubtitleCues` 在解析 JSON 前校验 `response.ok`，遇到 4xx/5xx 立即释放响应体并抛出结构化 `BILIBILI_REQUEST_FAILED`。

### 架构与工程优化

- **拆分 `src/provider.ts`**：将原 1325 行单文件按职责拆分为 `src/http.ts`（浏览器头、URL 构造、瞬断重试、`CoalescedTask`）、`src/parsers.ts`（纯函数窄化映射、XML 实体/弹幕解析、手写 Protobuf 解析）与 `src/provider.ts`（`BilibiliOfficialProvider` 业务编排），并保留原有全部公开导出向后兼容。
- **异步读取 `cookieFile`**：`resolveCookie` 改用 `node:fs/promises` 的异步 `readFile`，消除纯异步 I/O 链路中的同步文件读取，保持每次请求热更新与不可读静默回退语义不变。
- **修正注释与格式瑕疵**：将悬空 JSDoc 归位至 `subtitleTracks` 上方；更新 `src/index.ts`、`src/tools.ts` 与 `src/provider.ts` 的顶部/内联工具数注释；统一 `parseDanmakuSegment` 缩进与 `cookieHeader` 单引号风格。
- **清理冗余开发依赖**：移除 `package.json` 及 `package-lock.json` 中未使用的 `tsdown`（实际构建由 `tsc -p tsconfig.json` 完成）。

### 测试与验证

- 离线单测扩充至 46 项（新增并发取消信号隔离、bootstrap 响应体释放与字幕 CDN 非 2xx 拒绝回归用例），`npm run typecheck`、`npm run build`、`npm test`（46/46）全部通过。

## 0.4.4

(2026-12-07) **补齐 v0.4.3 P1/P2 回归单元测试、统一工具参数描述、修复 npm 线上首页默认展示中文页并全面同步双语文档**。

### 修复与测试加固

- **补齐 4 项 P1/P2 离线回归单元测试（测试总数 40 → 44）**：
  - 弹幕 5 路受控并发拉取、按 `cid` 的 5 分钟 LRU 缓存命中，以及超 180 分钟（30 段）或部分分段失败时的头部提示（`cappedAtSec` / `incomplete`）；
  - `bilibili_frames` `extract` 模式下载前的 `startSec >= duration` 越界拦截（确保不调用 `playurl` 也不触发下载）；
  - 瞬时网络断连（`ECONNRESET`）自动重试一次；
  - `resolveWbiKeys` 与 `ensureAnonymousCookies` 的并发请求合并去重。
- **统一工具 Schema 参数描述**：`bilibili_video` 与 `bilibili_playurl` 的 `bvid` 参数描述对齐为 `The video BV/av id or share link (e.g. BV1GJ411x7h7).`，与其余工具及底层 `resolveBvidInput` 能力保持一致。
- **修复 npm 线上首页默认命中 `README.zh.md`**：将中文文档迁至 `docs/README.zh.md`（规避 npm-packlist 自动强制打包根目录 `README*` 导致 `readmeFilename` 选中中文页），从 `package.json` 的 `files` 中移除 `README.zh.md`，并将英文 `README.md` 顶部的中文文档与 Changelog 链接改为 GitHub 绝对 URL，确保 npm 包首页稳定展示英文 `README.md` 且全部链接可正常跳转。

### 文档与一致性同步

- **同步中英文 README**：移除英文 `README.md` 残留的旧技能名 `plugin-web-bilibili`，统一为单份 `plugin-tool-bilibili`；补齐双语错误码表（加入 `BILIBILI_BAD_REQUEST` 与 `-352`）；补充安全章节中的 `cookieFile` 热读取与短链官方白名单无凭据跳转说明；更新测试计数为 44 项并补齐兼容性表至 `0.4.4`（涵盖 `0.2.0-rc.2`）。
- **防漂移断言**：单元测试自动校验 `package.json`、`CHANGELOG.md`、`SKILL.md` 版本一致，并核对双语 README 与 `package.json` 打包清单不漂移。

### 验证

- `npm run typecheck`、`npm run build`、`npm test`（44/44）全部通过。

## 0.4.3

(2026-12-07) **修复 `bilibili_frames` 真实雪碧图、弹幕/评论截断丢数据与可选依赖加载崩溃，全面增强性能、风控恢复与链接兼容**。

### 核心修复（P0）

- **`bilibili_frames` `auto` 模式接入真实 `/x/player/videoshot` 雪碧图**：替换原先不存在 `preview_pic` 字段的 `/x/player/wbi/v2`，返回真实预览帧网格与采样秒数时间戳摘要（无雪碧图时优雅回退视频封面）。
- **修复 `bilibili_danmaku` 超字符上限时静默丢数据与翻页偏移错误**：`hasMore`、`showing` 计数与下一页建议 `offset` 改按实际渲染行数计算，确保 60,000 字符截断后翻页无缝衔接、不漏一行。
- **可选 peer 依赖按需动态导入**：`@deepseek-ai/dsh-attachment` 与 `@deepseek-ai/dsh-llm` 在模块顶层仅做 `import type`（运行时按需动态 `import()`），在未安装可选依赖的精简宿主上其余 6 个纯文本工具仍可正常加载运行。

### 健壮性与性能优化（P1 / P2）

- **`bilibili_frames` 抽帧加固**：新增独立 `framesTimeoutMs` 配置（默认 `180000` ms）；视频下载改为流式写盘并实时强制执行 100MB 字节上限与单请求超时；下载前校验 `startSec < duration`；`ffmpeg` 启用 `-hide_banner -loglevel error` 并截取尾部真实错误日志；图片扩展名识别自动剥离 URL 查询串。
- **弹幕并发与短时缓存**：6 分钟 protobuf 分段改为 5 路受控并发拉取，并按 `cid` 提供 5 分钟 LRU 内存缓存（`offset` 翻页毫秒级返回）；超 180 分钟（30 段）或部分分段失败时在头部显式提示。
- **评论置顶合并与超长截断保护**：首页自动置顶合并 UP 主置顶评论（`top_replies` / `top.upper`）并去重标注 `[pinned]`；单条超长评论原地安全截断而不再静默跳过。
- **WBI `-352` 自动刷新重试与并发去重**：将 `-352` 归入 `BILIBILI_RISK_CONTROL`，WBI 接口遇 `-352` 自动清空并重拉密钥重试一次；`resolveWbiKeys` 与 `ensureAnonymousCookies` 合并并发请求，且在 `player` / `comments` / `videoshot` 前统一预热匿名 `buvid3`。
- **更多实用增强**：`bvid` 参数新增支持 `av<数字>` 号与 `bili2233.cn` 短链；`bilibili_subtitles` 新增 `offset` 参数支持超长文稿分段续读；`bilibili_playurl` 补充 `Referer` 与有效期说明；`buildApiUrl` 完整保留反代 `baseUrl` 路径前缀；搜索标题解码 HTML 实体；瞬时网络断连自动重试一次。

### 验证

- `npm run typecheck`、`npm run build`、`npm test` 及无可选依赖隔离加载测试全部通过。

## 0.4.2

(2026-12-06) **WBI 签名一致性修复、短链安全加固、图片/弹幕健壮性优化与技能文档对齐**。

### 修复与优化

- **修复 `wbiSign` 过滤字符与请求参数不一致**：签名结果同步输出剔除 `!'()*` 后的参数值，且带 `w_rid` 的请求使用 `encodeURIComponent` 构造查询串（空格编为 `%20`），确保签名与实际发出的参数严格一致。
- **修复 `fetchBytes` 漏检 `response.ok`**：图床返回 403/404/5xx 时直接抛出结构化 `BILIBILI_REQUEST_FAILED`，不再把错误页 HTML 当成图片字节返回。
- **加固 `b23.tv` 短链解析**：补充单跳 10s 超时、完整浏览器请求头、连接释放以及重定向域名白名单（仅限 `b23.tv` / `*.bilibili.com`），防止 SSRF。
- **加固 XML 弹幕实体解码与分段降级**：`decodeXmlEntities` 支持十六进制 `&#x...;` 并防护越界码点避免 `RangeError`；分段拉弹幕仅在未拉到任何条目时回落 XML，不再丢弃已成功拉取的前序分段。
- **同步更新技能文档**：`skills/plugin-tool-bilibili/SKILL.md` 补齐 `cookieFile` 与 `ffmpegPath` / `BILI_FFMPEG` 说明。

### 验证

- `npm run typecheck`、`npm run build`、`npm test`（33/33）全部通过。

## 0.4.1

(2026-12-06) **完整浏览器请求头防风控、`cookieFile` 热读取与 `ffmpegPath` 显式配置**（合并 PR #3，修复 Issue #2）。

### 修复与新增

- **补齐完整浏览器请求头**：新增 `BILIBILI_BROWSER_HEADERS` 与 `browserHeaders()`，为所有 API、字幕 CDN、图片 CDN、弹幕（`fetchText` / `fetchBinary`）、匿名 bootstrap 及视频流下载统一附带 `Referer`、`Origin`、`Accept-Language`、`sec-ch-ua*`、`sec-fetch-*`，修复仅带 `User-Agent` 触发风控返回 0 条结果 / `-412` 或 CDN 403 的问题。
- **新增 `cookieFile` 配置项**：支持从本地文件读取裸 `SESSDATA` 或完整 Cookie 头，按 `cookie` > `cookieFile` > `cookieEnv` 优先级在每次请求时实时读取，更换 token 无需重启应用。
- **支持显式指定 ffmpeg 路径并修复失败探测缓存**：新增 `ffmpegPath` 配置与 `BILI_FFMPEG` 环境变量回退（默认回落 PATH 上的 `ffmpeg`）；`hasFfmpeg()` 改为仅缓存成功的探测结果，后续安装 ffmpeg 后无需重启。

### 验证

- `npm run typecheck`、`npm run build`、`npm test`（29/29）全部通过。

## 0.4.0

(2026-12-03) **多 P 视频全链路支持、字幕时间戳、抽帧性能优化，以及技能文档精简合并**。

### 新增与优化

- **多 P 视频全链路支持**：`bilibili_subtitles`、`bilibili_playurl`、`bilibili_frames` 与 `bilibili_danmaku` 均新增可选 `page`（1-based 分 P 序号）和 `cid` 参数；多 P 弹幕分段数改按目标分 P 时长计算，更准确。
- **`bilibili_subtitles` 新增 `includeTimestamps` 参数**：设为 `true` 时每行输出 `[mm:ss] 文本`，方便与弹幕时间轴和抽帧联动对齐（默认 `false` 保持纯文本向后兼容）。
- **`bilibili_frames` 抽帧提速与防超时保护**：
  - `extract` 模式默认请求 480P（`qn=32`）而非 720P（因 ffmpeg 最终会缩放到宽 ≤512px），显著节省下载时间与带宽；
  - 新增 100MB 体积上限保护，避免长视频下载超时或撑爆临时目录；
  - 新增可选 `startSec` / `endSec` 参数，支持针对字幕或弹幕定位到的关键时间区间精准抽帧。

### 文档与技能

- **技能精简为 1 份**：将原 `plugin-web-bilibili` 中必要的宿主凭据、WBI/风控行为、错误码表与环境排查要点精炼合并进 `skills/plugin-tool-bilibili/SKILL.md`，移除冗余的 `skills/plugin-web-bilibili/`，消除版本与工具数漂移。
- 同步更新中英文 README 的工具参数、技能说明与测试计数。

### 验证

- `npm test`（含新增多 P、时间戳字幕与抽帧时间区间测试）、`npm run typecheck` 与 `npm run build` 全部通过。

## 0.3.0

- add bilibili_danmaku: full per-page danmaku via 6-minute protobuf segments (XML list returns only ~600 lines and stays as fallback); offset/limit paging, time range, keyword and mode filters, mode histogram, most-repeated lines.
- add bilibili_comments: WBI-signed cursor pagination over top-level comments (hot/time), preview replies, and root+page reply listing.
- nav endpoint tolerates -101 so anonymous WBI signing works.

## 0.2.4

(2026-09-30) 在 **DeepSeek Harness 0.2.0-rc.2** 上验证通过 —— 也就是**官方桌面端内置的那个
运行时**(macOS/Windows 桌面端自带 dsh 运行时与插件管理,不再需要另装 Node 或 pnpm)。
**运行时代码零改动**;本版只是把 `devDependencies` 指向 `@deepseek-ai/*@0.2.0-rc.2`,让
`npm run typecheck` 从此就是对桌面端运行时的真实兼容性验证,而不是对旧版编译通过。

### 为什么可以断定兼容

逐个包比对过 0.1.7-rc.2 与 0.2.0-rc.2 的源码,本插件用到的接口**一处没变**:
`@deepseek-ai/dsh-tools`(defineTool、值 schema DSL)、`@deepseek-ai/dsh-llm`
(MessageSourceMap 与 `bilibili-frames` 这种由生产者自己声明的 kind)、
`@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-attachment` 全部零改动;
0.2.0 新增的三个包(product-analytics、client-ui-settings-session-log、otel)与本插件无关。

### 验证

- `npm run typecheck`:针对 `@deepseek-ai/*@0.2.0-rc.2` 通过。
- `npm test`:21 项全过(HTTP 全部 mock,离线可跑)。
- `npm run build`:产物随本提交更新。
- 依赖面:`dsh-tools@0.2.0-rc.2` 要求 `@deepseek-ai/cordis ~4.0.4`,本插件声明
  `>=4.0.0` 且 devDeps 用 `4.0.4`,满足。

### 桌面端注意事项

桌面端用**同一套 profile 机制**(`~/.dsh`)加载外部插件,因此本插件照常出现在它的插件管理里;
它默认监听 **19387** 而不是 Web 的 3080,但本插件不碰宿主端口,无需配置。

## 0.2.3

(2026-09-28) 适配 **DeepSeek Harness 0.1.7-rc.2**。0.1.7 移除了共享的 `plugin` 消息来源
kind,`bilibili_frames` 注入的画面上下文改为声明本插件自有的 `bilibili-frames` kind;
同一份构建继续服务 0.1.6-alpha.2 与 0.1.0 线。此外修掉了 `bilibili_frames` 在 0.1.7 上
两处会导致它**根本无法注册**的问题。typecheck、build 与 21 项测试全过,已在 0.1.7-rc.2 上实测。

### 修复(0.1.7 才会暴露的两处)
- **值 schema 被 DSL 拒绝**:`bilibili_frames` 的输出 schema 在数组项上写了
  `required: true`;0.1.7 的值 schema DSL 会抛
  `JsonSchemaError: … schema.properties.images.items.required is not supported`。
  必填性只能由各属性自己的 `required: true` 表达(那些本来就有),因此删掉对象项上的
  那一个键。此前这条错误被下面那条"没挂载就不注册"掩盖着 —— 也就是说在 0.1.7 上,
  只要 frames 真的尝试注册就会失败。
- **注册位置从子 fiber 挪到插件自己的 fiber**:原先是
  `ctx.inject(['attachments'], ctx => applyBilibiliFramesTool(ctx, …))`。Cordis 里子 fiber
  的注册**只对该子 fiber的后代可见**,而宿主域(profile bundles)挂载的插件是所有 Agent
  会话的**祖先的兄弟** —— 于是宿主域挂载下 `bilibili_frames` 永远不出现,其余四个工具
  (注册在插件自己的 fiber 上)却全局可见。现在 frames 与其余四个工具一样注册在插件
  fiber 上,工具在**所有 preset** 可用;缺少附件存储时由执行时的
  `ctx.get('attachments')` 检查抛出结构化错误(`no attachment service is mounted`),
  而不是让工具消失 —— 这正是"有存储才显示"与"始终可见、失败即报"之间的取舍,本版选后者。

### 兼容性
- **0.1.7 的破坏性改动**:`MessageSourceMap` 不再有共享的 `plugin` 成员,改为由各生产者
  在自己的模块里声明 kind(`dsh-tools` 就是这样声明 `tool-registry` / `ptc-mode` 的)。
  `bilibili_frames` 原先写 `{ kind: 'plugin', plugin: 'dsh-plugin-bilibili' }`,在 0.1.7
  下该 kind 已不存在;现在由本包 `declare module '@deepseek-ai/dsh-llm'` 显式声明
  `'bilibili-frames'`。该声明在 0.1.6 上同样合法,所以不需要分叉发布。
- `devDependencies` 指向 `@deepseek-ai/*@0.1.7-rc.2`:因此 `npm run typecheck` 本身就是
  对 0.1.7 的真实兼容性验证,而不是"在旧版上编译通过"。

### 实测(0.1.7-rc.2)
- `bilibili_search`、`bilibili_video`、`bilibili_playurl` 实测可用。
- `bilibili_subtitles` 对没有字幕轨的视频返回文档化错误 `BILIBILI_SUBTITLES_UNAVAILABLE`
  (不是崩溃,也不是编造内容)。
- `bilibili_frames` 现在与其余四个工具一样在**所有 preset**注册(见上「修复」一节);
  在缺少 `attachments` 服务的作用域里执行会返回结构化错误。

### 文档与技能
- README(中英)按 DSH Sidebar 同一套门面重构:顶部语言互链与 Changelog/Releases 入口、
  兼容性提示与免责声明、安装/配置/工具与错误码/技能/安全/开发分节、版本对照表。
- 两个 `SKILL.md` 按**独立插件**的真实架构重写。原先它们描述的是内置包时代的宿主服务
  (`ctx.bilibili`、provider 选择键、credentials seam、`BILIBILI_PROVIDER_*` 错误码)——
  这些随内置包一起移除了,照旧文档排查会得出错误结论。现在:提供方
  `BilibiliOfficialProvider` 随插件加载、不发布服务;凭据只有「字面量 `cookie` →
  `process.env[cookieEnv]`」两步;配置键以插件 Config schema 为准;错误码表按源码逐个核对。
- 新增 `RELEASE.md`(发布指南)与 `.github/workflows/release.yml`(tag 驱动的发布流程)。

### 测试
- `npm test`:21 项全过(HTTP 全部 mock,离线可跑)。新增两条契约测试:五个工具都注册在
  插件 fiber 上;没有附件存储时 `bilibili_frames` 注册仍在但执行失败闭合。
- `npm run typecheck`:针对 `@deepseek-ai/*@0.1.7-rc.2` 通过。
- `npm run build`:产物已随本次提交更新。

## 0.2.2

(2026-09-22) 在 DeepSeek Harness 0.1.6-alpha.2(Typert API Gateway)上验证:无需改代码
(本插件不使用 typert codec API)。随后以 **v0.2.2-1** 重发同版本,修复 `package.json` 带 BOM
导致 harness 解析插件清单 JSON 失败的问题。

## 0.2.1

(2026-09-20) 两处稳健性修复:
- **cid 兜底**:视频详情优先取 `pages[0].cid`,缺失或为 0(风控把响应裁剪)时回退
  `data.cid`,避免 playurl / subtitles / frames 拿 cid=0 去请求。
- **隐式搜索的风控降级**:调用方未显式指定 `order` 时,默认综合排序被 -412 定向风控拦截
  会自动改用 `pubdate` 重试一次;显式指定 order 时不做静默改序,直接抛
  `BILIBILI_RISK_CONTROL`。

## 0.2.0

(2026-09-18) 能力扩展:
- 新增 `bilibili_playurl`(mp4 直链,含实际授予清晰度与文件大小)。
- 新增 `bilibili_frames`:以图片块返回视频真实画面 —— 预览雪碧图(`preview_pic`)、封面
  回退、或 ffmpeg 抽帧;带图片能力门禁(模型未声明图片输入直接报错)与附件服务依赖。
- 技能与 README 同步,补测试。

## 0.1.1

(2026-09-16) 包名改为 `dsh-plugin-bilibili`;修复 README 编码;加入 CI(install /
test / typecheck / build,Node 22)。

## 0.1.0

(2026-09-15) 首个版本:`bilibili_search`、`bilibili_video`、`bilibili_subtitles`
三个工具与官方 API 提供方(匿名 cookie 引导、WBI 签名、字幕合并)。
