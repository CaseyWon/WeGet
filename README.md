<div align="center">

# WeGet

**网页与本地文件夹的媒体资源提取器**

粘贴一个网页链接或本机路径，WeGet 会找出其中的图片、视频、音频和文件。<br>
找到的资源可以分类预览，单个保存、批量打包，或在资源管理器中定位。

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Electron](https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Platform](https://img.shields.io/badge/Desktop-Windows%20x64-0078D4?logo=windows11&logoColor=white)](#构建-windows-安装包)
[![Tests](https://img.shields.io/badge/tests-passing-D8FF46?logoColor=171714)](#开发与测试)
[![License](https://img.shields.io/badge/license-MIT-D8FF46)](LICENSE)

[支持的来源](#支持的来源) · [Web 版](#运行-web-版) · [桌面版](#运行桌面版) · [构建安装包](#构建-windows-安装包) · [安全设计](#安全设计) · [许可证](#许可证)

</div>

---

## 项目简介

WeGet 最早只用来提取微信公众号文章里的图片，现在是一个通用的**资源提取器**。输入可以是网页，也可以是本机文件夹，一个输入框统一处理：

```text
网页链接 / 短链 / 本机路径
            │
            ▼
   识别资源：图片 · 视频 · 音频 · 文件
            │
            ▼
   分类预览 → 单个保存 / 批量打包 / 在文件夹中定位
```

微信公众号文章有专门的适配，能识别头图、小程序和商品卡片图，并下载原图而不是压缩图。其他网页按通用规则识别，本机文件夹按扩展名归类。

项目提供两个运行形态，共用同一套识别和下载逻辑：

| 版本 | 适用场景 | 运行方式 | 导出方式 |
| --- | --- | --- | --- |
| Web | 本机或局域网使用、二次集成 | Node.js + Express | 单文件下载、ZIP 打包 |
| Desktop | 日常使用，无需单独启动服务 | Electron | 系统“另存为”、ZIP 导出 |

## 支持的来源

| 来源 | 输入示例 | 能识别的内容 |
| --- | --- | --- |
| 微信公众号文章 | `https://mp.weixin.qq.com/s/...` | 头图、小程序 / 商品卡片图、正文图片（自动换原图）、视频、音频、附件 |
| 短链 | `https://c1n.cn/xxxx` | 自动跟随跳转，按跳转后的页面识别 |
| 任意网页 | `https://example.com/post` | `og:image` 头图、正文图片、背景图、视频、音频、常见附件链接 |
| 本机文件夹 | `D:\照片`、`"C:\Users\me\Desktop\素材"` | 文件夹里的所有文件（含子文件夹），按图片 / 视频 / 音频 / 其他分类 |
| 本机单个文件 | `D:\照片\旅行.jpg` | 这一个文件 |
| 本机网页 | `D:\网页\index.html` | 按网页识别，页面里引用的本地图片和视频也能找到 |

本机路径还支持 `D:/照片`、`file:///D:/照片`、`\\NAS\共享` 和 `~/Pictures`。从资源管理器“复制文件地址”得到的路径带引号，可以直接粘贴。

> [!NOTE]
> 网页结构会变化，部分网站的音视频只提供内部 ID 或由脚本动态加载，不一定能拿到可直接下载的地址。图片通常最稳定。

## 功能

- **一个入口**：网页链接、短链和本机路径填在同一个输入框里，自动判断类型
- **分类筛选**：资源按头图、卡片图、图片、视频、音频、其他文件归类，可按类型筛选
- **预览**：图片直接显示缩略图，网络图片经服务端代理加载
- **网络资源**：单个下载，或勾选后打包成 ZIP。微信图片优先下载原图，拿不到时回退到文章里的地址
- **本机资源**：卡片上的按钮改为“打开所在文件夹”，在资源管理器中定位并选中文件；也可以勾选后打包成 ZIP
- **去重与命名**：同一张图的不同尺寸只保留一项，ZIP 内重名文件自动加序号；下载失败的项写入包内清单
- **默认不限制访问**：任何 http/https 链接、内网地址和本机文件夹都能读取；需要收紧时用配置开关（见[安全设计](#安全设计)）

## 本机文件夹的规则

- 先列出顶层文件，再进入子文件夹。最多列 2000 个文件、8 层子文件夹，超出时会提示“只列出了前 N 个”
- 隐藏文件和系统文件夹（`.`、`$` 开头，`System Volume Information`）会跳过；没有权限读取的子文件夹也会跳过，并给出提示
- 本机文件不受单个资源 50 MB 的限制；打包仍受 `MAX_ARCHIVE_ITEMS`（默认 100 项）和 `MAX_ARCHIVE_MB`（默认 1 GB）限制
- 读取和“打开所在文件夹”都发生在**运行 WeGet 的那台电脑**上。Web 版默认监听 `0.0.0.0`，同一局域网里能访问这个端口的人，也能浏览这台电脑上的文件。只给自己用时建议设置 `HOST=127.0.0.1`；不需要这个功能时设置 `ALLOW_LOCAL_FILES=false`

## 环境要求

| 依赖 | 要求 |
| --- | --- |
| Node.js | 22 或更高版本（见 `.nvmrc`） |
| npm | 随 Node.js 安装，建议使用当前 LTS 自带版本 |
| Web 版系统 | Windows、macOS 或 Linux |
| 桌面版构建 | Windows 10/11 x64 |
| 网络 | 解析网页时需要能访问目标网站；只读本机文件夹时不需要联网 |

检查本机环境：

```bash
node --version
npm --version
```

## 获取代码

```bash
git clone https://github.com/CaseyWon/WeGet.git
cd WeGet
```

仓库包含 `package-lock.json`。普通开发和 CI 建议使用 `npm ci`，保证依赖版本与锁文件一致。

## 运行 Web 版

安装依赖并启动：

```bash
npm ci
npm start
```

浏览器访问 <http://localhost:4173>。

开发时可启用 Node.js 文件监听：

```bash
npm run dev
```

修改端口（PowerShell）：

```powershell
$env:PORT = 4180
npm start
```

### Web 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/parse` | 解析网页链接或本机路径，返回分类后的资源列表 |
| `GET` | `/api/resource` | 使用签名地址预览或下载单个资源 |
| `POST` | `/api/download` | 将选中资源打包为 ZIP |
| `POST` | `/api/reveal` | 在运行服务的电脑上打开本机资源所在的文件夹 |
| `GET` | `/api/health` | 服务健康检查（含版本号与运行时长） |

`/api/parse` 的请求体是 `{ "url": "..." }`，`url` 可以是网页链接，也可以是本机路径。

接口出错时统一返回 JSON：`{ "error": "可展示的中文说明", "code": "机器可读错误码", "requestId": "..." }`，并带 `X-Request-Id` 响应头，便于对照服务端日志排查。常见状态码：

| 状态码 | 含义 |
| --- | --- |
| 400 | 链接格式不正确、不是 http/https 链接、请求体不是合法 JSON |
| 403 | 签名无效或已过期（需重新解析），或本机文件读取已关闭 |
| 404 | 本机路径不存在 |
| 413 | 请求体或资源超过大小限制 |
| 429 | 请求过于频繁（带 `Retry-After`） |
| 502 / 503 / 504 | 目标网站异常、拦截访问或超时 |

ZIP 打包时，单项资源下载失败不会中断整个包，失败项会写进包内的 `未能下载的资源.txt`。

### 配置

所有配置都通过环境变量设置，均有默认值，非法值会在启动时直接报错。完整列表和说明见 [`.env.example`](.env.example)，常用项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `4173` / `0.0.0.0` | 监听端口与地址 |
| `SIGNING_SECRET` | 启动时随机生成 | 下载签名密钥，至少 32 字符；多实例部署必须设置为相同值 |
| `TOKEN_TTL_SECONDS` | `21600` | 下载签名有效期 |
| `MAX_RESOURCE_MB` / `MAX_ARCHIVE_MB` | `50` / `1024` | 单个网络资源 / 单个 ZIP 的大小上限 |
| `MAX_ARCHIVE_ITEMS` | `100` | 单次最多打包的资源数 |
| `RATE_LIMIT_MAX` | `30` | 每个 IP 每分钟可调用解析、打包接口的次数，`0` 为关闭 |
| `TRUST_PROXY` | 不信任 | 部署在反向代理后时设置，限流才能识别真实 IP |
| `LOG_LEVEL` | `info` | 日志为 JSON 行格式，输出到 stdout |
| `STRICT_HOSTS` | `false` | 设为 `true` 时只允许微信文章和腾讯资源域名 |
| `ALLOW_PRIVATE_NETWORK` | `true` | 设为 `false` 时拦截本机和内网地址（127.0.0.1、192.168.x.x 等） |
| `ALLOW_LOCAL_FILES` | `true` | 设为 `false` 时关闭本机文件夹读取和“打开所在文件夹” |

服务收到 `SIGTERM` / `SIGINT` 后会停止接收新连接，等待进行中的下载完成（最长 `SHUTDOWN_TIMEOUT_MS`）再退出，适合容器和进程管理器。

## 运行桌面版

桌面端有独立依赖和锁文件：

```bash
cd desktop
npm ci
npm start
```

首次安装依赖需要下载 Electron，所需时间取决于网络环境。桌面端详细说明见 [`desktop/README.md`](desktop/README.md)。

## 构建 Windows 安装包

以下命令在 `desktop/` 目录执行。

### 1. 构建未安装版

```bash
npm ci
npm run pack
```

输出位置：

```text
desktop/release-unpacked/win-unpacked/WeGet Desktop.exe
```

未安装版适合本机验收：直接运行 EXE，不写入开始菜单，也不创建卸载项。

### 2. 构建 NSIS 安装包

```bash
npm ci
npm run build:win
```

输出位置（版本号取自 `desktop/package.json`）：

```text
desktop/release-installer/WeGet-Desktop-<版本号>-x64.exe
```

当前 NSIS 配置使用引导式安装：用户可以选择安装目录，安装器会创建桌面快捷方式和开始菜单快捷方式。

首次构建会下载 Electron Builder 所需的 NSIS 与 7-Zip 工具。请保持网络畅通，并确认 WeGet、Electron 和旧的安装包进程已经退出。

### 3. 代码签名

仓库没有内置证书。未签名安装包可能触发 Windows SmartScreen 提示；对外分发前应配置 Authenticode 签名。

electron-builder 可以从环境变量读取 Windows 证书。不要把 `.pfx` 文件或密码提交到仓库。

```powershell
$env:WIN_CSC_LINK = "C:\secure\company-codesign.pfx"
$env:WIN_CSC_KEY_PASSWORD = "证书密码"
npm run build:win
```

CI 中应把 `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD` 放入密钥管理服务。签名方式和证书要求以 [electron-builder Windows 代码签名文档](https://www.electron.build/docs/features/code-signing/code-signing-win/)为准。

## 开发与测试

| 命令 | 作用 |
| --- | --- |
| `npm test` | 运行全部测试（Web + 桌面端共享模块），不访问真实网络 |
| `npm run test:coverage` | 运行测试并检查覆盖率门槛（行 90% / 分支 85% / 函数 80%） |
| `npm run lint` | ESLint 检查 |
| `npm run sync:shared` | 把 `lib/` 中的共享模块同步到桌面端 |
| `npm run check` | 提交前一键检查：lint + 共享模块同步 + 覆盖率测试 |
| `npm run audit:prod` | 审计生产依赖漏洞（使用 npm 官方源，镜像源不支持审计接口） |

测试分层：

| 层级 | 文件 | 覆盖内容 |
| --- | --- | --- |
| 单元 | `test/parser.test.js` | 元数据、资源分类、去重、命名、脚本变量提取、真实结构样本 |
| 单元 | `test/security.test.js` | 域名与内网地址判断、签名与过期、文件名清理、Content-Disposition |
| 单元 | `test/fetcher.test.js` | 短链展开、域名与内网开关、重定向、超时与重试、大小限制、原图回退 |
| 单元 + 接口 | `test/local.test.js` | 本机路径识别、文件夹遍历与上限、本机网页解析、文件流、打开所在文件夹、开关、预览与打包 |
| 单元 | `test/archive.test.js` | ZIP 写入、重名处理、失败清单、总大小预算、中途失败与取消 |
| 集成 | `test/api.test.js` | 全部 HTTP 接口、错误格式、安全响应头、限流、上游异常不崩溃 |
| 进程 | `test/server.test.js` | 真实启动、健康检查、配置错误退出、优雅停机 |
| 一致性 | `test/shared-sync.test.js` | 桌面端共享模块与 `lib/` 一致、前端页面兼容 CSP |

所有测试用注入的假上游代替真实网络请求，本机文件测试使用临时目录，“打开所在文件夹”使用假的进程启动器，可离线稳定运行。CI（`.github/workflows/ci.yml`）在 Node 22 / 24 上执行 lint、覆盖率测试和生产依赖审计，并在 Windows 上运行桌面端测试。

提交前建议执行：

```bash
npm ci
npm run check
cd desktop
npm ci
npm test
npm run pack
```

## 安全设计

WeGet 默认按“自己在本机使用”的场景设计，访问不设限；对外部署时需要手动收紧。

### 默认行为

- 任何 http/https 链接都可以解析，短链会自动跟随跳转，结果里的原文地址是展开后的最终地址
- 本机和内网地址可以访问，本机文件夹可以读取
- 网络页面里写的 `file://` 链接一律丢弃，网页不能借此读取本机文件
- 所有预览、下载、打包和“打开所在文件夹”都需要解析时签发的 HMAC 签名（带过期时间），不能直接拼路径访问

### 对外部署时建议

| 设置 | 作用 |
| --- | --- |
| `ALLOW_LOCAL_FILES=false` | 关闭本机文件读取，否则访问者可以浏览服务器上的文件 |
| `ALLOW_PRIVATE_NETWORK=false` | 拦截本机和内网地址，每一跳重定向和域名解析结果都会检查，防止服务被借道访问内网（SSRF） |
| `STRICT_HOSTS=true` | 只允许微信文章和腾讯资源域名 |
| `HOST=127.0.0.1` | 只在本机监听，局域网无法访问 |

### 其他防护

- 网页限制为 8 MB（边读边计数，不会整页读入内存），单个网络资源限制为 50 MB，单次最多导出 100 项、总计 1 GB
- 代理返回的资源带 `nosniff` 和沙箱 CSP，只有图片、音视频允许内联展示，防止借代理在本站执行脚本
- 页面带 CSP、`X-Frame-Options`、`Referrer-Policy` 等安全响应头
- 解析和打包接口按 IP 限流
- 对外只返回可展示的错误信息，内部堆栈只写入日志

### Electron 边界

- 渲染进程关闭 Node.js 集成
- 启用 `contextIsolation`、沙箱和 Web 安全策略
- preload 只暴露经过参数约束的解析、保存、打开所在文件夹、剪贴板和打开原文方法
- IPC 校验调用页面来源
- 页面导航、新窗口和权限请求默认拒绝
- 本地页面和媒体预览使用独立的安全协议

## 目录结构

```text
WeGet/
├─ lib/                      # 核心模块（Web 与桌面端共用）
│  ├─ app.js                  # Express 应用：路由、安全头、限流、错误处理
│  ├─ config.js               # 环境变量配置与校验
│  ├─ logger.js               # JSON 结构化日志
│  ├─ parser.js               # 网页解析器，含微信公众号适配（共享）
│  ├─ local.js                # 本机文件夹 / 文件读取、打开所在文件夹（共享）
│  ├─ security.js             # 域名与内网地址判断、签名、文件名（共享）
│  ├─ fetcher.js              # 受控抓取：重定向校验、超时、大小限制、本机文件流（共享）
│  └─ archive.js              # ZIP 流式打包（共享）
├─ scripts/
│  └─ sync-shared.mjs         # 把共享模块同步到 desktop/src/shared
├─ public/
│  ├─ index.html              # Web 页面
│  ├─ app.js                  # Web 交互
│  └─ styles.css              # Web 样式
├─ test/                     # 单元、集成、进程级测试与样本网页
├─ desktop/
│  ├─ src/
│  │  ├─ main.js              # Electron 主进程、协议与下载
│  │  ├─ preload.cjs          # 受限 IPC 桥接
│  │  ├─ shared/              # 由 npm run sync:shared 生成，请勿直接修改
│  │  └─ renderer/            # 桌面界面
│  ├─ test/                   # 桌面解析与安全测试
│  └─ package.json            # Electron Builder 配置
├─ server.js                  # 启动入口：监听端口、优雅停机
├─ .env.example               # 配置项说明
└─ package.json               # Web 脚本与依赖
```

## 故障排查

### 微信提示环境异常或访问频繁

微信可能根据访问频率和网络环境返回拦截页。稍后重试，避免短时间内连续解析大量文章；必要时更换网络。

### 网页能打开但识别不到资源

部分网站的图片和视频由脚本动态加载，或需要登录后才能看到，WeGet 读取的原始 HTML 里没有这些地址。可以先在浏览器里把网页另存为本地 HTML，再把路径填进来解析。

### 图片可以识别但无法预览

确认电脑可以访问对应的图片域名。公司代理、防火墙或 DNS 过滤可能拦截 CDN；微信图片需要能访问 `qpic.cn`、`qlogo.cn` 和 `gtimg.com`。

### 本机路径提示找不到或没有权限

确认路径拼写正确，并且运行 WeGet 的账户有权读取该文件夹。Web 版读取的是运行服务的那台电脑上的路径，不是打开网页的那台电脑。

### Web 端口被占用

设置新的 `PORT` 后重新启动，示例见[运行 Web 版](#运行-web-版)。

### Electron 首次安装或构建下载缓慢

Electron、NSIS 和 7-Zip 会在首次安装或构建时下载。优先检查 npm 镜像、代理设置和 GitHub 下载连通性，不要中途终止进程。

### Windows 构建出现 `EPERM`、`unlink` 或 `rename`

这通常是 WeGet/Electron 进程、资源管理器预览或终端安全软件正在占用构建文件：

1. 关闭 WeGet、Electron 和打开了 `release-*` 目录的窗口。
2. 在任务管理器确认没有残留的 `WeGet Desktop.exe` 或 `electron.exe`。
3. 删除失败的 `release-unpacked` 或 `release-installer` 目录后重试。
4. 如果错误发生在 Electron Builder 缓存中，为项目目录和构建缓存配置可信规则，不要关闭系统防护。

需要使用项目内缓存时，可在 PowerShell 中执行：

```powershell
$env:ELECTRON_BUILDER_CACHE = "$PWD\.electron-builder-cache"
npm run build:win
```

## Star 增长趋势

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/CaseyWon/WeGet/star-history/assets/star-history-dark.svg">
  <img alt="WeGet GitHub Star 增长趋势" src="https://raw.githubusercontent.com/CaseyWon/WeGet/star-history/assets/star-history.svg">
</picture>

## 使用限制

- 仅下载和使用你有权处理的内容，遵守目标网站的服务条款。
- 不要将该工具用于高频抓取、批量采集或绕过平台访问控制。
- 网页结构变化后，解析规则可能需要同步更新。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。你可以使用、复制、修改和分发本项目，但必须保留原始版权声明和许可证文本。

## 相关文档

- [桌面端开发与构建](desktop/README.md)
- [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)
- [electron-builder NSIS 配置](https://www.electron.build/docs/api/electron-builder.interface.nsisoptions/)
- [electron-builder Windows 代码签名](https://www.electron.build/docs/features/code-signing/code-signing-win/)
