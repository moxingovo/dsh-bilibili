# 发布指南 / Release Guide

把 `dsh-plugin-bilibili` 发布到 GitHub（带 `.tgz` 产物）与 npm 官方源的标准流程。

**GitHub Release 是 tag 驱动的**：本地打 tag → push → CI 自动跑验证、打包、建 Release；随后仍需手动将包发布到 npm 官方源（`release.yml` 不自动执行 `npm publish`）。

## 0. 发布前自查（每次都要过一遍）

- 只提交 **dsh-bilibili 独立仓库目录** 里的内容，不要在包含多个插件仓库的父目录初始化 git。
- `node_modules/` 在 `.gitignore` 里，不要用 `git add -f` 把它带上去。
- ⚠️ **`package.json` 不能带 BOM**：harness 解析插件清单时按 UTF-8 读取该文件，带 BOM 会导致插件挂载失败。编辑后可用以下命令确认头三字节不是 `239 187 191`：
  ```powershell
  node -e "const b=require('fs').readFileSync('package.json');console.log(b[0],b[1],b[2])"
  ```
- `~/.dsh` 下的 `BILIBILI_SESSDATA` 与任何 Cookie/密钥文件永远不会进入本项目。
- 提交前确认 `git status --short` 干净、无本机绝对路径泄漏，且所有暂存均按明确路径执行（**禁止 `git add .` 或 `git add -A`**）。

## 1. 改版本号与同步文档（顺序不能颠倒）

1. 更新 `package.json` 的 `version`（可用 `npm version <x.y.z> --no-git-tag-version` 同步 `package-lock.json`）。
2. 在 `CHANGELOG.md` **顶部**新增一节，标题必须严格等于 `## <version>`（例如 `## 0.5.5`），供 Release CI 截取正文。
3. 同步更新 `skills/plugin-tool-bilibili/SKILL.md`、`README.md` 与 `docs/README.zh.md` 中的版本号、测试条数、工具清单与错误码表。

## 2. 本地验证与 Pre-Tag 门禁

```powershell
cd path/to/dsh-bilibili

git fetch origin --tags
npm ci --registry=https://registry.npmjs.org/
npm run typecheck   # 覆盖 src/ 与 tests/
npm run build       # 产物输出至 lib/，随提交一起更新
npm test            # 100 项离线测试（HTTP mock + 本地回环）

# 提前校验 npm 登录状态与真实打包清单（防止先推 Tag 后发包失败）
npm whoami --registry=https://registry.npmjs.org/
npm pack --dry-run --registry=https://registry.npmjs.org/
```

确认 `npm pack --dry-run` 包含 `lib/`、`skills/`、`cordis.patch.yml`、`CHANGELOG.md`、`README.md`、`LICENSE`、`package.json`，且不包含 `README.zh.md`、`.env`、Cookie/密钥文件、临时文件或 `*.tgz`。

## 3. 安全暂存、打 tag 并推送 GitHub

```powershell
cd path/to/dsh-bilibili
git status --short
git add .github/workflows/ci.yml .github/workflows/release.yml src lib tests skills docs package.json package-lock.json tsconfig.json tsconfig.typecheck.json cordis.patch.yml CHANGELOG.md README.md RELEASE.md
git --no-pager diff --cached --stat
git commit -m "release: v0.5.6 — <一句话说明>"
git tag v0.5.6
git push origin main
git push origin v0.5.6
```

推上去之后 `.github/workflows/release.yml` 会依次执行 `npm ci`、`npm test`、`npm run typecheck`、`npm run build`、`npm pack` 并按 `CHANGELOG.md` 首节创建带 `.tgz` 附件的 GitHub Release。

## 4. 发布到 npm 官方源与线上验收

始终显式指定 `--registry=https://registry.npmjs.org/`，避免本机镜像配置导致只读报错：

```powershell
npm publish --access public --registry=https://registry.npmjs.org/
npm view dsh-plugin-bilibili version readmeFilename --registry=https://registry.npmjs.org/
```

确认线上 `version` 等于目标版本且 `readmeFilename` 为 `README.md`。若账号开启 2FA，请在交互终端执行 `npm publish` 完成浏览器确认。

### 兜底：CI 不可用时手工发 GitHub Release

```powershell
npm pack --registry=https://registry.npmjs.org/   # 产出 dsh-plugin-bilibili-<version>.tgz
```

在仓库页 **Releases → Draft a new release** → 选/建 tag `v<version>` → 贴 `CHANGELOG.md` 对应小节 → 上传 `.tgz` → **Publish release**（随后删除本地 `.tgz`）。

## 5. 仓库首页与上架

**About**（上限 350 字符）：

> Unofficial DeepSeek Harness plugin: Bilibili video search, metadata, subtitles, play URLs, real
> video frames, full danmaku & comments (bilibili_search / video / subtitles / playurl / frames /
> danmaku / comments). 非官方社区插件。

**Topics**：`ai-agent` `bilibili` `deepseek` `deepseek-harness` `dsh-plugin` `llm-tools`

## 6. 版本线备忘

