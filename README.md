# Tender Night Radio · Signal 2.0

> 一间只属于你的私人电台。FM 108.0，全天候广播。

Tender Night Radio 是一个由 AI 担任 DJ 的私人音乐电台：它读你的作息、天气和曲库，挑歌、串场、讲歌背后的故事，并把每一次播出记成一张可以翻回去看的节目单。

这次是 **Signal 2.0** 的重设计：产品正式更名为 **Tender Night Radio**，界面从原来的"星空粒子 + 卡片"换成一台真正的**广播控制台**；补齐了封面、历史、歌词、搜索、对话和移动端；也修掉了流媒体、重复推荐、封面缺失这些一直在拖后腿的问题。

![Now Playing](docs/screenshots/now-desktop.jpg)

---

## Signal 2.0 这次升级了什么

- **品牌与入口**：正式更名 **Tender Night Radio**；AI 对话入口统一为 **TALK TO DJ**，DJ 会自报新台名。
- **广播控制台**：天气仪表盘、当前唱片、节目单、信号频谱、队列、最近播出和 AI 对话都在同一屏；桌面左侧机架、顶部刻度、底部 deck，机械面板质感。
- **真正可用的控件**：音量滑杆 + 静音 + 记忆音量；AI 播报开关（与设置同步）；`换一批` 追加新歌。移除了原来只有 toast 的装饰性 TUNE 旋钮。
- **AI 电台体验**：对话式点歌会把歌插到下一首并回一句话；DJ 读天气、时间段和收听历史；进度条、歌词页、节目单和播出记录都可回溯。
- **移动端**：独立布局，顶部紧凑天气、AI 区提前、频谱/天气/队列纵向排列，底部 deck + 五个 tab。
- **桌面 App**：macOS 原生 WKWebView 壳，菜单、About、离线启动页，通用 arm64 + x86_64。
- **底层修复**：`song_url` 回退 + Range 透传解决 VIP 只播 30 秒；`resolveNames` 打分匹配解决推荐 0 首/重复；批量封面和首字色块兜底。

### 升级后的界面

| 桌面 | 移动 |
| --- | --- |
| ![Queue](docs/screenshots/queue-desktop.jpg) | ![Now mobile](docs/screenshots/now-mobile.jpg) |
| ![Library](docs/screenshots/library-desktop.jpg) | ![Queue mobile](docs/screenshots/queue-mobile.jpg) |
| ![Log](docs/screenshots/log-desktop.jpg) | ![Library mobile](docs/screenshots/library-mobile.jpg) |
| ![Settings](docs/screenshots/settings-desktop.jpg) | ![Settings mobile](docs/screenshots/settings-mobile.jpg) |

歌词页：

![Lyrics](docs/screenshots/lyrics.jpg)

---

## 改造前后对比

| 维度 | 之前 | Signal 2.0 |
| --- | --- | --- |
| 视觉 | 深蓝星空、粒子烟花、居中卡片 | 近黑控制台、琥珀色信号灯、瑞士网格、真实唱片封面 |
| 信息架构 | 播放器 / 队列 / 个人三个 tab | 现在 / 队列 / 曲库 / 记录 / 设置五个视图，支持 `#/queue` 深链 |
| 播放 | 播放键 + 进度 | 封面唱盘、刻度调谐器、实时 VU、音量、AI 播报开关、迷你播放器 |
| 内容 | 当前歌曲 + 简单队列 | 当前曲目元数据、接下来队列、今晚节目单、最近播出、完整播出记录 |
| 电台感 | 背景装饰 | 天气仪表盘、节目单、信号频谱、AI 对话区、机械面板 |
| 曲库 | 无入口 | 2,000+ 首本地曲库、搜索、统计、艺人标签、直接点播 |
| 歌词 | 无 | 全屏歌词页，逐行高亮，点击"歌词"打开 |
| 对话 | 输入框 + 文本 | 对话式点歌：说"想听王菲"，DJ 把歌排到下一首并回一句话 |
| 移动端 | 缩放桌面布局 | 独立移动布局：底部导航、常驻 deck、320px 封面、可滚动内容 |
| 封面 | 大部分是占位色块 | 批量拉取网易云封面，失败回退到首字色块 |
| 流媒体 | VIP 歌曲 30 秒 / 播不出 | `song_url` 回退 + Range 透传，VIP 试听也会被识别并提示 |
| 推荐 | 偶发 0 首、重复 | 服务端统一 `resolveNames` 打分匹配、去重、本地兜底 |

