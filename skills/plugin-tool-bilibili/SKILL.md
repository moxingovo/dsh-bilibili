---
name: plugin-tool-bilibili
description: Use before calling bilibili_search, bilibili_video, bilibili_subtitles, bilibili_playurl, bilibili_frames, bilibili_danmaku, or bilibili_comments — find Bilibili videos, read metadata/subtitles/danmaku/comments, fetch direct play URLs, view real video frames, and diagnose provider errors or SESSDATA config in DeepSeek Harness.
---

# B 站工具套件使用与排查指南（plugin-tool-bilibili）

插件版本：0.4.2（独立插件 `dsh-plugin-bilibili`，已在 DeepSeek Harness 0.2.0-rc.2 / 0.1.7-rc.2 / 0.1.6-alpha.2 上验证）。

## 工具总览（7 个只读工具）

- `bilibili_search`：关键词搜 B 站视频（支持 `totalrank` / `click` / `pubdate` / `dm`；未显式指定排序时 `-412` 风控会自动降级 `pubdate` 重试）。
- `bilibili_video`：单个视频完整元数据、互动数据、简介与分 P 列表（含每个分 P 的 `cid`）。
- `bilibili_subtitles`：提取字幕全文，支持多 P（`page` 或 `cid`）、`language` 与可选 `includeTimestamps: true`（输出 `[mm:ss]` 时间轴，便于与弹幕/抽帧对齐）。
- `bilibili_playurl`：取单段 mp4 直链（支持 `page` / `cid` 与 `qn`：16/32/48/64/80）。
- `bilibili_frames`：返回视频真实画面给识图模型直接"看"：
  - `mode="auto"`（默认）：预览雪碧图（缺失时回退封面），零下载、秒回。
  - `mode="extract"`：下载紧凑视频流（默认 480P `qn=32`，内置 100MB 体积保护）后用 `ffmpeg` 抽帧（按 `ffmpegPath` 插件配置 > `BILI_FFMPEG` 环境变量 > PATH 解析），支持 `startSec` / `endSec` 时间区间与 `count`（1–12，默认 8），支持多 P（`page`/`cid`）。
  - 执行期要求当前作用域挂载 `attachments` 且当前模型声明支持图片输入。
- `bilibili_danmaku`：拉取整段弹幕（6 分钟 protobuf 分段，XML 仅作兜底），支持 `page`/`cid`、`offset`/`limit`（默认 500，上限 3000）、`timeFrom`/`timeTo`、`keyword`、`mode`（1 滚动 / 4 底部 / 5 顶部），返回模式分布与高频重复统计。
- `bilibili_comments`：游标分页读评论区（`mode="hot"|"time"` + `offset`），传 `root=rpid` + `page` 展开楼中楼。

> `bvid` 参数统一支持：裸 BV 号、`bilibili.com/video/BV...` 链接、含标题的 `b23.tv` App 分享短链（插件自动展开）。不能做任何写操作（发弹幕/评论等）。

## 推荐调用工作流

1. **找视频**：用户没给 BV/链接时先 `bilibili_search`；目标明确直接跳过搜索。
2. **总结内容**：先 `bilibili_video` 读标题/简介/分 P，再调用 `bilibili_subtitles`（需要时间轴对齐时传 `includeTimestamps: true`）。
3. **看画面细节**：先 `bilibili_frames(mode="auto")` 快速看全局预览图；需看清小字/代码/PPT 时，先用字幕或弹幕定位时间段，再调用 `bilibili_frames(mode="extract", startSec=..., endSec=..., count=6)`。
4. **看观众反馈**：用 `bilibili_danmaku` 抓高频梗与时间段分布，用 `bilibili_comments` 看高赞评论与楼中楼。

## 常见错误码与回退

| 错误码 | 含义与处置 |
|---|---|
| `BILIBILI_RISK_CONTROL` | `-412` 风控。未显式指定排序时已自动降级 `pubdate` 重试一次；仍失败则稍等几秒重试或显式换 `order=dm/pubdate`。 |
| `BILIBILI_LOGIN_REQUIRED` | `-101` 需登录 Cookie（常见于 AI 字幕、高清晰度直链）。可配置 `cookieFile`（每次请求实时重读，换 token 无需重启）或检查 `~/.dsh/.env` 的 `BILIBILI_SESSDATA`（仅填裸值，插件自动补 `SESSDATA=`）。 |
| `BILIBILI_SUBTITLES_UNAVAILABLE` | 无可用字幕轨。不要重试，改用 `bilibili_video` + `bilibili_frames` + 弹幕/评论综合分析，并如实告知用户。 |
| `BILIBILI_NOT_FOUND` | `-404` 视频不存在或已删除。 |
| `BILIBILI_FORBIDDEN` / `BILIBILI_PLAYURL_UNAVAILABLE` | `-403` 被拒或无可用 mp4 直链。 |
| `BILIBILI_REDIRECT_REFUSED` | 出现重定向被拒（凭据安全保护生效）。 |
| `BILIBILI_REQUEST_FAILED` | 网络失败/超时，最多重试一次；若本机存在 TLS 中间层，宿主需以启动环境 `NODE_OPTIONS=--use-system-ca` 运行（**不要**写进 `~/.dsh/.env`）。 |

- `bilibili_frames` 报 `does not declare image input`：当前模型不支持识图，改用 `bilibili_subtitles`。
- `bilibili_frames` 报 `no attachment service`：宿主未挂载附件存储；报 `ffmpeg is not available` 或超 100MB 保护：改用默认 `mode="auto"`，或配置 `ffmpegPath` / `BILI_FFMPEG`（安装后下次调用自动识别，无需重启）。
