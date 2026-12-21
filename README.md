# JumpAccess

[![License: MIT](https://img.shields.io/badge/license-MIT-brightgreen.svg?style=flat)](LICENSE)

JumpAccess 是一个面向 [JumpServer](https://github.com/jumpserver/jumpserver)（参考版本 `v4.1.6`）的独立访问工具项目。旨在接入 JumpServer 的环境下，尽可能地维持 SSH CLI / 第三方终端客户端的原生使用体验。

项目包含两个入口程序，复用同一套底层：
- 纯 Golang 编写的命令行程序 `jumpctl`
- 桌面 GUI，基于 Wails 2 + React.js

本项目**由 AI Agent 编码实现**，开发者负责提需求、产品设计、确定业务逻辑与边界条件、验收测试，但通常不直接阅读和修改源码。

## 项目目标

- 不依赖 JumpServer 桌面 Client，独立完成浏览器 OAuth 登录和 Token 生命周期管理。
- 以 SSH 客户端方式直接连接远程 Asset。
- 作为通用 SSH `ProxyCommand` 被兼容的终端或 SSH 客户端调用，不与某个具体终端产品耦合。
- 通过 TOML 管理多个 JumpServer Profile 以及 Asset 别名等非敏感配置。
- 通过[本机资产标签](docs/manual/asset-tags.md)记录内网 IP、用途等信息，在桌面端、CLI 和 MCP 中按多个关键词检索授权资产。
- `jumpctl` 支持 Windows、macOS，以及 Ubuntu 24.04 LTS 上的 Linux amd64/arm64；桌面 GUI 支持 Windows 和 macOS。Ubuntu 22.04 LTS 预期兼容但尚未纳入持续验证，Ubuntu 20.04 LTS 及更早版本不在正式支持范围。OAuth Token 以仅当前用户可访问的 Profile 独立文件保存。

首个兼容性参考基线是 JumpServer Client `v4.1.6` 所使用的协议和接口。它是分析参考，不表示本项目依赖该桌面 Client 才能运行。

## Agent 接入

当前源码中的 CLI 和 GUI 都可以承载同一套 Streamable HTTP MCP 服务。CLI 使用 `jumpctl mcp config` 查看配置，带 `--rotate-token` 等修改选项时保存并回显配置；使用 `jumpctl mcp serve` 前台运行并持续输出调用日志，`jumpctl mcp status` 查看状态。GUI 通过顶部“MCP”快捷入口打开独立工作区，提供日志、连接和配置页面，以及手动启动、停止和重启。Token 与监听设置统一保存至 `config.toml`，CLI 配置查看和保存后回显直接显示完整 Token；配置修改在下次启动或重启时生效。同一应用数据目录只运行一个实例，多个 Agent 可以共用服务。访问资产前需要完成相应 Profile 的 JumpServer 登录。操作步骤见 [MCP Server 指南](docs/manual/agent-mcp.md)。

默认通过 Bearer 请求头鉴权。仅监听本机且关闭局域网访问时，可在 GUI 开启“允许通过 URL 传递 Token”，或执行 `jumpctl mcp config --allow-url-token=true`。启动或重启服务后，Agent 可[只用一个地址接入](docs/manual/agent-mcp.md#只用一个地址接入本机服务)，无需设置环境变量。此选项默认关闭，含 Token 的地址请妥善保管。

两个宿主共用资源查询、SSH 连接复用、非交互命令执行、长任务与输出查询、超时和取消。工作目录与环境随命令传入；同一共享连接同时执行一条命令。默认远端时限要求目标具备已验证的 POSIX/Python 3 能力；显式选择本地时限时，停止跟踪不代表远端已停止。

Agent 可用 `set_alias` 创建或整体替换本地资产别名，参数与 `jumpctl alias set` 一致，见[设置资产别名](docs/manual/agent-mcp.md#设置资产别名)。已知别名、资产名称、地址或 UUID 时，Agent 可使用 `target.name` 直接连接，省略 Profile 时读取当前配置；目标或账号不唯一时再按错误提示查询和选择。首次连接仍需调用 `get_server_info` 获取请求键所需的实例与代号，无需固定枚举 Profile、别名和资产；详见[按名称直接连接](docs/manual/agent-mcp.md#按名称直接连接)。

Agent 可用 `list_tags` 核对本机标签名称和规则，再用 `set_asset_tag` 和 `remove_asset_tag` [给单个授权资产添加、修改或移除已有标签](docs/manual/agent-mcp.md#修改单个资产的标签)。同一 UUID 的标签由本机各 Profile 共享。全局标签定义由桌面端或 CLI 管理。

Agent 也可异步下载远端文件或目录：服务优先使用 SFTP，不可用时尝试 `sz`，自动压缩，支持持续追加的日志。下载使用独立连接，根据监听配置直接保存到运行 MCP 的电脑，或提供限时下载链接。目标需提供 POSIX/Python 3.7+，通过 `download_files` 发起，再用 `get_download` 等待结果；详见 [MCP 文件下载](docs/manual/agent-mcp.md#让-agent-下载文件)。

Agent 可通过 `upload_files` 上传运行 MCP 的电脑上的文件或目录，使用 `get_upload` 等待结果。服务自动压缩，优先 SFTP、必要时回退 `rz`，在远端隔离还原后发布，不覆盖已有文件或目录。CLI 与 GUI 使用同一能力；异机来源或本机读取权限不足时，通过限时 HTTP 接收准备包，再提交远端上传，详见 [MCP 上传](docs/manual/agent-mcp.md#让-agent-上传本机文件)与 [HTTP 中转](docs/manual/agent-mcp.md#通过-http-中转上传)。

GUI 默认不自动启动 MCP 服务；可在 MCP 配置页开启“随应用启动 MCP”，关闭 MCP Tab 不停止服务，退出应用会停止服务。CLI 按 Ctrl+C 停止服务后保留终端已有日志和滚动历史，不清屏。服务重启后旧连接与执行 ID 失效；任务结果未知时不能自动换请求键重跑。Windows CLI／GUI 已完成真实 JumpServer 的 HTTP 上传验收，名称直连已通过 CLI 实测；各轮环境、客户端接入方式和待验收范围见 [MCP 当前验证状态](docs/specs/agent-mcp.md#当前验证状态)。

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/assets-light.png" width="420" alt="浅色模式下的资产列表、别名和多值内网 IP 标签"><br>
      <sub><b>资产列表（浅色）</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/assets-dark.png" width="420" alt="深色模式下的资产列表、别名和多值内网 IP 标签"><br>
      <sub><b>资产列表（深色）</b></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/tag-management.png" width="420" alt="标签管理中的环境枚举、生产和测试选项及颜色预览"><br>
      <sub><b>标签管理</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/quick-connect.png" width="420" alt="快速连接中用 prod 和生产标签组合查找别名与资产"><br>
      <sub><b>快速连接与标签检索</b></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/ssh-terminal.png" width="420" alt="JumpAccess SSH 终端"><br>
      <sub><b>SSH 终端</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/sftp-files.png" width="420" alt="JumpAccess SFTP 文件管理与传输进度"><br>
      <sub><b>SFTP 文件管理</b></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/mcp-02-logs.png" width="420" alt="JumpAccess MCP Server 运行状态与调用日志"><br>
      <sub><b>MCP Server 调用日志</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/terminal-settings.png" width="420" alt="JumpAccess 终端样式设置与预览"><br>
      <sub><b>终端样式</b></sub>
    </td>
  </tr>
</table>

## 安装

## 安装 CLI jumpctl

需要 Go 1.25 或更高版本。

使用 Go 安装最新发布版本：

```powershell
go install github.com/cmstar/jumpaccess/cmd/jumpctl@latest
```

如果 clone 了源码，可直接从源码安装：

```powershell
go install ./cmd/jumpctl
```

若没有 Go 环境，可以从发布页直接下载对应平台的 CLI 归档；Linux 使用 `jumpctl-v版本号-linux-amd64.tar.gz` 或 `jumpctl-v版本号-linux-arm64.tar.gz`。Linux 正式支持 Ubuntu 24.04 LTS；Ubuntu 22.04 LTS 预期兼容，但在纳入持续集成验证前不作为正式支持基线。未列出的更新 LTS 版本也须验证后才进入支持范围。下载后，若需要全局可用，需自行添加到 `PATH` 环境变量。

验证安装：

```
jumpctl version
```

从发布页下载或通过 `go install` 安装正式版时，输出形如 `jumpctl 1.2.3`。在本地源码目录执行 `go install ./cmd/jumpctl` 时，输出为 `jumpctl dev`。

## 下载 GUI 客户端 jumpaccess

在 [发布页](https://github.com/cmstar/jumpaccess/releases) 下载对应版本的客户端。
- Windows 提供 X64 版本。
- macOS 提供 Universal 版本，同时支持 Intel 和 Apple Silicon。

## 本地开发、测试与构建

### 开发环境

CLI 与 GUI 共用 Go 1.25 或更高版本，具体依赖以 `go.mod` 为准。

GUI 额外需要：

- Node.js 24
- [Wails 2](https://wails.io/)

安装 Wails 2 CLI：

```powershell
go install github.com/wailsapp/wails/v2/cmd/wails
wails doctor
```

如果仅做一次性构建，也可以不安装 Wails CLI，直接使用 `go run "github.com/wailsapp/wails/v2/cmd/wails"` 代替 `wails` 命令。

### 本地运行与测试 CLI

本地测试和运行：

```powershell
# Windows、macOS、Linux 共用固定路径测试入口。
go run ./scripts/testgo
go vet ./...
go run ./cmd/jumpctl
```

指定包、race 和筛选参数见[Go 测试入口](docs/development.md#go-测试与防火墙)，仅依赖项目已有的 Go 工具链。

### 构建 CLI

```powershell
go build -trimpath ./cmd/jumpctl
```

### 本地运行、测试与构建 GUI

安装前端依赖：

```powershell
cd cmd/jumpaccess
npm --prefix frontend ci
npm --prefix frontend test
```

本地运行（仍在 `cmd/jumpaccess` 目录）：

```
wails dev
```

构建：

```
wails build
```

构建结果默认输出在 `cmd/jumpaccess/build/bin` 目录：Windows 为 `jumpaccess.exe`，macOS 为 `JumpAccess.app` 应用包。平台检查和发布约定见[开发说明](docs/development.md)。

## 使用 jumpctl

首次使用请跟随 [CLI 入门指南](docs/manual/cli-quick-start.md)，从安装和浏览器认证开始，逐步完成资源查询、别名绑定和 OpenSSH 连接。

完整命令和参数见 [CLI 命令参考](docs/cli.md)，也可以运行 `jumpctl --help` 或 `jumpctl <command> --help` 查看。

通用 OpenSSH 配置示例（`web` 可以是已绑定唯一 Asset 和 Account 的 Alias）：

```sshconfig
Host production-web
    HostName web
    User jumpaccess
    ProxyCommand jumpctl proxy %h
```

`auth login` 默认使用手工回调：浏览器完成授权后，不要点击确认页的“确认”，而是复制页面中的 `jms://` 链接或浏览器地址栏的完整确认页 URL，粘贴到等待中的终端。`--manual` 可显式固定这一行为，供官方客户端仍占用协议或系统不允许注册协议时使用。

本机没有可用浏览器时，运行 `jumpctl auth login --profile work --no-browser`。程序只打印授权地址并等待粘贴回调，可把地址复制到另一台能访问 JumpServer 的电脑上完成授权，再把回调粘贴回原终端。无需同时指定 `--manual`；保留原登录进程，Token 会保存在运行 CLI 的机器上。该流程支持 Windows、macOS 和 Linux amd64/arm64。

桌面 GUI 只要保持运行，就会按配置周期检查所有已保存 Refresh Token 的 Profile，并在 Access Token 临近过期时自动刷新；运行期间新增登录无需重启 GUI。Refresh Token 已过期或被撤销时仍需重新登录。

`proxy` 模式不打开浏览器，也不提示选择 Account。缺少登录、Refresh Token 失效、目标或 Account 不唯一、上游主机尚未信任时，进程会在 SSH banner 之前失败，只向 stderr 写入可操作错误并返回非零状态。先运行 `jumpctl auth login` 完成授权；未知上游 gateway 需要先用 `jumpctl ssh` 进行一次人工指纹确认。

## 桌面 Tab 切换

Windows 使用 `Ctrl+Tab` 切换到右侧下一个 Tab，`Ctrl+Shift+Tab` 切换到左侧上一个 Tab；macOS 使用相同的 `Control+Tab`、`Control+Shift+Tab`。按 Tab 栏当前顺序首尾循环，支持持续按住 Control 连按 Tab，也支持长按；只有一个 Tab 时保持原位。

焦点在 SSH 终端或输入框内也可切换，切换到 SSH 后可继续输入。弹窗打开期间暂停切换；终端全屏时先恢复窗口再切换，恢复失败则保持当前 Tab。组合键不会发送给远端，普通 `Tab` 和 `Shift+Tab` 保留原行为。这是桌面客户端的快捷键，浏览器演示中的实体按键可能由外部浏览器优先处理。

## SSH 终端全屏

在 SSH Tab 按 F11 切换全屏，Windows 也支持 Alt+Enter ；再按一次恢复原窗口位置、大小或最大化状态。全屏隐藏 Tab 栏和底部状态栏，鼠标移到顶部中央可显示会话名称和退出按钮。Esc 仍用于终端操作。

“设置 → 终端行为 → 全屏时隐藏工具栏”默认开启；关闭后，全屏保留 SSH 工具栏、传输进度和取消按钮。

## 参与贡献

欢迎反馈问题、提出功能建议和提交 PR。开始前请阅读[贡献指南](CONTRIBUTING.md)；[新建 Issue](https://github.com/cmstar/jumpaccess/issues/new/choose) 时可选择中文或英文表单，PR 模板任选一种语言填写即可。

## 文档索引

- [用户指南](docs/manual/README.md)
  - [CLI 入门指南](docs/manual/cli-quick-start.md)
  - [在 SSH 终端内使用 sz/rz 命令上传/下载文件](docs/manual/file-transfer.md)
- [贡献指南与协作流程](CONTRIBUTING.md)
- [Agent 工作入口](AGENTS.md)
- [架构说明](docs/architecture.md)
- [业务说明](docs/domain.md)
- [开发说明](docs/development.md)
- [CLI 命令参考](docs/cli.md)
- [项目规范与索引](docs/standards/README.md)
- [当前与历史决策索引](docs/decisions/README.md)
- [需求、设计与历史版本索引](docs/specs/README.md)
- [操作手册与索引](docs/runbooks/README.md)

安装、开发环境、运行命令或发布方式变化时更新本页；各文档的内容归属和维护时机见[文档维护](docs/development.md#文档维护)。

## 自动 Release

推送符合 `vX.Y.Z` 或 `vX.Y.Z-prerelease` 的 Git tag 会触发 [Release 工作流](.github/workflows/release.yml)。

```powershell
git tag v0.1.0
git push origin v0.1.0
```

工作流执行成功会自动生成一个 Release，并根据当前版本与上一版本（tag）的差异，生成发布说明。

产物包括 Windows CLI/GUI、macOS amd64/arm64 CLI 与 Universal GUI，以及 Linux amd64/arm64 CLI，每个都可以独立下载。

## 安全说明

不要把账号密码、Access Token、Refresh Token、Cookie、私钥或其他真实凭据写入仓库。真实 JumpServer 账号只用于开发者本机的手工 smoke test；常规自动化测试应使用模拟服务和脱敏 fixture。

OAuth 凭据以每个 Profile 一个 JSON 文件的方式保存在应用目录的 `credentials` 子目录。文件名由 Profile 标识稳定派生，不直接使用或改写 Profile 名；Windows 使用仅当前用户和 `SYSTEM` 可访问的受保护 DACL，macOS 与 Linux 使用当前用户所有的 `0700` 目录和 `0600` 文件。文件内容包含 Access Token 和 Refresh Token，应像 SSH 私钥一样保护，不能复制、同步或提交到仓库。

Windows Credential Manager 或 macOS Keychain 仅用于保存 ProxyCommand 代理的稳定 Ed25519 host key，不参与 OAuth Token 的读取或写入；Linux 将该密钥保存在应用根目录下权限受限的 `ssh/proxy_host_ed25519_key`。包含 macOS Keychain 后端的正式构建需要启用 CGO 并链接系统 Security framework。

首次直接连接某个 JumpServer SSH gateway 时，`jumpctl ssh` 会显示 SHA-256 主机密钥指纹并要求明确确认；信任记录保存在同一 JumpAccess 应用目录的 `known_hosts`。主机密钥变化不会自动接受。

ProxyCommand 存在两层独立的主机信任：外部 SSH 客户端看到的是 JumpAccess 本地代理的稳定 Ed25519 host key，该私钥在 Windows/macOS 保存在操作系统凭据存储，在 Linux 保存在 `ssh/proxy_host_ed25519_key`；JumpAccess 自己仍使用上述 `known_hosts` 严格验证上游 JumpServer gateway。

## 演示模式与截图生成工具

浏览器演示复用桌面客户端的界面，不需要 Go、JumpServer 账号或服务器。需要 Node.js 24，在仓库根目录执行：

```powershell
npm --prefix cmd/jumpaccess/frontend ci
npm run demo
```

打开终端提示的本地地址（默认 `http://127.0.0.1:3001`）。顶部可切换已配置环境、首次使用、登录过期和 MCP 首次配置场景，点击“重置演示”或刷新页面恢复初始数据。Profile、Alias、标签、偏好和模拟文件操作仅保存在当前页面的内存中，不读取正式配置、Token 或本机文件，也不连接真实服务器。

- “已配置环境”预置了 5 台资产和 6 种标签。可以在[标签管理](docs/screenshots/tag-management.png)中调整“环境”的枚举选项和颜色，也可以在资产详情中编辑多个内网 IP。
- SSH 终端输入 `help` 查看示例命令，如 `ls`、`pwd`、`df -h`、`cat app.yaml`；只返回预设结果。
- 模拟登录无需浏览器授权，在回调输入框填写 `demo` 即可。
- SFTP 上传使用预置样例文件，支持目录操作、同名冲突、取消和重试；模拟下载不写入本机磁盘。
- MCP 支持生成演示 Token、保存配置、启动／停止／重启、连接管理与分级日志；启动后载入 `web`、`builder`、`prod-db` 样例，不监听端口或发送 SSH 命令。顶部选择“MCP 首次配置”可从尚未保存 Token 的状态开始体验。
- 原生窗口控制、打开配置文件、背景图文件选择和 ZMODEM 尚不提供演示。此入口为浏览器演示，发布的桌面程序暂不提供 `--demo` 参数。

需要生成截图时，也在仓库根目录手动执行（首次使用需先安装上述前端依赖和截图浏览器）：

```powershell
npm exec --prefix cmd/jumpaccess/frontend -- playwright install chromium
npm run screenshots
```

脚本会自行启动并关闭本地演示服务和无界面浏览器。图片统一输出到仓库的 `docs/screenshots` 目录；不同系统的字体渲染可能略有差异。

使用 `--only=tags` 可单独更新浅色和深色资产列表、标签管理、快速连接四张预览图。`--only=mcp` 只更新三张 MCP 指南截图。加上 `--check` 只检查场景，不写图片。

```powershell
npm run screenshots -- --only=tags
npm run screenshots -- --only=mcp
npm run screenshots -- --only=mcp --check
```

MCP 截图涵盖配置与自动启动、详细日志和连接管理，并嵌入 [MCP Server 指南](docs/manual/agent-mcp.md#在-gui-中使用)。脚本从首次配置场景出发，通过真实界面生成 Token、保存配置并开启“随应用启动 MCP”；第一张图完整展示页头及两张限宽卡片，服务仍处于停止状态。随后切换详细级别并手动启动服务，展示同排的级别提示、样例日志和连接。日志使用终端样式中的系统等宽字体、14px 字号和 1.4 倍行高。MCP 截图中的 Token 显式标为 `DEMO_ONLY`。

在[快速连接](docs/screenshots/quick-connect.png)中输入 `prod 生产`，可以同时找到别名 `prod-db` 和资产 `prod-web-01`。两条结果都显示 `环境: 生产`，并提供 SSH 和 SFTP 入口。

截图不在 Agent 工作流程中，UI 发生变更后，需人工执行截图命令，或主动告知 Agent 执行截图，否则不会自动生成新的UI截图。