改造前（原版手机界面）：

![Before](docs/screenshots/before.jpg)

---

## 直播工作台

详见 [docs/UI.md](docs/UI.md)。

- 导航靠近页面上沿显示；屏幕高度全部用于内容。封面为方形，左下红心连接网易云收藏；无歌词时聊天自动拉高。
- 横向时间轴支持悬停预览、点击固定和缩放。时间轴来自本机时区的播出记录；新增记录含实际起止与时长，旧记录缺少结束时间时会注明估算。
- 聊天消息使用数据库时间戳（含秒）。AI 每次请求附带当前歌词、播放时刻及网易云真实资料；DJ 串讲按实际歌曲生成，朗读时音乐降幅可调或关闭。
- Windows / macOS 通过 Media Session 提供封面、元数据、进度以及播放/暂停/停止/前后曲控制（浏览器与系统支持的那些）。

## Docker Compose 部署

在项目根目录将 `.env.example` 复制为 `.env`，填写需要的模型和 TTS 配置。已有 `.env` 不要覆盖。确保主机的 3001、3002 没有被本地版占用。

```sh
docker compose up -d --build
docker compose ps
# 浏览器打开 http://localhost:3001/qr-login 扫码登录，然后同步私人曲库：
docker compose exec tim-radio npm run sync:library
# 电台：http://localhost:3002/ ；查看日志：
docker compose logs -f --tail=100 tim-radio
```

- 同一容器启动电台和网易云代理，内置 FFmpeg、ffprobe，默认北京时间。服务只映射到宿主机回环地址，远程使用请通过受保护的访问方式转发两个端口，不要将私人管理接口直接暴露到公网。
- `radio-data` 命名卷在 `/var/lib/tim-radio` 保留曲库、历史、登录、提示词设置、TTS 缓存和日志；`./user` 只读挂载。首次启动不会自动导入宿主机的私人数据。换版本前备份该卷，保留卷再重建容器，不要执行 `docker compose down -v`。
- 更新：`docker compose up -d --build`。修改 `.env` 后使用 `docker compose up -d --force-recreate`。停止：`docker compose down`。模型若在宿主机，请填写容器能访问的地址，不是容器内的 localhost。

## 快速开始

要求：Node.js 22、npm、PATH 中可用的 ffmpeg 和 ffprobe；一个可用的网易云音乐账号（扫码登录）；DeepSeek / Fish Audio / OpenWeather 的 key（可选，缺省时会降级）。

```bash
git clone <your-repo> tim-radio
cd tim-radio

# 1) 主服务依赖
npm install

# 2) 网易云代理依赖
cd ncm-server && npm install && cd ..

# 3) 配置
cp .env.example .env
# 编辑 .env，填入 OPENAI_API_KEY / OPENAI_CHAT_MODEL / OPENWEATHER_* 等

# 4) 启动网易云 API 代理（终端 1）
cd ncm-server && node app.js
# 打开 http://localhost:3001/qr-login 扫码登录

# 5) 启动电台（终端 2）
PORT=3002 node server.js
# 打开 http://localhost:3002
```

也可以：

```bash
# 一条命令同时起两个服务（跨平台，Windows / macOS / Linux 都能用）
npm run start:local     # NCM :3001 + 电台 :3002

# 或者分开跑
npm run start:ncm   # 终端 1
npm start           # 终端 2，默认 3000，可用 PORT 覆盖
```