- `0.1.x`：基础 search / video / subtitles。
- `0.2.0`–`0.2.4`：`bilibili_playurl` 与多模态 `bilibili_frames`（`0.2.3` 起自声明 `bilibili-frames` 消息来源 kind）。
- `0.3.0`–`0.4.5`：`bilibili_danmaku` / `bilibili_comments`、多 P、雪碧图、并发去重取消隔离、模块化拆分与英文首页防呆。
- `0.4.6`–`0.4.7`：DeepSeek Harness `v0.3.0-alpha.1` 适配（`host: 'independent'`、`retirement`、`engines.dsh`、`HarnessError` + `[CODE]` 贯通、TLS 中间层诊断、全仓含测试类型检查与 `bilibili_frames`/Provider 加固）。
- `0.4.8`：DeepSeek Harness `v0.4.0-alpha.1` 适配（`engines.dsh` 放宽至 `<0.5.0-0`、补齐 `0.4.0` 与 `cordis@4.2.2-alpha.x` / `schemastery@3.20.2-alpha.x` prerelease peers、升级 `devDependencies` 与锁文件、收紧 `BilibiliErrorCode` 强类型联合并补齐运行时自解释提示、精简运行期 `SKILL.md` 并补充 `0.3.0-rc.3+` Chat 模式白名单提示）。
- `0.5.0`：全链路登录态隔离缓存与并发去重、短链缓存、`view_points` 章节与字幕时间过滤、长视频雪碧图选图与 360P 降级、搜索补印 `mid` 及可选非敏感 `stateFile` 握手持久化。
- `0.5.1`：适配 DeepSeek Harness `v0.4.0-rc.1`（`MessageSourceMap` 迁至 `@deepseek-ai/dsh-llm/types`、`cordis@~4.3.0`、`schemastery@~3.21.0`），并加固媒体 CDN 白名单、流式字节上限、HTTPS 凭据约束、短链 HTTPS 升级、`danmakuCache` 凭据隔离及 `ffmpeg` 子进程最小环境变量。
- `0.5.2`：基于真网与 DeepSeek Harness `0.4.0-rc.1` 桌面端实机端到端验证，修复官方白名单 `http:` 封面升级、协议相对 `//` 封面规范化、`playurl` `backup_url` 候选链回退（`downloadExtractStream`）与 `-101` 文案偏差，贯通 `allowedMediaHosts` 反代配置，补齐不可信 UGC 防间接提示词注入边界、`stateFile` `0o600` 权限、Chrome 142 默认 UA 及 CI `lib/` 防漂移门禁。
- `0.5.3`：多轮逐行审计与独立复审收口：`~/` 路径展开、60s `downloadTimeoutMs`、短链 `AV1` 防劫持与并发去重、搜索/评论/雪碧图/Proto3 协议字段修正、`*-mirrorakam.akamaized.net` 收窄与 `allowedMediaHosts` 校验、`stateFile` 防滑动续期与风控磁盘清除、`v_voucher`/限流码、`/nav` 仅容 `-101`、分数 `ffmpeg` fps 与 `maxImages` 钳制、CommonMark 与视觉 UGC 边界、排除悬空 `*.map` 及 Release CI Tag/版本校验（83 项单测）。
- `0.5.4`：逐行审计 + 独立红队二轮对抗复审 + DSH `0.4.0-rc.1` 7/7 真网实机全绿：根治 Protobuf `skipField` `+=` 求值失步与 `HTTP 304` 弹幕空分片误拒、`frames.ts` 分 P 兜底与 2 路并发/同视频下载去重、`stateFile` 读盘竞态与 `wx` 写入、弹幕熔断/0 弹幕缓存/匿名 `list.so` 补全、双通道 `credentialScope` 与取消安全限流冷却、分场景 `browserHeaders`、URL 优先链接解析、`sourceMap: false` 及 `engines.node >=24.0.0`（93 项单测）。
- `0.5.5`：适配 DeepSeek Harness `v0.4.1-alpha.1`（补齐 `dsh-* >=0.4.1-0`、`cordis >=4.3.1-0`、`schemastery >=3.21.1-0` `peerDependencies` 预发布区间消除 `npm` `ERESOLVE` 冲突，升级 `devDependencies`/锁文件至 `0.4.1-alpha.1`、`cordis@~4.3.1-alpha.1` 与 `schemastery@~3.21.1-alpha.1`，同步防漂移单测与双语文档；93 项离线单测全绿并在 Desktop `0.4.1-alpha.1` PTC 完成 7/7 真网实机验证）。
- `0.5.6`：`bilibili_playurl` 支持已登录非大会员通过 DASH（`fnval=16`）获取 1080P 音视频分离流（PR #6），保持 `<= 720P` 与未登录回退单文件 MP4；加固 `video`/`audio` 双轨媒体白名单提权、目标 `qn` 选轨防越级、风控不重试与包根导出（100 项离线单测 + DSH `0.4.1-alpha.1` PTC 与真实 `ffmpeg` 合流实机通过）。
- 动工具参数或返回结构前先看 `skills/plugin-tool-bilibili/SKILL.md` —— 它和 `README.md`、`docs/README.zh.md`、`tests/` 一起构成对模型/用户的契约，须同步更新。
