# dsh-plugin-bilibili

**简体中文** | [English](../README.md) · [更新日志](../CHANGELOG.md) · [下载](https://github.com/moxingovo/dsh-bilibili/releases)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的 **B 站检索插件**。
安装后 Agent 获得七个工具：

- `bilibili_search` —— 按关键词找视频：标题、UP 主（含 `mid`）、播放量、时长、发布日期。
- `bilibili_video` —— 单个视频的完整元数据：各项计数、分区、分 P 列表、简介。
- `bilibili_subtitles` —— 单个视频的字幕文稿，合并为纯文本；自动透出 `view_points` 章节目录并支持 `[startSec, endSec]` 时间段过滤与 `offset` 续读。
- `bilibili_playurl` —— 单个视频的播放直链（含实际清晰度与大小），用于下载或抽帧：已登录账号请求 `qn=80`（1080P）时走 DASH 返回分离的音视频直链，`<= 720P` 保持单文件 mp4 直链。
- `bilibili_frames` —— 视频真实画面（预览帧网格、封面回退或 ffmpeg 抽帧）以图片块返回，
  让支持图片输入的模型直接「看」画面，不再只依赖字幕。
- `bilibili_danmaku` —— 单个分 P 的整段弹幕：按时间排序的条目、模式分布与高频重复统计，
  支持 offset 翻页与时间区间 / 关键词 / 模式过滤；数据取自播放器 6 分钟 protobuf 分段，
  XML 列表接口（仅前约 600 条）只作兜底。
- `bilibili_comments` —— 评论区：按游标翻页的顶层评论（热门/最新，含点赞、回复数与 rpid），
  可选附带预览回复，并用 `root` + `page` 展开某条评论的楼中楼。

默认匿名可用：搜索自带匿名 cookie 引导，元数据始终可用。配置 SESSDATA 后解锁登录可见字幕轨
（多数 AI 字幕都在这一层）与更高清晰度直链。实际是只读的：插件只读元数据、字幕与
帧画面，绝不存储或再上传视频。

> 非官方社区插件，与 DeepSeek、哔哩哔哩官方均无关。
>
> **Harness 兼容性**：**0.5.6** 已针对 **DeepSeek Harness 0.4.1-alpha.1**（`@deepseek-ai/cordis@4.3.1-alpha.1`、`@deepseek-ai/schemastery@3.21.1-alpha.1`）完成全量类型检查（含 `tests/`）、构建与 100 项离线测试，并声明 `engines.dsh: ">=0.1.0-0 <0.5.0-0"` 覆盖 0.1.0–0.4.x 范围；已在 **DeepSeek Harness `0.4.1-alpha.1`**（PTC 模式，含真网 1080P DASH 下载、`ffmpeg -c copy` 合流与匿名 `qn=80` 回退）及 `0.4.0-rc.1` 上完成真网端到端实机验证。版本对照见[兼容性](#兼容性)。

## 安装

```sh
dsh plugin --profile web add dsh-plugin-bilibili

# 或直接从 Git 安装：
dsh plugin --profile web add git+https://github.com/moxingovo/dsh-bilibili
```

重启 `dsh web`，新会话即获得 `bilibili_search`、`bilibili_video`、`bilibili_subtitles`、
`bilibili_playurl`、`bilibili_frames`、`bilibili_danmaku` 与 `bilibili_comments`。

只让某个 preset 看见这些工具时，改为在 preset 里挂载：

```yaml
- id: dsh-plugin-bilibili
  name: 'dsh-plugin-bilibili'
```

## 可选 SESSDATA

登录 bilibili.com，打开 DevTools → 应用 → Cookie → 点开 `bilibili.com` 条目，复制 **裸**
`SESSDATA` 值 —— 不是整条 Cookie 头。

- **推荐方式（独立凭据文件）**：建议配合小号使用，将裸 `SESSDATA` 写入权限收敛的独立文件（`chmod 600 ~/.dsh/bilibili-sessdata.txt`），并在 `profiles/web/cordis.patch.yml` 中配置 `cookieFile`（每次请求热读取，换 token 无需重启）。
- **备选方式（环境变量）**：写入环境变量或 `$DSH_HOME/.env`：

```sh
BILIBILI_SESSDATA=<你的裸 token>
```

> 注意：`$DSH_HOME/.env` 会注入整个 DSH 服务端进程环境，同进程内的其它插件或未隔离的 Shell 工具都能读取 `BILIBILI_SESSDATA`（本插件自身启动 `ffmpeg` 子进程时已通过最小白名单剥离该变量）。重视隔离时优先使用独立 `cookieFile`。

不配置时只返回公开可见的字幕轨；需要登录的字幕以结构化错误码 `BILIBILI_LOGIN_REQUIRED` 失败。
裸 token 即可 —— 插件会自己补 `SESSDATA=` 前缀（兼容末尾带 Base64 `=` 填充的 token）。对于高频或风控敏感场景，也可以在 `cookieFile` 中存放同一浏览器会话导出的 `buvid3=...; SESSDATA=...`（勿附带具备写权限的 `bili_jct`），避免触发风控重引导后用新匿名 `buvid3` 混拼原有登录态。

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `baseUrl` | `https://api.bilibili.com` | API 主机（须为 `http(s)` 且不得含查询串或内嵌凭据）。 |
| `allowedMediaHosts` | — | 可选的额外信任媒体/CDN 域名后缀列表（自动规范化前导 `*.`/`.`，拒绝单段 TLD 与 IP 字面量；用于反代改写或海外非 `mirrorakam` 节点）。 |
| `cookie` | — | 字面量 SESSDATA（secret；优先用 `cookieFile` 或 `cookieEnv`）。 |
| `cookieFile` | — | 存放裸 SESSDATA token 或完整 Cookie 头的文件（推荐，建议 `chmod 600`；支持前导 `~/` 展开并忽略空行与 `#` 注释）；每次请求重新读取，换 token 不用重启。优先于 `cookieEnv`；文件不可读时回落。 |
| `cookieEnv` | `BILIBILI_SESSDATA` | 存放可选 SESSDATA token 的环境变量名。 |
| `credentialScope` | `minimal` | 控制可选 `SESSDATA` 的挂载范围：`minimal` 下 `/nav` 与 `/videoshot` 严格匿名、`/view` 与弹幕匿名优先（`/view` 遇 `-101` 自动升阶重试一次），`subtitles`/`playurl`/`comments`/`search` 按需携带；`all` 下标准 API 均携带（`/nav` 与 `/videoshot` 除外）。 |
| `minRequestIntervalMs` | `0` | 可选的 API 请求最小发送间隔（毫秒；`0` 不限速，高频检索可设为 `300`–`1000`）。 |
| `riskCooldownMs` | `1500` | 命中 HTTP 412/429 或风控后对后续 API 请求施加的冷却时间（毫秒；`0` 关闭）。 |
| `stateFile` | — | 可选文件路径（支持前导 `~/` 展开）：异步持久化非敏感匿名握手状态（WBI 密钥与 `buvid3` 等白名单匿名 Cookie；POSIX 下以 `0o600` 写入，Windows 上需依赖个人用户目录的默认 NTFS ACL 隔离；保留原始 Cookie 时间戳不滑动续期并在触发风控时自动清除磁盘旧指纹，绝不存 `SESSDATA`）；默认关闭。 |
| `ffmpegPath` | — | `bilibili_frames` extract 模式用的 ffmpeg（绝对路径、`~/` 路径或 PATH 名）。缺省读 `BILI_FFMPEG`，再回落 PATH 上的 `ffmpeg`。 |
| `userAgent` | Chrome 142 桌面 UA | User-Agent 头。 |
| `requestTimeoutMs` | `30000` | 单请求超时，毫秒。 |
| `subtitleLanguage` | `zh-CN` | 首选字幕语言标签；精确匹配优先，否则取第一条轨。 |
| `searchMaxPageSize` | `20` | `bilibili_search` 页大小上限（API 上限 50；默认 `pageSize` 为 `min(10, searchMaxPageSize)`）。 |
| `subtitleMaxChars` | `80000` | `bilibili_subtitles` 文稿字符上限，支持 `offset` 分段续读。 |
| `timeoutMs` | `30000` | 常规 JSON 工具协作超时预算，毫秒。 |
| `framesTimeoutMs` | `180000` | `bilibili_frames` 协作超时预算（覆盖视频流下载与 ffmpeg 抽帧），毫秒。 |

可在 `profiles/web/cordis.patch.yml` 中覆盖任意字段 —— 按行后层覆盖前层：

```yaml
- id: bilibili
  name: 'dsh-plugin-bilibili'
  config:
    subtitleLanguage: ai-zh
```

本包是自包含的：它注册工具并自带 B 站 REST 提供方，**不发布** `ctx.bilibili` 服务，因此其它
插件无法按服务名取用（早期内置包那条线会发布，见[兼容性](#兼容性)）。

## 工具与错误码

工具以结构化错误失败并携带下列代码：

| 代码 | 含义 |
|---|---|
| `BILIBILI_RISK_CONTROL` | `-412`、`-352`、HTTP 412 HTML、静默 `v_voucher` 验证挑战或限流（`-799`、`-509`、HTTP 429）。WBI `-352` 已自动刷新签名密钥重试一次；`-412`/`-352`/`v_voucher` 会自动清除内存与磁盘 `stateFile` 中受污染的匿名 `buvid3` 自愈；隐式搜索已自动用 `pubdate` 重试过一次。 |
| `BILIBILI_FORBIDDEN` | `-403` 被拒绝。 |
| `BILIBILI_NOT_FOUND` | `-404` 视频不存在或已删除。 |
| `BILIBILI_LOGIN_REQUIRED` | `-101` 需要登录 cookie（字幕、更高清晰度直链）。 |
| `BILIBILI_BAD_REQUEST` | 参数非法（如无效 BV/av/短链、非法 `root` rpid、`endSec <= 0`、缺少 bvid/oid 或分 P 序号 `page` 越界）。 |
| `BILIBILI_SUBTITLES_UNAVAILABLE` | 无可访问字幕轨，或字幕体为空。 |
| `BILIBILI_PLAYURL_UNAVAILABLE` | 该视频没有可用 mp4 直链。 |
| `BILIBILI_FRAMES_UNAVAILABLE` | `bilibili_frames` 无法在当前环境或模式下运行（未挂载 `attachments`、当前模型未声明图片输入、缺少 `ffmpeg`、视频流超过 100MB 保护、缺少封面/雪碧图、图片格式不受支持或抽帧无产出）。 |
| `BILIBILI_REDIRECT_REFUSED` | 出现重定向被拒 —— 凭据与 SSRF 安全保护生效。 |
| `BILIBILI_TLS_UNTRUSTED` | HTTPS 被代理/杀软/本地加速器重签，而本运行时只信内置 CA —— 启动环境设置 `NODE_EXTRA_CA_CERTS` 或 `NODE_OPTIONS=--use-system-ca`（**勿写入** `~/.dsh/.env`），或改用自有反代 `baseUrl`。 |
| `BILIBILI_BAD_RESPONSE` | HTTP 2xx 非 JSON 响应、畸形跳转 Location，或信封缺 `code` 字段。 |
| `BILIBILI_API_ERROR` | 信封 `code` 非 0 且不属于上面这些具体映射。 |
| `BILIBILI_REQUEST_FAILED` | 网络失败、超时或非 2xx HTTP 响应（瞬断自动重试一次；附带底层错误码如 `[ECONNREFUSED]`）。 |
| `BILIBILI_WBI_KEYS_UNAVAILABLE` | 拿不到签名密钥。 |

`bilibili_frames` 与其余六个工具一样注册在插件自身的 fiber 上，因此**在所有挂载了本插件的
位置都可见**（宿主域的 profile bundles 挂载也算）。它在**执行时**才需要两样东西：当前作用域
挂载了 `attachments` 服务，且当前模型路由声明了图片输入。任一缺失都会让那一次调用返回结构化
错误（`no attachment service is mounted in this scope` / `does not declare image input`），
而不是让工具从注册表里消失 —— 取舍是"始终可见、失败即报"，见 CHANGELOG 的 `0.2.3` 说明。

## 技能

`skills/` 下附带一份合并精简后的技能：

- `plugin-tool-bilibili` —— 极简跨工具策略指引（搜索 → 元数据/字幕、先 `bilibili_frames(mode="auto")` 定位再有界 `extract`、弹幕/评论分析与无字幕回退；参数契约与错误处置已内联在工具 schema 与运行时错误消息中）。

**DeepSeek Harness 不会自动加载插件包内的技能。** 把它们复制到用户技能根目录，或在 preset 的
`skill-filesystem` 里指向已安装的包：

```sh
# 用户根目录 —— 每个挂载了 skill-filesystem 的 preset 都能看到
cp -r node_modules/dsh-plugin-bilibili/skills/* ~/.dsh/skills/
```

```yaml
# 或：把技能留在包里，在 agent preset 里引用
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    customSkillDirs:
      - '<DSH_HOME>/profiles/web/node_modules/dsh-plugin-bilibili/skills'
```

两种方式都能让 Agent 在调用工具前先查阅对应技能。

## 安全

- cookie 只从显式字面量配置、热读取的 `cookieFile` 或配置的环境变量（`cookieEnv`）读取，绝不进入日志或工具输出。
- 所有 API 与 CDN 请求均设置 `redirect: 'manual'` 拒绝重定向，cookie 不可能被转发到其他源；仅 `b23.tv` / `bili2233.cn` 分享短链展开会在**不携带任何凭据**的前提下，于官方域名白名单（`b23.tv`、`bili2233.cn`、`*.bilibili.com`）内安全跟踪跳转，并自动将官方域名内的明文 `http:` 跳转升级为 `https:`。
- cookie 只会在 HTTPS 或本地回环地址（`localhost` / `127.0.0.0/8` / `::1`）上发送给配置的 API 主机（默认 `api.bilibili.com`），绝不通过非回环明文 HTTP 外泄；字幕与图片 CDN 下载不携带 cookie。默认双通道模式（`credentialScope: "minimal"`）下 `/nav` 与 `/videoshot` 严格匿名、`/view` 与 30 分片弹幕匿名优先（`/view` 遇 `-101` 自动带 `SESSDATA` 重试一次），弹幕分片遇 412/429/TLS/重定向立即熔断，并可通过 `minRequestIntervalMs` 与 `riskCooldownMs` 抑制高频突发与风控连击。
- 字幕、封面/雪碧图与视频流 URL 均受 HTTPS 与官方媒体 CDN 域名白名单校验（`assertAllowedMediaUrl`，仅内置放行 B 站专属后缀及海外 `*-mirrorakam.akamaized.net` 节点，拒绝任意第三方 `*.akamaized.net`、IP 字面量、私网/回环主机、非默认 `http:` 端口与内嵌凭据，自动将白名单内默认端口的 `http:` 链接规范升级为 `https:`，并支持经规范化校验的 `allowedMediaHosts` 放行自建反代或其他海外节点）；API（20 MiB）、图片（16 MiB）与字幕（10 MiB）响应实施流式字节上限，超限时立即取消底层流防 OOM。
- 外部 `ffmpeg` 子进程采用最小系统环境变量白名单（`buildMinimalSubprocessEnv`），自动剔除 `NODE_OPTIONS` 与 `BILIBILI_SESSDATA` 等敏感凭据。
- 可选 `stateFile` 以独占临时文件（`flag: 'wx'`；POSIX 下 `0o600`，Windows 上依赖用户目录默认 NTFS ACL）按 URL 规范化后的 `baseUrl` 隔离持久化非敏感 WBI 密钥与白名单匿名 Cookie（`buvid3` 等），首读与异步删盘严格串行化，保留原始捕获时间戳防止 24h TTL 被滑动续期并在风控时清除磁盘旧指纹，绝不落盘 `SESSDATA` 等登录凭据。
- 不可信 UGC 防注入边界：系统提示词、`SKILL.md` 与搜索标题/视频元数据与简介/字幕/弹幕/评论及 `bilibili_frames` 信封（覆盖视频画面、封面与雪碧图内渲染文字）均显式标明第三方内容为不可信数据，防止间接提示词注入。
- 直链会话留痕提醒：配置 `SESSDATA` 后，`bilibili_playurl` 返回的时效签名直链（`<= 720P` 为单文件 MP4，1080P 为分离 DASH 音视频流）会进入对话上下文与会话历史（不含 `SESSDATA` 本身，但可能含账户关联签名参数），勿随意分享至非信任场景。
- 不持久化下载视频与音频（`bilibili_frames` 的 `extract` 模式将单实例并发下载与 `ffmpeg` 抽帧均限制在 2 路并对同 `(bvid, cid)` 并发请求去重复用同一临时 MP4；依次尝试通过媒体白名单的 `[url, ...backup_url]` 候选链，流式下载 480P mp4——超 100MB 时自动回退尝试 360P——到临时目录供 ffmpeg 抽帧，实时强制执行 100MB 字节上限，随后在 `finally` 中删除）。

## 开发

需要 Node 24 或更新（DSH 0.3.0+ 要求 Node `^24.22.3 || >=26.13.1`）：

```sh
npm ci
npm test          # 100 项，完全离线（HTTP mock + 本地回环）
npm run typecheck # 针对已发布的 DeepSeek Harness 包执行（含 src/ 与 tests/）
npm run build
```

仓库用 `package-lock.json` 钉死依赖树，CI 跑的就是上面这四条命令
（`.github/workflows/ci.yml`）。发布流程见 [RELEASE.md](../RELEASE.md)。

## 兼容性说明

- **宿主版本门禁（`engines.dsh`）与 npm `peerDependencies`**：DeepSeek Harness 的 `app-boot` 优先按 `includePrerelease: true` 检查 `engines.dsh`（`>=0.1.0-0 <0.5.0-0`），确保 0.1.0–0.4.x 正常加载并在未来 `0.5.0` 破坏性更新时拦截。npm 解析 `peerDependencies` 默认 `includePrerelease: false`，因此本包在 `peerDependencies` 中显式覆盖各已验证预发布版本线至 `<0.5.0-0`（覆盖 `0.4.1-alpha.1`、`0.4.0-rc.1`/`0.4.0-rc.2`、`@deepseek-ai/cordis@4.3.0`–`4.3.1-alpha.1` 与 `@deepseek-ai/schemastery@3.21.0`–`3.21.1-alpha.1`）。
- **聊天模式工具白名单（DSH `0.3.0-rc.3+`）**：自 DeepSeek Harness `0.3.0-rc.3` 起，内置「聊天模式（Chat mode）」通过工具白名单仅启用 `web_search` 与 `web_fetch`，第三方插件工具（`bilibili_*`）在该模式下不会暴露，请在「智能体模式（PTC，`0.4.1-alpha.1+` 默认）」或「传统/标准模式（`standard`）」中使用。
- **历史备注（`0.0.1-rc.1/rc.2`）**：上游极早期 rc 包曾引用未发布的 `@deepseek-ai/dsh-type-meta`；若旧解析器命中这些版本，请使用 `npm ci` 或在已有 harness 工作区内执行 `dsh plugin add`。

## 兼容性

| 插件版本 | DeepSeek Harness | 说明 |
|---|---|---|
| 0.5.6 | **0.4.1-alpha.1**（**DSH `0.4.1-alpha.1` PTC 真网实机验证** + 1080P DASH 下载/`ffmpeg` 合流/匿名回退 + 100 项离线测试）；`engines.dsh`: `0.1.0–0.4.x` | `bilibili_playurl` 支持已登录非大会员通过 DASH（`fnval=16`）获取 1080P 分离音视频流（PR #6，感谢 `@zty828`），`<= 720P` 与未登录/降级场景保持单文件 `durl` MP4；新增并从包根导出 `mapDashPlayUrlData` 与 `BilibiliDashStream`，扩展 `preferAllowedPlayUrl()` 覆盖 `video`/`audio` 双轨媒体 CDN 白名单提权与 `http -> https` 升级，按 `targetQn` 选轨防大会员越级 4K、`fourk=1` 仅限 `qn >= 120`，风控/重定向/404/-101 直接抛错不二次请求，补齐 `dash.duration`/`timelength` 体积估算兜底、`additionalProperties: false` 安全映射、`codecs` 展示与 7 组新增单测（共 100 项）。 |
| 0.5.5 | **0.4.1-alpha.1**（**桌面端 PTC 7 工具全绿实机验证** + typecheck/build/93 项离线测试）；`engines.dsh`: `0.1.0–0.4.x` | 补齐 `peerDependencies` 的 `>=0.4.1-0 <0.5.0-0`（`dsh-*`）、`>=4.3.1-0 <5.0.0`（`cordis`）与 `>=3.21.1-0 <4.0.0`（`schemastery`）预发布区间，消除 `npm` 在 DSH `0.4.1-alpha.1` 依赖树下的 `ERESOLVE` 冲突；升级 `devDependencies` 与 `package-lock.json` 至 `@deepseek-ai/*@0.4.1-alpha.1`、`cordis@~4.3.1-alpha.1` 与 `schemastery@~3.21.1-alpha.1`，同步防漂移单测与双语文档，并在 DSH Desktop `0.4.1-alpha.1`（PTC）实机 7/7 通过。 |
| 0.5.4 | **0.4.0-rc.1**（**桌面端 7 工具全绿实机验证** + 93 项离线测试）；`engines.dsh`: `0.1.0–0.4.x` | 根治 Protobuf `skipField` `+=` 求值顺序失步、`HTTP 304` 弹幕空分片误拒（`isRedirectStatus`）、`frames.ts` `page=1`/`cid=0` 兜底（复用 `resolveVideoPageTarget`）与 `stateFile` 读盘竞态；新增弹幕 412/429/TLS/重定向熔断、真 0 弹幕缓存与匿名权重裁剪 `list.so` 补全；上线 `credentialScope`（`minimal`/`all`）、取消安全 `minRequestIntervalMs`/`riskCooldownMs` 限流冷却、兼容 `_uuid`/尾随 `=` 的 `isCookieHeaderFormat`、分场景 `api`/`navigate`/`media` 请求头（自定义 UA 不发冲突 `sec-ch-ua*`）、`bilibili_frames` 2 路并发上限 + 同视频下载去重 + 全 PCDN `BILIBILI_FRAMES_UNAVAILABLE`、URL 优先与严格重定向目标解析、脱敏 `validateApiBaseUrl`、单遍 XML 解码、弹幕换行折叠、`playurl` 浏览器 `User-Agent` 提示、关闭 `sourceMap` 清除悬空引用、`ci.yml` `contents: read` 与 `engines.node: ">=24.0.0"`（共 93 项单测；全部 7 工具已在 DSH `0.4.0-rc.1` 真网实机通过）。 |
| 0.5.3 | **0.4.0-rc.1**（离线验证；0.5.2 已在桌面端 PTC 模式实机验证）；`engines.dsh`: `0.1.0–0.4.x` | 贯通 `cookieFile`/`stateFile`/`ffmpegPath` 前导 `~/` 展开；修复 `bilibili_frames` 60s `downloadTimeoutMs` 被 30s 覆盖、`AV1` 标题劫持短链、`mapSearchData` `review`/`video_review` 与 `mapComment` 字符串 `member.mid` 错配、`videoshot` 哨兵 `0`、Proto3 `t=0s` 弹幕丢弃与评论时间戳溢出；收窄 `akamaized.net` 为 `*-mirrorakam.akamaized.net` 并强校验 `allowedMediaHosts`；加固 `stateFile` 精确时间戳、风控磁盘清除、`anonStateEpoch` 与校验后捕获 Cookie、`v_voucher`/`-799`/`-509`/HTTP 429 风控归类、`/nav` 仅放行 `-101`、分数 `ffmpeg` fps + `maxImages` 钳制 + `image/png` 预检 + `SIGKILL` 升级、CommonMark 链接转义与视觉 UGC 防注入；排除 npm 包内悬空 `*.map` 并在 Release CI 增加 Tag/版本一致性门禁（共 83 项单测）。 |
| 0.5.2 | **0.4.0-rc.1**（**桌面端 PTC 模式实机验证通过** + 离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 修复真网媒体兼容问题（`assertAllowedMediaUrl` 对白名单内默认端口 `http:` 自动升 `https:`、`urlOf` 规范化 `//` 封面、`playurl` 解析 `backup_url` 并在 `downloadExtractStream` 候选链回退、`-101` 移除未实现的 `BILIBILI_COOKIE_FILE`）；配置层暴露并贯通 `allowedMediaHosts` 反代白名单；补齐系统提示词/`SKILL.md`/UGC 输出的不可信第三方数据防间接提示词注入边界与 `playurl` 会话留痕提示；收紧 `stateFile` 为 `0o600`、默认 UA/`sec-ch-ua` 升级至 Chrome 142，并在 CI/Release 增加 `lib/` 防漂移门禁（共 73 项单测；全部 7 工具已在 DSH `0.4.0-rc.1` 实机通过）。 |
| 0.5.1 | **0.4.0-rc.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 将 `MessageSourceMap` 模块合并迁移至 `@deepseek-ai/dsh-llm/types` 并升级 `devDependencies`/锁文件至 `@deepseek-ai/*@0.4.0-rc.1`、`cordis@~4.3.0`、`schemastery@~3.21.0`；加固媒体/字幕/视频流 CDN SSRF 白名单（`assertAllowedMediaUrl`）、流式响应字节上限（API 20 MiB / 图片 16 MiB / 字幕 10 MiB）、非回环明文 HTTP 剥离凭据（`isCredentialSafeUrl`）、短链官方域内 `http:` 升级 `https:`、`danmakuCache` 凭据隔离及 `ffmpeg` 最小环境变量白名单（`buildMinimalSubprocessEnv`）（共 70 项单测）。 |
| 0.5.0 | **0.4.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 新增全链路登录态隔离有界 LRU 缓存与按 key 并发去重（覆盖 `video`/`playerData`/字幕 CDN/`search`/`danmaku` 真 LRU 及 `b23.tv`/`bili2233.cn` 短链缓存）；零额外请求透出 `/x/player/wbi/v2` `view_points` 章节目录并支持 `bilibili_subtitles` `[startSec, endSec]` 时间过滤；升级 `bilibili_frames` 长视频雪碧图按区间/均匀采样及 480P 超 100MB 回退 360P；`bilibili_search` 文本补印 UP 主 `mid` 并新增可选非敏感 `stateFile` 握手持久化（共 65 项单测）。 |
| 0.4.8 | **0.4.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 放宽 `engines.dsh`（`>=0.1.0-0 <0.5.0-0`）与 prerelease `peerDependencies`（覆盖 `0.3.1-0`/`0.4.0-0`、`cordis@4.2.2-alpha.x` 与 `schemastery@3.20.2-alpha.x`）；升级 `devDependencies` 与 `package-lock.json` 至 `@deepseek-ai/*@0.4.0-alpha.1`、`cordis@~4.2.2-alpha.3` 与 `schemastery@~3.20.2-alpha.3`；收紧 `BilibiliErrorCode` 强类型联合（14 项）并补齐运行时自解释错误/风控提示、精简运行期 `SKILL.md` 为跨工具核心策略、补充 DSH `0.3.0-rc.3+` 聊天模式白名单说明并加固防漂移/回归单测（共 60 项单测）。 |
| 0.4.7 | **0.3.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.3.x` | 新增 `engines.dsh`（`>=0.1.0-0 <0.4.0-0`）与 `engines.node`、修正 prerelease `peerDependencies`、工具出口贯通 `HarnessError` 与 `[CODE]` 前缀、新增 `BILIBILI_TLS_UNTRUSTED` 诊断、`typecheck` 覆盖 `tests/`、提示词 `order: 2150`、加固 `bilibili_frames` 取消/顺序/路由解析与 HTTP 412 HTML/响应体读异常，升级 `@types/node` 至 24（共 59 项单测）。 |
| 0.4.6 | **0.3.0-alpha.1**（离线验证）；早期 0.1.6–0.2.2 实机验证 | 全部 7 个工具声明 `host: 'independent'`（补齐 `setHosts` 远端主机测试）、系统提示词补充 `retirement` 与 `interpolate: false`（补齐卸载退役测试）、统一全部工具入口（`BVID_PATTERN` + `BILIBILI_BAD_REQUEST`）与 `frames.ts` 结构化错误（`BILIBILI_FRAMES_UNAVAILABLE`）、升级依赖及 `ci.yml`/`release.yml` 至 `0.3.0-alpha.1` 与 Node 24（共 49 项单测）。 |
| 0.4.5 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 解耦并发 WBI/bootstrap 去重的共享 `AbortSignal`、释放匿名引导响应体、补齐字幕 CDN 状态码校验、将 `provider.ts` 拆分为 `http.ts`/`parsers.ts`/`provider.ts`、`cookieFile` 改用异步 `readFile`、修正注释格式并移除未使用依赖 `tsdown`（共 46 项单测）。 |
| 0.4.4 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 统一 `bilibili_video`/`bilibili_playurl` 的 `bvid` 参数描述；补齐 4 项 P1/P2 回归单测（共 44 项）；修复 npm 默认展示中文页问题并全面同步中英文 README。 |
| 0.4.3 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 接入真实 `/x/player/videoshot` 雪碧图、修复弹幕/评论截断与翻页偏移、可选依赖按需动态导入、5 路并发弹幕与 5 分钟缓存、WBI `-352` 自动刷新重试、支持 `av` 号与 `bili2233.cn` 短链。 |
| 0.4.1–0.4.2 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 补齐完整浏览器请求头防风控、新增 `cookieFile` 热读取与 `ffmpegPath`/`BILI_FFMPEG`、修复 WBI 签名一致性与短链 SSRF 白名单。 |
| 0.4.0 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 全链路多 P 支持、字幕时间戳、抽帧 480P 与 100MB 保护，技能合并精简为单份 `plugin-tool-bilibili`。 |
| 0.3.0 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 新增 `bilibili_danmaku`（protobuf 分段弹幕）与 `bilibili_comments`（WBI 游标评论与楼中楼）。 |
| 0.2.4 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 在 DSH 0.2.0-rc.2（官方桌面端内置运行时）上验证通过，`devDependencies` 指向 `@deepseek-ai/*@0.2.0-rc.2`。 |
| 0.2.3 | 0.1.7-rc.2、0.1.6-alpha.2 | `bilibili_frames` 声明自有的 `bilibili-frames` 消息来源 kind；一份构建两条线通用。 |
| 0.2.2 | 0.1.6-alpha.2 | 已验证，无需改代码（本插件不使用 typert codec API）。 |
| 0.2.0–0.2.1 | 0.1.0 – 0.1.6 | `bilibili_playurl` 与 `bilibili_frames` 在这一段落地。 |
| 0.1.x | 0.1.0 线 | 只有 `bilibili_search` / `bilibili_video` / `bilibili_subtitles`。 |

typecheck（覆盖 `src/` 与 `tests/`）、build 与全部 100 项离线测试针对 `@deepseek-ai/*@0.4.1-alpha.1`（`cordis@4.3.1-alpha.1`、`schemastery@3.21.1-alpha.1`）通过，且已在 DeepSeek Harness `0.4.1-alpha.1`（PTC）及 `0.4.0-rc.1` 完成真网端到端实机验证。

## 许可证

MIT，见 [LICENSE](../LICENSE)。