> 网易云的登录态保存在 `.ncm_cookie`。cookie 过期后，VIP 歌曲会退化成 30 秒试听；重新扫码即可。

首次启动本地曲库是空的（`tim.db` 不随仓库提交），可以用账号里的「我喜欢的音乐 / 最近播放 / 听歌排行」一键同步：

```bash
npm run sync:library    # 需要 NCM 代理已启动并已扫码登录
```

即使本地曲库为空、AI 网关暂时不可用，电台也会自动用网易云「每日推荐」开播；`/api/recommend` 与 `/api/chat` 在 AI 失败时回退到本地曲库，不会让前端卡住。

---

## 架构

```
Browser (PWA, vanilla)
   │  fetch /api/*        │  WebSocket
   ▼                      ▼
server.js  Express + ws  ── src/router.js
   │                         ├─ claude.js     OpenAI 兼容 chat：推荐 / 对话 / 串场
   │                         ├─ tts.js        OpenAI TTS 语音，磁盘缓存
   │                         ├─ weather.js    OpenWeather
   │                         ├─ ncm.js        网易云客户端
   │                         ├─ covers.js     封面 / 元数据批量缓存
   │                         └─ state.js      better-sqlite3：播放、消息、偏好
   ▼
ncm-server/app.js  (NeteaseCloudMusicApi 代理 + 扫码登录 + 流代理)
   ▼
网易云 CDN
```

### 关键接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/now` | 当前播放、节目单、天气、曲库统计 |
| POST | `/api/recommend` | 生成一批歌 + DJ 文案（返回已解析的 `items`） |
| POST | `/api/chat` | 对话式点歌，返回 `say` + `items` |
| POST | `/api/resolve` | 把 "歌名 - 艺术家" 解析成可播放歌曲 |
| GET | `/api/song-url/:id` | 解析播放地址（`song_url` 优先，失败回退 v1） |
| GET | `/api/stream/:id` | 代理音频，透传 Range，支持拖动进度 |
| GET | `/api/covers?ids=` | 批量封面 / 专辑 / 时长 |
| GET | `/api/history` | 播出历史 |
| GET | `/api/messages` | 对话记录 |
| GET | `/api/lyrics/:id` | 原文、翻译和逐行对齐的 lines |
| GET | `/api/timeline?day=YYYY-MM-DD` | 按日期查播出记录 |
| POST | `/api/radio/control` | next / now / skip / swap / move / remove / shuffle / request |
| POST | `/api/tts` | 按需合成语音（带缓存） |
| GET | `/api/library` | 曲库分页 / 搜索 |
| GET | `/api/library/stats` | 曲库统计与艺人标签 |

### 前端结构

```
pwa/
  index.html      电台、曲库、时间轴、记录和设置
  style.css       设计令牌、控制台布局、响应式断点（1399 / 900）
  app.js          状态、API、WebSocket、音频、VU、歌词、队列、快捷键
  receiver.js     直播连接、定时断开、聊天朗读
  landscape.js    夜景背景
  manifest.json   PWA
  sw.js           离线壳（缓存关闭，避免开发时缓存旧页面）
```

桌面快捷键：`Space` 连接或断开本机收听，`/` 聚焦请求框，`1` / `2` / `3` 用于右侧面板（不可用面板无效）。

---

## 配置

`.env` 中常用项：

```ini
PORT=3002              # 主服务端口
NCM_PORT=3001          # NCM 代理端口（默认 3001，不要和 PORT 共用）
NCM_API_BASE=http://localhost:3001

# 对话 / 选歌 —— 独立的 base URL + key + 模型
OPENAI_CHAT_BASE_URL=https://api.openai.com/v1
OPENAI_CHAT_API_KEY=...
OPENAI_CHAT_MODEL=gpt-4o-mini
# 语音播报 —— 另一套独立的 base URL + key + 模型
OPENAI_TTS_BASE_URL=https://api.openai.com/v1
OPENAI_TTS_API_KEY=...
OPENAI_TTS_MODEL=gpt-4o-mini-tts
OPENAI_TTS_VOICE=alloy
OPENWEATHER_API_KEY=...
# 广东惠州在没有 OpenWeather 密钥时使用中央气象台的惠州实况。
OPENWEATHER_CITY=Huizhou,CN
OPENWEATHER_LANG=zh_cn
```

