# Mutsumi

[English](./README.md) | **简体中文**

[![GitHub release](https://img.shields.io/github/v/release/Jhamtan/Mutsumi?include_prereleases)](https://github.com/Jhamtan/Mutsumi/releases)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](./LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

Mutsumi 是一款面向 Windows、macOS 与 Linux 的本地优先桌面日记应用。已保存的日记正文和图片
存放在受密码保护的日记本中，并以 AES-256-GCM 加密。应用还提供行程规划、可导出为 Wallpaper
Engine 网页壁纸的照片墙，以及 Mortis 音乐工作区。

写日记、导入和播放本地音乐都可以离线完成。应用没有账号服务器、同步或遥测；可选的 GitHub
更新、访问哔哩哔哩公开音频以及通过 LRCLIB、网易云音乐与 QQ 音乐进行的在线歌词检索会使用网络。

## 功能特性

### 主页空间

展示当前登录用户的问候语，并提供行程、照片墙、日记本与设置的快捷入口，与工作区
其余页面共用同一套主题表面。

### 账号与会话

- 本地注册与登录，密码使用 bcrypt 哈希；登录身份由主进程会话确认，而不是依赖
  `localStorage`。
- 可选的「记住我」借助系统钥匙串（`safeStorage`）保存账号。已保存的密码不会回传给
  渲染进程，且在系统加密不可用时不会降级为明文保存。
- 系统锁屏或关机（Windows、macOS）时会话自动注销；Linux 还会在挂起与关机时注销，
  通过 `dbus-monitor` 监听 FreeDesktop / GNOME / Cinnamon / MATE / Xfce 的锁屏信号。

### 加密日记本与日记

- 每个日记本都用 scrypt + AES-256-GCM，把各自独立的 256 位随机数据密钥封装在日记本
  密码之下。
- 日记正文与图片加密时带有逐条目的附加认证数据（AAD）。密钥只在日记本解锁期间存在
  于主进程内存中，锁屏、注销与页面跳转时立即清除。
- 日记本支持重命名，也支持在再次输入密码后永久删除；删除会一并清理该日记本的本地
  草稿与草稿图片。

### Markdown 编辑器

支持分栏编辑与预览、源码模式、插入图片、基于 markdownlint 的格式化操作，以及内置
语法速查。预览 HTML 在渲染前会经 DOMPurify 净化。

### 本地草稿

编辑器按「账号 / 日记本 / 条目」恢复草稿，输入停顿后自动保存，保留所选时间与草稿
图片引用，并在离开或刷新时冲刷未保存的修改。丢弃草稿需要二次确认，且不会删除已保存
的日记。

> 草稿存放于**未加密的 `localStorage`**，与加密的日记数据库和备份相互独立。请在
> 可信设备上使用 Mutsumi。

### 行程规划

- 独立的列表页、行程图页与编辑页。
- 行程图展示起点 / 途经点 / 终点、交通箭头、到达与出发时刻以及停留时长；标题即行程
  名称，副标题使用出发地的当地日历日期。
- 点击行程图即可在弹窗中编辑名称、地点与行程段；右上角控件可添加途经点。
- 被放弃的行程可以恢复或永久删除；同一次登录会话内，侧边栏会回到最后一次有效的行程
  子页面。

### 照片墙

上传照片以及可选的人物前景抠图，分页预览滚动的墙面，并导出为 Wallpaper Engine
网页壁纸压缩包。

### Mortis 音乐播放器

在主页选择 **「切换到Mortis」**，或在**设置**中双向切换 Mortis 与 Mutsumi。有播放队列时，
切换工作区不会中断播放；重启后会恢复队列与播放进度，但不会自动播放。

- 支持导入本地音频文件、扫描文件夹，且不修改原件。可搜索曲库、批量播放或移除曲目、
  管理歌单和「我喜欢」，以及重播或清空最近播放记录。
- 支持按关键词、BV 号或视频链接、合集、收藏夹查找哔哩哔哩公开音频，并按时长筛选。
  试听选中的分 P 后可保存到歌单，也可从应用打开源视频。
- 哔哩哔哩搜索结果与已保存曲目会展示标准化后的原歌名、翻译歌名与歌手；原标题会截断
  保留，可悬停查看完整标题并点击打开源视频。可在搜索结果、曲库、歌单、播放历史或
  播放栏中编辑原歌名、翻译歌名与歌手；手动校正会被标记，后续自动解析不会覆盖。
- 播放曲目时检索并显示同步歌词。歌词按曲目缓存在 SQLite 中，已命中的缓存、纯音乐
  标记和手动歌词会跳过自动网络请求；检索会先读取缓存，再在后台依次尝试 LRCLIB，
  仅在其无结果或失败时回退到网易云音乐与 QQ 音乐。歌词面板会跟随播放高亮并滚动、
  点击歌词可跳转进度、显示译文、切换歌词源或调整关键词、粘贴或导入 LRC 文本以及
  标记纯音乐；自动检索不会覆盖手动保存的歌词。编辑曲目的原歌名、翻译歌名或歌手会
  立即重试先前失败的检索；手动歌词变更会同步到同一账号的其他窗口；切换曲目会中止
  过期的后台检索，多源串行检索最长在 20 秒后停止。
- 在 **Mortis → 设置 → 音乐文件存储目录** 查看当前目录，或将受管理的音乐和试听缓存移动
  或复制到其他本地磁盘。

Mortis 目前列在[未发布变更](./CHANGELOG.md#unreleased)中，可从当前源码构建体验。
存储说明及播放测试见[音乐功能指南](./docs/music-backend.md)。

### 日记备份

把一个日记本（含其已保存的图片）导出为加密且带版本号的 `.zip` 归档；导入时会在当前
账号下新建一个已解锁的日记本，不会覆盖已有数据。

### 外观与多语言

提供浅色、深色与跟随系统三种外观模式，本地持久化，并同时作用于应用外壳与 Element
Plus 组件。界面提供完整的中文与英文，可在运行时切换。

### 托盘、窗口与更新

- 托盘图标，以及会被记住的关闭策略：最小化到托盘或直接退出。
- 启动时恢复上次的窗口尺寸。
- 面向 GitHub Releases 的更新检查：「关于」卡片支持手动检查，启动时也会自动检查（可关闭）。
  支持应用内更新的版本会显示下载进度，也可以转到后台继续下载。Windows 版本中，点「稍后」或
  关闭已下载提示后，同一版本不会重复弹窗；下次正常退出时会尝试安装更新，但不会自动重启。
  如果关闭窗口只是缩到托盘，请从托盘菜单选择「退出」。也可以在「设置 → 关于与更新」中主动安装。
  其他支持应用内更新的版本需要主动开始安装；macOS 未签名版本会提示前往发布页手动下载安装。

## 技术栈

| 领域       | 选型                                                                          |
| ---------- | ----------------------------------------------------------------------------- |
| 应用外壳   | Electron + [electron-vite](https://electron-vite.org/)                        |
| 界面       | Vue 3（组合式 API）+ TypeScript、Element Plus、UnoCSS                         |
| 状态与路由 | Pinia、Vue Router（hash 模式）                                                |
| 持久化     | Sequelize + sequelize-typescript，数据库为 SQLite（`sqlite3`）                |
| 加密       | `bcryptjs`、Node `crypto` 的 scrypt + AES-256-GCM                             |
| 内容处理   | `marked` + `DOMPurify`、`markdownlint`、`zod`                                 |
| 桌面能力   | `electron-store`、`electron-log`、`electron-updater`、`yazl`/`yauzl`、`sharp` |
| 测试       | Vitest + `@vue/test-utils` + jsdom，另有 `node --test` 回归测试               |
| 打包       | electron-builder（NSIS、DMG/ZIP、AppImage/snap/deb）                          |

## 环境要求

- Node.js 22+ 与 npm 10+（项目在 Node 22、npm 10 下验证）。
- `npm install` 会执行 `electron-builder install-app-deps`，针对 Electron 运行时重建
  原生模块（`sqlite3`、`sharp`）。在没有预编译产物的平台上可能需要 C++ 构建工具链。

## 本地开发

```bash
# 安装依赖（同时为 Electron 重建原生模块）
npm install

# 启动开发环境（热更新）
npm run dev

# 生产构建：打包主进程 / 预加载 / 渲染进程，然后做全量类型检查
npm run build

# 预览生产构建
npm start
```

| 脚本                      | 说明                                                         |
| ------------------------- | ------------------------------------------------------------ |
| `npm run dev`             | 带热更新的开发模式                                           |
| `npm start`               | 预览已构建的应用                                             |
| `npm run build`           | `electron-vite build` + 全量类型检查                         |
| `npm run icons`           | 由 `resources/icon.png` 重新生成 `build/icon.{ico,icns,png}` |
| `npm run typecheck`       | 检查主进程、渲染进程与测试工程的类型                         |
| `npm run lint`            | ESLint                                                       |
| `npm run format`          | Prettier                                                     |
| `npm run test:unit`       | Vitest 单元测试                                              |
| `npm run test:security`   | 隔离运行的安全测试（单 worker）                              |
| `npm run test:regression` | CommonJS 回归测试                                            |
| `npm test`                | 单元测试 + 回归测试                                          |
| `npm run test:coverage`   | 覆盖率测试（已覆盖模块为 90% 阈值）                          |

未打包运行时使用独立的用户数据目录：主进程会把应用名改为 `mutsumi-dev`，并把
`userData` 指向单独目录（Windows 下为 `%APPDATA%\mutsumi-dev`），因此调试期间的窗口
尺寸、快捷方式与“记住账号”不会污染新安装的正式版本。

## 打包

```bash
# 免安装包，快速验证用
npm run build:unpack

# 各平台安装包
npm run build:win     # NSIS 安装包，x64
npm run build:mac     # DMG + ZIP
npm run build:linux   # AppImage、snap、deb
```

打包配置位于 `electron-builder.yml`（`productName: mutsumi`、
`appId: com.mutsumi.app`）。上述脚本均带 `--publish never`，只在本地产出产物。打包后
的应用只包含构建产物、资源、许可证与生产依赖，不含开发用的 SQLite 数据库与工作区
文件。

`.github/workflows/release.yml` 会在 `v*` 标签上分别于 `windows-latest`
（`--win --x64`）、`macos-latest`（`--mac --arm64`）与 `ubuntu-latest`
（`--linux AppImage deb --x64`）构建同类产物，并连同 `SHA256SUMS.txt` 一起发布到
GitHub Release。CI 不构建 snap，因为需要构建机上有 snapcraft。

## 下载与安装

请前往 [**GitHub Releases**](https://github.com/Jhamtan/Mutsumi/releases) 下载对应
平台的安装包：

| 平台                   | 文件                                                      | 说明                                              |
| ---------------------- | --------------------------------------------------------- | ------------------------------------------------- |
| Windows（x64）         | `mutsumi-<版本号>-setup.exe`                              | NSIS 向导式安装，可自选安装路径，桌面快捷方式可选 |
| macOS（Apple Silicon） | `mutsumi-<版本号>.dmg`                                    | 另附自动更新使用的 `arm64-mac.zip`                |
| Linux（x64）           | `mutsumi-<版本号>.AppImage`、`mutsumi_<版本号>_amd64.deb` | CI 不构建 snap，需要时用 `npm run build:linux`    |

Intel 芯片的 Mac 不在发布范围内；如需 x64 安装包，请在 Intel 机器上执行
`npm run build:mac` 自行构建。

每次发布都会同时提供 `SHA256SUMS.txt`。把下方命令中的 `downloaded-installer` 换成
实际下载的文件名，再将输出的 SHA-256 与清单中该文件对应的值比较。无需下载其他平台的安装包。

```sh
sha256sum "downloaded-installer"      # Linux
shasum -a 256 "downloaded-installer"  # macOS
certutil -hashfile "downloaded-installer" SHA256  # Windows
```

> [!IMPORTANT]
> **macOS 版本为未签名、未公证（notarized）的构建。** 它没有附带 Apple Developer ID，
> 因此首次打开时 Gatekeeper 会拦截，并提示「Apple 无法验证 "mutsumi" 是否包含恶意
> 软件」（较旧版本可能提示「"mutsumi" 已损坏」）。这是未签名构建的正常表现，并不代表
> 下载文件损坏——但同时也意味着 macOS 并未替你校验过这个二进制。

如需打开未签名构建，任选一种方式：

1. **系统设置**：先尝试打开一次应用，然后进入
   **系统设置 → 隐私与安全性**，向下滚动到安全性一栏，为 Mutsumi 点击
   **仍要打开**，用触控 ID / 密码确认后再次打开应用。
2. **终端**：清除隔离属性后正常启动：

   ```bash
   xattr -cr /Applications/mutsumi.app
   ```

   若安装到了其他路径，请替换为实际路径。直接从挂载的 DMG 中运行的副本也可用同样
   命令处理。

为所有用户安装时，Windows 安装器推荐 `Program Files\Mutsumi`，但也可以选择其他本地目录。
首次安装时，若所选目录已有无关文件，安装器会使用其下的 `Mutsumi` 子目录；若该子目录也被无关文件占用，请另选位置。
应用内更新会复用已验证的原安装目录和安装范围。如需迁移，请手动运行安装器，保持同一安装范围并另选目录。
新程序文件写入成功后，安装器会先清理原目录中已验证的程序文件，再更新安装记录。已修改文件、无关文件和用户数据不受影响。
全用户安装或升级时，Windows 仍可能要求管理员授权。

Windows 版本同样未签名，首次运行时 SmartScreen 可能提示「Windows 已保护你的电脑」。
确认发布者无误后，可点击 **更多信息 → 仍要运行**；如有需要，先对照
`SHA256SUMS.txt` 校验文件哈希。

> [!NOTE]
> 因为 macOS 版本未签名，**应用内更新在 macOS 上无法安装**——Squirrel.Mac 不会把更新
> 应用到没有有效签名的应用上。Mutsumi 仍能提示有新版本，请从 Releases 下载新的 DMG
> 手动替换应用。Windows 版本可原地更新。

Linux 版本由同一套工作流产出 AppImage 与 deb，未经发行版仓库签名；AppImage 可能需要
先 `chmod +x mutsumi-<版本号>.AppImage`，deb 可用
`sudo apt install ./mutsumi_<版本号>_amd64.deb` 安装。

## 数据、存储与容量限制

- **位置**：安装版默认写入 `app.getPath('userData')`（Windows 下为 `%APPDATA%\mutsumi`）。
  该目录按操作系统用户划分，与安装时选择的目录无关。
- **音乐文件**：导入的曲目和临时试听缓存默认位于 `userData/music`，可移动或复制到其他本地磁盘，
  数据库位置不变。这些文件不使用日记本密码加密，也不包含在日记备份中。
- **数据库**：本地 SQLite 文件，位于 `userData/mutsumi.db`（开发时为项目目录）。表
  结构通过 `sync()` 创建，Mutsumi 不会对它执行 `alter` 或 `force` 迁移；仅会以增量
  `ALTER TABLE ... ADD COLUMN` 为旧库补充缺失的可空音乐元数据列。在线歌词缓存在
  `music_lyrics` 表中，不会向音乐目录写入歌词文件。
- **偏好设置**：`electron-store` 的 JSON 文件（`window-state.json`、
  `close-behavior.json`、`update-settings.json`）。
- **记住的账号**：`userData/remembered-account.v1.json`，由系统 `safeStorage` 加密。
- **日记限制**：正文 2 MiB，最多 40 张图片，单图 10 MiB，单篇日记合计 100 MiB。
- **备份限制**：最多 2 000 条日记，单条 64 MiB，解压后总计 1 GiB，另有 200 倍压缩比
  保护和路径穿越校验。
- **照片墙限制**：200 张照片，单张 5 MiB（可在 1–10 MiB 间配置），前景抠图 20 MiB，
  单次上传批次 25 MiB，总容量 64 MiB（可在 64–512 MiB 间配置）；预览按每页 10 张
  分页。

备份与导出文件保存在你选择的位置，不会上传到任何服务器。
Windows 下，请在要移除的副本目录中运行由 1.0.5 或更新版本生成的卸载器。它只移除已验证的程序文件和指向该副本的快捷方式，
不会删除其他副本的安装记录或快捷方式。只有在卸载已登记的当前用户副本时，才可在交互式向导中主动勾选删除用户数据；
静默卸载、全用户卸载和未登记副本卸载始终保留用户数据。

## Wallpaper Engine 导出

在照片墙中选择**导出壁纸**，解压压缩包后，在 Wallpaper Engine 编辑器中点击
**创建壁纸**，把解压出的 `index.html` 拖入其中。可在 **更改项目设置** 中添加一个
下拉属性 `Scroll speed`（`key: speed`）。

## 项目结构

```
src/
  main/            Electron 主进程
    ipc/           经过校验的 IPC 桥（security、validator、schemas、handlers）
    database/      Sequelize 模型、仓储与事务
    services/      日记、日记本、行程、照片墙、备份等业务逻辑
    music/         本地曲库、播放、哔哩哔哩音频、在线歌词与存储迁移
    crypto/        日记本 AES-256-GCM 加解密
    window/        导航策略、托盘与关闭行为
  preload/         固定的 context-bridge API（window.api / window.electron）
  renderer/src/    Vue 渲染进程
    views/         登录、主页、日记本、日记、行程、照片墙、设置页面
    components/    公共组件（EmailInput、MarkdownEditor、CloseDialog）
    store/         Pinia 状态（user、notebook、theme、navigation）
    i18n/          语言状态与按功能分组的中英文文案
    composables/   useEmailSuggest、useSessionOperation
    utils/         markdown、草稿、日期、照片墙工具
  common/          各进程共享的 DTO、限制与校验常量
tests/
  unit/            Vitest 单元与安全测试
  *.test.cjs       CommonJS 回归测试
.github/workflows/ 发布流水线（打标签 → 构建 → GitHub Release）
```

## 版本与变更日志

Mutsumi 遵循[语义化版本](https://semver.org/spec/v2.0.0.html)，并以
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) 格式在
[CHANGELOG.md](./CHANGELOG.md) 中记录可读的变更。

发布工作流先解析确切的标签，并使用同一提交构建各平台安装包，及提取 GitHub Release 正文
（`scripts/extract-changelog.mjs`）。若缺少对应的 `## [x.y.z]` 小节，发布会失败。

将 `VERSION` 设为要发布的版本，把对应变更从 `Unreleased` 移到带日期的版本段。
标签必须与 `package.json` 中的版本一致：

```bash
VERSION=1.2.3  # 示例
npm version "$VERSION" --no-git-tag-version
git add package.json package-lock.json CHANGELOG.md
git commit -m "chore(release): prepare version $VERSION"
git tag -a "v$VERSION" -m "Mutsumi v$VERSION"
git push origin main && git push origin "refs/tags/v$VERSION"
```

推送版本标签后，CI 会运行测试、构建安装包并发布到 GitHub。

提交信息遵循 [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)，
使用英文书写：`feat`、`fix`、`chore`、`build`、`docs`、`test`，`!` 或
`BREAKING CHANGE:` 仅用于破坏性变更。

## 开源协议

Mutsumi 基于 [GNU General Public License v3.0](./LICENSE) 发布。
