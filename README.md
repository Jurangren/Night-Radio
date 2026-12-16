# 和纱的深夜电台 · Kazusa Night Radio

一个私人 AI 音乐电台，基于 Tender Night Radio：从网易云获取音乐，结合天气、作息和收听偏好自主排歌，陪你聊天、点评作品，并可用浏览器朗读 DJ 播报。包含同步双语歌词、播出时间轴和历史、可编辑提示词及独立 TTS 音量。

> 这是通用发布版本，不包含私人账号信息、真实听歌记录、个人作息、口味配置或历史截图。示例提示词和 `user/*.md` 仅作模板，请按自己的喜好修改。

## 主要功能

- 透明悬浮导航；左侧封面与收藏，右侧歌词、对话与播放列表，支持面板独立展开。
- 连续音频直播流、预加载与无缝切歌；常规排歌优先 3 首收藏配 1 首个性化新发现。
- 全天时间轴、悬停预览、缩放与滑动曲目卡片；播出历史和开播时间。
- 聊天点歌和队列控制、DJ 开场点评、作品和角色关联、网易云热评线索。
- 歌词翻译与可选的日语配音；总音量和独立人声增益（0–300%）；热加载设置。
- 「设置 → 编辑提示词」可修改角色、开场点评、日常聊天、排歌等类别。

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
git clone https://github.com/Jurangren/Night-Radio.git
cd Night-Radio

# 1) 主服务依赖
npm install

# 2) 网易云代理依赖
cd ncm-server && npm install && cd ..

# 3) 配置
cp .env.example .env
# 编辑 .env，填写模型、语音和天气配置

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

首次扫码登录后，在项目根目录执行 `npm run sync:library` 同步曲库。

## 目录

- `server.js`、`src/`：电台 API、AI 编排、音频预加载、调度与资料获取。
- `ncm-server/`：网易云 API 代理及登录。
- `pwa/`：可安装的 PWA 前端与时间轴。
- `prompts/`、`user/`：默认提示词和可编辑示例。
- `test/`：Node 标准测试；`npm test` 运行。
- `desktop/`：macOS 原生外壳。

## 注意事项

- `.env`、`.ncm_cookie`、`runtime.json`、`tim.db` 属于本地私密文件，已忽略，不应提交。不要直接将私人 API 暴露到公网，请配置访问认证或受保护的转发。
- 此项目为个人本地使用设计，没有用户鉴权。模型、TTS、天气与网易云接口的可用性取决于网络和账号权限。
- 尊重作品版权及网易云账号的使用规则。项目沿用原 Tender Night Radio 项目的授权方式，未附独立 LICENSE 文件。
