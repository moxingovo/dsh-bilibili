# dsh-plugin-bilibili

**简体中文** | [English](../README.md) · [更新日志](../CHANGELOG.md) · [下载](https://github.com/moxingovo/dsh-bilibili/releases)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的 **B 站检索插件**。
安装后 Agent 获得七个工具：

- `bilibili_search` —— 按关键词找视频：标题、UP 主、播放量、时长、发布日期。
- `bilibili_video` —— 单个视频的完整元数据：各项计数、分区、分 P 列表、简介。
- `bilibili_subtitles` —— 单个视频的字幕文稿，合并为纯文本。
- `bilibili_playurl` —— 单个视频的 mp4 直链（含实际清晰度与大小），用于下载或抽帧。
- `bilibili_frames` —— 视频真实画面（预览帧网格、封面回退或 ffmpeg 抽帧）以图片块返回，
  让支持图片输入的模型直接「看」画面，不再只依赖字幕。
- `bilibili_danmaku` —— 单个分 P 的整段弹幕：按时间排序的条目、模式分布与高频重复统计，
  支持 offset 翻页与时间区间 / 关键词 / 模式过滤；数据取自播放器 6 分钟 protobuf 分段，
  XML 列表接口（仅前约 600 条）只作兜底。
- `bilibili_comments` —— 评论区：按游标翻页的顶层评论（热门/最新，含点赞、回复数与 rpid），
  可选附带预览回复，并用 `root` + `page` 展开某条评论的楼中楼。

默认匿名可用：搜索自带匿名 cookie 引导，元数据始终可用。配置 SESSDATA 后解锁登录可见字幕轨
（多数 AI 字幕都在这一层）、更高清晰度直链与预览帧路径。实际是只读的：插件只读元数据、字幕与
帧画面，绝不存储或再上传视频。

> 非官方社区插件，与 DeepSeek、哔哩哔哩官方均无关。
>
> **Harness 兼容性**：**0.4.6** 已针对 **DeepSeek Harness 0.3.0-alpha.1** 完成类型检查与全量离线测试，并已在 **0.2.2-rc.5**、**0.2.0-rc.2**、**0.1.7-rc.2** 与 **0.1.6-alpha.2**
> （Typert API Gateway）上验证，同一份构建同时服务全线；0.1.0–0.3.x 线同样可用 ——
> 本插件不使用 0.1.6+ 的 codec API。版本对照见[兼容性](#兼容性)。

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
`SESSDATA` 值 —— 不是整条 Cookie 头。写入环境变量或 `$DSH_HOME/.env`（launcher 会把该文件里
每一条 `KEY=VALUE` 注入服务器进程环境）：

```sh
BILIBILI_SESSDATA=<你的裸 token>
```

不配置时只返回公开可见的字幕轨；需要登录的字幕以结构化错误码 `BILIBILI_LOGIN_REQUIRED` 失败。
裸 token 即可 —— 插件会自己补 `SESSDATA=` 前缀。

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `baseUrl` | `https://api.bilibili.com` | API 主机。 |
| `cookie` | — | 字面量 SESSDATA（secret；优先用 `cookieEnv`）。 |
| `cookieFile` | — | 存放裸 SESSDATA token 或完整 Cookie 头的文件；每次请求重新读取，换 token 不用重启。优先于 `cookieEnv`；文件不可读时回落。 |
| `cookieEnv` | `BILIBILI_SESSDATA` | 存放可选 SESSDATA token 的环境变量名。 |
| `ffmpegPath` | — | `bilibili_frames` extract 模式用的 ffmpeg（绝对路径或 PATH 名）。缺省读 `BILI_FFMPEG`，再回落 PATH 上的 `ffmpeg`。 |
| `userAgent` | Chrome 126 桌面 UA | User-Agent 头。 |
| `requestTimeoutMs` | `30000` | 单请求超时，毫秒。 |
| `subtitleLanguage` | `zh-CN` | 首选字幕语言标签；精确匹配优先，否则取第一条轨。 |
| `searchMaxPageSize` | `20` | `bilibili_search` 页大小上限。 |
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
| `BILIBILI_RISK_CONTROL` | `-412` 或 `-352` 风控。WBI `-352` 已自动刷新签名密钥重试一次；隐式搜索已自动用 `pubdate` 重试过一次。 |
| `BILIBILI_FORBIDDEN` | `-403` 被拒绝。 |
| `BILIBILI_NOT_FOUND` | `-404` 视频不存在或已删除。 |
| `BILIBILI_LOGIN_REQUIRED` | `-101` 需要登录 cookie（字幕、更高清晰度直链）。 |
| `BILIBILI_BAD_REQUEST` | 参数非法（如无效 BV/av/短链、缺少 bvid/oid 或分 P 序号 `page` 越界）。 |
| `BILIBILI_SUBTITLES_UNAVAILABLE` | 无可访问字幕轨，或字幕体为空。 |
| `BILIBILI_PLAYURL_UNAVAILABLE` | 该视频没有可用 mp4 直链。 |
| `BILIBILI_FRAMES_UNAVAILABLE` | `bilibili_frames` 无法在当前环境或模式下运行（未挂载 `attachments`、当前模型未声明图片输入、缺少 `ffmpeg`、视频流超过 100MB 保护、图片格式不受支持或抽帧无产出）。 |
| `BILIBILI_REDIRECT_REFUSED` | 出现重定向被拒 —— 凭据与 SSRF 安全保护生效。 |
| `BILIBILI_BAD_RESPONSE` | 非 JSON 响应，或信封缺 `code` 字段。 |
| `BILIBILI_API_ERROR` | 信封 `code` 非 0 且不属于上面这些具体映射。 |
| `BILIBILI_REQUEST_FAILED` | 网络失败，含超时（瞬断自动重试一次）。 |
| `BILIBILI_WBI_KEYS_UNAVAILABLE` | 拿不到签名密钥。 |

`bilibili_frames` 与其余六个工具一样注册在插件自身的 fiber 上，因此**在所有挂载了本插件的
位置都可见**（宿主域的 profile bundles 挂载也算）。它在**执行时**才需要两样东西：当前作用域
挂载了 `attachments` 服务，且当前模型路由声明了图片输入。任一缺失都会让那一次调用返回结构化
错误（`no attachment service is mounted in this scope` / `does not declare image input`），
而不是让工具从注册表里消失 —— 取舍是"始终可见、失败即报"，见 CHANGELOG 的「修复」一节。

## 技能

`skills/` 下附带一份合并精简后的技能：

- `plugin-tool-bilibili` —— 统一涵盖 7 个工具的参数用法（多 P、字幕时间戳、抽帧区间、弹幕与评论翻页）与宿主排查（`BILIBILI_SESSDATA` 凭据、WBI/风控行为与完整错误码表）。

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
- 所有 API 与 CDN 请求均设置 `redirect: 'manual'` 拒绝重定向，cookie 不可能被转发到其他源；仅 `b23.tv` / `bili2233.cn` 分享短链展开会在**不携带任何凭据**的前提下，于官方域名白名单（`b23.tv`、`bili2233.cn`、`*.bilibili.com`）内安全跟踪跳转。
- cookie 只发送给配置的 API 主机（默认 `api.bilibili.com`）；字幕与图片 CDN 下载不携带 cookie。
- 不持久化下载视频与音频（`bilibili_frames` 的 `extract` 模式会流式下载 480P mp4 到临时目录供 ffmpeg 抽帧，实时强制执行 100MB 字节上限，随后在 `finally` 中删除）。

## 开发

需要 Node 24 或更新（DSH 0.3.0+ 要求 Node `^24.22.3 || >=26.13.1`）：

```sh
npm ci
npm test          # 49 项，完全离线（HTTP 全部 mock）
npm run typecheck # 针对已发布的 DeepSeek Harness 包执行
npm run build
```

仓库用 `package-lock.json` 钉死依赖树，CI 跑的就是上面这四条命令
（`.github/workflows/ci.yml`）。发布流程见 [RELEASE.md](../RELEASE.md)。

## 已知问题

DeepSeek Harness 官方包的早期 rc 版本声明了未发布的 peer 依赖：dsh-agent 0.0.1-rc.1/rc.2 与
dsh-session 0.0.1-rc.1/rc.2 引用了 @deepseek-ai/dsh-type-meta，该包不在 npm 注册表上。全新安装
时若解析器落到这些版本，会以 @deepseek-ai/dsh-type-meta 的 404 失败（已在 pnpm 11 与
npmmirror 镜像复现；npm 解析到 0.0.1-rc.5 所以成功）。对策：用 npm 配合仓库内的
`package-lock.json`（`npm ci`），或在已装好 harness 的工作区内执行 `dsh plugin add` —— 其
lockfile 已锁定可用版本。这是上游 rc 阶段的发布问题，上游修复元数据后自动消失。

## 兼容性

| 插件版本 | DeepSeek Harness | 说明 |
|---|---|---|
| 0.4.6 | **0.3.0-alpha.1**、0.2.2-rc.5、0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 全部 7 个工具声明 `host: 'independent'`（补齐 `setHosts` 远端主机测试）、系统提示词补充 `retirement` 与 `interpolate: false`（补齐卸载退役测试）、统一全部工具入口（`BVID_PATTERN` + `BILIBILI_BAD_REQUEST`）与 `frames.ts` 结构化错误（`BILIBILI_FRAMES_UNAVAILABLE`）、升级依赖及 `ci.yml`/`release.yml` 至 `0.3.0-alpha.1` 与 Node 24（共 49 项单测）。 |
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

typecheck、build 与全部 49 项离线测试针对 `@deepseek-ai/*@0.3.0-alpha.1` 通过。

## 许可证

MIT，见 [LICENSE](../LICENSE)。
