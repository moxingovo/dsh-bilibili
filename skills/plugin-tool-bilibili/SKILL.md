---
name: plugin-tool-bilibili
description: Use before calling bilibili_search, bilibili_video, bilibili_subtitles, bilibili_playurl, bilibili_frames, bilibili_danmaku, or bilibili_comments — find Bilibili videos, read metadata/subtitles/danmaku/comments, fetch direct play URLs, view real video frames, and diagnose provider errors or SESSDATA config in DeepSeek Harness.
---

# B 站工具套件使用与排查指南（plugin-tool-bilibili）

插件版本：0.4.7（独立插件 `dsh-plugin-bilibili`，已针对 DeepSeek Harness 0.3.0-alpha.1 完成类型检查与离线测试，`engines.dsh` 兼容 0.1.0–0.3.x；早期版本已在 0.2.2-rc.5 / 0.2.0-rc.2 / 0.1.7-rc.2 / 0.1.6-alpha.2 上实机验证）。

## 工具总览（7 个只读工具）

- `bilibili_search`：关键词搜 B 站视频（支持 `totalrank` / `click` / `pubdate` / `dm`；未显式指定排序时风控会自动降级 `pubdate` 重试；标题已自动剥离高亮标签并解码 HTML 实体）。
- `bilibili_video`：单个视频完整元数据、互动数据、简介与分 P 列表（含每个分 P 的 `cid`）。
- `bilibili_subtitles`：提取字幕全文，支持多 P（`page` 或 `cid`）、`language`、可选 `includeTimestamps: true`（输出 `[mm:ss]` 时间轴）以及 `offset`（超 80000 字符时按提示的 `offset` 分段续读）。
- `bilibili_playurl`：取单段 mp4 直链（支持 `page` / `cid` 与 `qn`：16/32/48/64/80；返回的直链约 2 小时内有效且请求时需携带 `Referer: https://www.bilibili.com/`）。
- `bilibili_frames`：返回视频真实画面给识图模型直接"看"：
  - `mode="auto"`（默认）：调用 `/x/player/videoshot` 返回真实预览雪碧图网格及采样秒数时间戳（缺失时自动回退封面），零视频流下载、秒回。
  - `mode="extract"`：流式下载紧凑视频流（默认 480P `qn=32`，内置 100MB 实时字节保护，默认超时预算 `framesTimeoutMs=180000`）后用 `ffmpeg` 抽帧（按 `ffmpegPath` > `BILI_FFMPEG` > PATH 解析），支持 `startSec` / `endSec` 与 `count`（1–12，默认 8），支持多 P（`page`/`cid`）。**长视频务必先用字幕、弹幕或 `auto` 雪碧图定位区间，再传 `startSec`/`endSec` 精准抽帧**。
  - 执行期要求当前作用域挂载 `attachments` 且当前模型声明支持图片输入。
- `bilibili_danmaku`：5 路并发拉取整段弹幕（6 分钟 protobuf 分段 + 按 `cid` 短时缓存翻页秒回，XML 仅作兜底），支持 `page`/`cid`、`offset`/`limit`（默认 500，上限 3000）、`timeFrom`/`timeTo`、`keyword`、`mode`（1 滚动 / 4 底部 / 5 顶部），返回模式分布与高频重复统计。
- `bilibili_comments`：游标分页读评论区（`mode="hot"|"time"` + `offset`，首页自动置顶合并 `top_replies`），传 `root=rpid` + `page` 展开楼中楼。

> `bvid` 参数统一支持：裸 BV 号、`av<数字>` 号、`bilibili.com/video/BV...|av...` 链接、含标题的 `b23.tv` 与 `bili2233.cn` 官方分享短链（自动安全展开）。全部工具均为只读。

## 推荐调用工作流