- OpenAI（或任意 OpenAI 兼容网关，改 `OPENAI_CHAT_BASE_URL`）负责 DJ 文案与歌单；没有 key 时不推荐。
- OpenAI TTS（`POST /v1/audio/speech`）负责语音播报；没有 `OPENAI_API_KEY` 时只显示文字。
- 外部 API 若需要代理，在启动脚本里设置 `HTTPS_PROXY` / `HTTP_PROXY`；`ncm-server` 与本地回环请加入 `NO_PROXY`。

---

## 设计

这次的方向叫 **Signal**：一台深夜广播控制台。黑胶、调谐刻度、VU 表、节目单、播出流水——都是电台真实存在的物件，只是被重新排进了一套克制的瑞士网格。

- 近黑底 `#07080a`，骨白字 `#ede7db`，琥珀信号 `#e8a13c`，只在"正在发生"的地方出现。
- 标题用 DIN Alternate / PingFang SC，元数据用 SF Mono；数字和英文小标全部大写字距拉开。
- 桌面：70px 机架侧栏、60px 顶栏、44px 调谐器、440px 封面、340px 队列、70px 请求台。
- 移动：封面降到 300px，标题 36–46px，VU 隐藏，底部导航 + 迷你播放器，正文从 900px 折叠线开始。
- 所有视图共用同一套排版骨架，切换视图时只换内容，不换"电台"的感觉。

更完整的设计说明、三个方向的对比和 Behance 参考见 [docs/DESIGN.md](docs/DESIGN.md)。

---

## macOS 桌面 App

`desktop/` 是一个原生 Swift + WKWebView 壳，把 Signal 2.0 装进一个真正的 macOS 窗口，不重写前端。

```bash
cd desktop
./build.sh          # 需要 Xcode Command Line Tools
```

产物是 `app-macos/dist/Tender Night Radio.app`（arm64 + x86_64 通用）、`.zip` 和 `.dmg`。装好后拖进「应用程序」即可；它打开本机 `http://localhost:3002/`，主服务没启动时会显示一个「启动电台服务」页面。详细说明见 [desktop/README.md](desktop/README.md)。

## 已知限制

- 网易云需要扫码登录；VIP 歌曲在没有有效 cookie 时只能试听 30 秒。
- 浏览器自动播放策略要求第一次播放由用户手势触发；之后 TTS 和下一首才能自动接上。
- 播放地址依赖网易云接口，个别版权歌曲会返回空；界面会 toast 提示，不会卡死。
- 歌词按 LRC 时间戳逐行配对；网易云没有提供译文的行只显示原文。
- 曲库 / 播放记录 / 对话都存在本地 `tim.db`，不随仓库提交。第一次启动会建空库；把原来的 `tim.db` 放到项目根目录即可恢复历史，或运行 `npm run sync:library` 从网易云账号同步曲库。
- 这是一个单用户、本机运行的个人电台；没有多用户鉴权。

---

## 参考

- 用户提供的 UI/UX 参考方向：<https://www.behance.net/galleries/ui-ux>
- 音乐播放器项目检索：<https://www.behance.net/search/projects?search=music%20player>
- 原项目：Tim'Radio（Signal 1.0）；Signal 2.0 起更名为 Tender Night Radio

## 发布前

- `user/taste.md`、`user/routines.md` 是真实口味与作息；公开仓库前请改成示例，或把 `user/` 加入 `.gitignore`。
- `docs/screenshots/` 里是真实收听记录、天气和对话；公开前可以换成示例数据重新截图。
- `.env`、`.ncm_cookie`、`tim.db`、`logs/` 都不要提交。

## License

沿用原项目的授权方式；仓库未附 LICENSE 文件，发布前请确认。
