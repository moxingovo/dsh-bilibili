---
name: plugin-tool-bilibili
description: Cross-tool workflow for Bilibili video research, frame inspection, and fallback strategy in DeepSeek Harness.
---

# B 站工具套件跨工具策略（plugin-tool-bilibili）

1. **检索与总结**：用户未提供 BV/av/链接时先用 `bilibili_search`；内容总结先调 `bilibili_video` 读分 P 与元数据，再调 `bilibili_subtitles`（需时间轴传 `includeTimestamps: true`，截断时按返回的 `offset` 续读）。
2. **查看视频画面**：先调 `bilibili_frames(mode="auto")` 快速看预览雪碧图网格与采样时间戳定位区间，仅在需看清小字/代码/PPT 且已锁定 `startSec`/`endSec` 后再调 `mode="extract"`，避免对长视频盲目整片抽帧。
3. **观众反馈**：用 `bilibili_danmaku` 抓高频梗与时间段分布，用 `bilibili_comments` 看置顶补充、高赞评论并传 `root=rpid` 展开楼中楼。
4. **无字幕回退**：遇 `BILIBILI_SUBTITLES_UNAVAILABLE` 勿重复重试，改结合 `bilibili_video`、`bilibili_frames`、`bilibili_danmaku`、`bilibili_comments` 综合分析并如实告知用户。