1. **找视频**：用户没给 BV/av/链接时先 `bilibili_search`；目标明确直接跳过搜索。
2. **总结内容**：先 `bilibili_video` 读标题/简介/分 P，再调用 `bilibili_subtitles`（需要时间轴对齐时传 `includeTimestamps: true`；超长视频若提示 `truncated`，按返回的 `offset` 续读）。
3. **看画面细节**：先 `bilibili_frames(mode="auto")` 快速看全局雪碧图与时间戳网格；需看清小字/代码/PPT 时，锁定时间段后调用 `bilibili_frames(mode="extract", startSec=..., endSec=..., count=6)`。
4. **看观众反馈**：用 `bilibili_danmaku` 抓高频梗与时间段分布，用 `bilibili_comments` 看置顶补充、高赞评论与楼中楼。

## 常见错误码与回退

工具失败时均返回 `[CODE]` 前缀错误消息并向宿主透出结构化 `error.info.code`：

| 错误码 | 含义与处置 |
|---|---|
| `BILIBILI_RISK_CONTROL` | `-412`、`-352` 或 HTTP 412 HTML 风控（WBI `-352` 已自动刷新密钥重试一次；搜索未指定排序已自动降级 `pubdate` 重试一次）。仍失败则稍等几秒或显式换 `order=dm/pubdate`。 |
| `BILIBILI_LOGIN_REQUIRED` | `-101` 需登录 Cookie（常见于 AI 字幕、高清晰度直链）。可配置 `cookieFile`（热换 token 无需重启）或检查 `~/.dsh/.env` 的 `BILIBILI_SESSDATA`（裸值即可）。 |
| `BILIBILI_SUBTITLES_UNAVAILABLE` | 无可用字幕轨。不要重复重试，改用 `bilibili_video` + `bilibili_frames` + 弹幕/评论综合分析，并如实告知用户。 |
| `BILIBILI_NOT_FOUND` | `-404` 视频不存在或已删除。 |
| `BILIBILI_FORBIDDEN` / `BILIBILI_PLAYURL_UNAVAILABLE` | `-403` 被拒或无可用 mp4 直链。 |
| `BILIBILI_FRAMES_UNAVAILABLE` | `bilibili_frames` 不可用（未挂载 `attachments`、模型不支持识图、缺 `ffmpeg`、超 100MB 保护、无雪碧图与封面、不支持的图片格式或抽帧无产出）。按提示改用 `mode="auto"`、`bilibili_subtitles` 或配置 `ffmpegPath` / `BILI_FFMPEG`。 |
| `BILIBILI_BAD_REQUEST` | 参数非法（如无效 BV/av/短链、非数字 `root`、`endSec <= 0`、不存在的分 P `page`）。核对参数后修正。 |
| `BILIBILI_BAD_RESPONSE` / `BILIBILI_WBI_KEYS_UNAVAILABLE` | HTTP 2xx 响应非预期 JSON、短链畸形跳转，或未能从 `nav` 提取 WBI 密钥（常见于错误的反代 `baseUrl`）；检查网络或 `baseUrl`。 |
| `BILIBILI_API_ERROR` | 其它非 0 业务错误码（消息中附带具体 code 与原因），按提示调整请求。 |
| `BILIBILI_REDIRECT_REFUSED` | 拦截了跨站或带凭据重定向（凭据与 SSRF 安全保护生效）。 |
| `BILIBILI_TLS_UNTRUSTED` | **本机 HTTPS 被代理、杀软或本地加速器中间人重签**，而本运行时只信内置 CA。不要重试，给出两条出路：① 在**启动环境**导出 `NODE_EXTRA_CA_CERTS=<pem>` 或 `NODE_OPTIONS=--use-system-ca`（⚠️ 绝对不要写进 `~/.dsh/.env`，`readEnvLayer` 会直接 fatal 导致 app 无法启动）；② 将 `baseUrl` 指向自有中转/反代端点。 |
| `BILIBILI_REQUEST_FAILED` | 网络失败、超时或非 2xx HTTP 响应（瞬断已自动重试一次，消息附底层 code 如 `[ECONNREFUSED]`）。 |

- `bilibili_frames` 报 `does not declare image input`：当前模型不支持识图，改用 `bilibili_subtitles`。
- `bilibili_frames` 报 `no attachment service`：宿主未挂载附件存储；报 `ffmpeg is not available` 或超 100MB 保护：改用默认 `mode="auto"`，或配置 `ffmpegPath` / `BILI_FFMPEG`。
