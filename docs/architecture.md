# 架构说明

本文维护当前系统组成、依赖和架构边界，未实施设计单独标注。模块职责、数据流或技术选择变化时同步更新；重要取舍的历史依据通过[决策记录](decisions/README.md)查阅，具体功能或迁移方案通过[需求与设计](specs/README.md)定位。

[Agent MCP 接入](specs/agent-mcp.md)由 CLI 或 GUI 启动共享的 HTTP MCP 核心，同一应用数据目录只运行一个实例。共享核心负责单 Token 鉴权、资源查询、请求去重、固定身份的 SSH 连接池、命令任务、输出、超时、取消和有界回收。逻辑连接与任务由服务实例持有，独立于 Agent 的 HTTP 会话和人类终端；自动重连保持同一实例内的逻辑 ID，已可能发送的命令不重放。GUI 通过独立 MCP Tab 提供配置、启停、连接管理与文本日志，关闭或切换 Tab 不停止服务，GUI 独有的自动启动偏好保存于 `gui.toml`，默认关闭；开启后在桌面启动回调中异步尝试一次，不依赖前端页面，失败保留到共享日志供前端提示。手动管理或退出取消未完成的自动启动，退出宿主使用有限时间清理；无法确认的远端结果仍按未知处理。

CLI 宿主通过 `mcp serve` 前台运行，`mcp status` 查看实例，配置和 Token 统一由 `mcp config` 管理：没有修改选项时只读显示，带修改选项时通过 `Settings.UpdateConfig` 在配置锁内读取最新值、合并显式字段并一次保存，成功后完整回显含明文 Token 的配置；`--rotate-token` 负责首次生成或替换。`config` 不设查看、修改子命令或兼容别名，帮助等展示选项不触发写入。GUI 仍通过 `SaveConfig` 提交表单中的完整配置，两者共用校验。具体用法见 [CLI 命令与配置](specs/agent-mcp.md#cli-命令与配置)。

共享 HTTP 入口默认从 Bearer 请求头读取预共享 Token。仅在关闭局域网访问并监听本机回环地址时，可为 `/mcp` 开启[本机 URL 鉴权](specs/agent-mcp.md#本机-url-鉴权)。CLI 配置回显和 GUI 运行地址按需显示含明文 Token 的连接地址。实例描述、`mcp status`、日志和错误沿用不含 Token 的服务地址。文件传输链接使用独立签名。

CLI 前台日志持续消费同一共享 History，按游标串行输出：`DEBUG`／`INFO` 写 stdout，`WARN`／`ERROR` 及宿主诊断写 stderr，不转发远端命令输出正文。共享格式化器按 GUI 的 ANSI 语义处理级别、时间、连接 ID 与命令输入，实际色值由外部终端决定。默认标准详细程度和自动颜色模式；Ctrl+C 停止服务后保留终端已有日志与滚动历史，不清屏。完整约定见 [CLI 前台日志与输出](specs/agent-mcp.md#cli-前台日志与输出)。

`agentmcp.History` 是宿主内共享的 3000 条操作仓库，各 Engine 使用同一把锁保护记录、输入和输出引用；按 ID 的 Map 负责业务索引，FIFO 只负责回收。2500 条去重索引不复制命令输入或结果。原始输入限额 16 MiB，输出仍按单任务 8 MiB、宿主 64 MiB 和最多 32 KiB 的共享字节块回收。GUI 通过 Wails 调用 `Runtime.Connections`、`CloseConnection` 和 `History.Read`，不拥有独立业务状态；后者提供有序游标、缺口和分页，CLI 也从同一接口读取并用 `FormatLogLine` 输出纯文本／ANSI 日志。服务重启保留日志游标与有界历史，同时解除旧 Engine 引用；旧实例 ID 不恢复。完整规则见 [MCP 方案](specs/agent-mcp.md#重试与自动清理)。

GUI 只保留有界显示投影，日志内容不含 stdout/stderr；颜色直接引用现有终端色板，字体、字号和行高也共用终端偏好。无需对 SSH 终端输入、控制序列、PTY 或 ZMODEM 做改动。输出级别在接收新日志时决定是否显示，暂停与清空仅操作显示缓存，切换 Tab 后继续采集。MCP 适配器提取工具调用的安全摘要和查询条件，由共享 History 保存：标准显示完成摘要，详细再显示条件，两者关联同一操作记录；不序列化或持有完整请求／响应。重复调用仅增加有界摘要，不复制原任务数据；SDK 提前拒绝的工具调用由接收中间件补记安全错误摘要。

MCP 目标解析与两个宿主共用同一核心。名称入口复用 CLI 的默认 Profile、组织及别名优先级，同时对资产和账号执行唯一性校验；解析后只保存明确 ID 与登录身份。资源查询仍使用显式范围，连接和文件任务的同键重试复用首次解析结果。调用方不必为已知名称预先枚举资源；错误只返回有限候选与下一步查询范围，实例及请求代号校验保持不变。

## 当前状态

MCP 下载与普通命令共用 `agentmcp.Engine` 的去重、生命周期和 `History`，但每个下载预留两条专用连接名额：SSH 用于准备、压缩、清理及 ZMODEM，SFTP 使用其自身的协议授权。已有 connection ID 只绑定目标身份，不借用活动命令通道。传输分别复用 `internal/sftpclient` 与 `internal/zmodem.Receive`，没有修改 CLI／GUI 交互式传输协议实现。

下载使用通过 SSH 临时执行的 POSIX/Python 3.7+ 程序完成有限长度读取和流式 gzip／tar.gz，不安装远端服务。下载不计算文件内容 SHA-256，也不为哈希额外扫描暂存包；传输检查准确长度，直接保存的还原阶段另检查归档清单、文件长度及格式自带校验，MCP 可选 `sha256` 字段不填充。链接交付原样发送准备包，不为校验而预先完整解压。监督进程将二进制输入送往 `sz`，以 SSH 写方向 EOF 请求停止，以独立 stderr 控制结果确认子进程已结束；确认失败返回未知。SFTP 暂存位置通过随机文件跨协议比对，候选配置不能替代验证。能力缓存为实例内最多 256 项、10 分钟。单项清单最多 1000 项，宿主下载元数据及活动预留共用 64 MiB 上限。设计理由见 [MCP 下载隔离与有限捕获](decisions/20261021-mcp-download-isolation.md)、[下载内容校验与扫描开销](decisions/20261021-mcp-download-validation.md)。

直接保存与限时链接交付共用下载工具，依据任务受理时的运行监听配置选择；只有直接保存的写入权限失败可以回退为链接，复用同一份准备包。直接保存通过目录句柄约束写入，完成还原后发布一个顶层对象或包含多个对象的结果目录；链接通过独立 HTTP 文件接口交付 `.gz`、`.tar.gz` 或原样文件。传输体积统一不超过 1 GiB，原始及还原体积受任务时限与磁盘空间约束，不另设固定上限。

领取缓存由 `internal/application/downloadcache` 管理，位于应用根目录下的 `cache/mcp-downloads`，与操作历史独立。完整文件就绪后在受控文件名中记录 30 分钟的 UTC 到期时间；不保存链接表、过期元数据文件或数据库。服务级内存密钥保护文件标识与建议保存名，HTTP 请求只检查凭据及文件状态，不读取正文计算内容哈希。每次启动生成新密钥，旧链接不恢复；已就绪链接不依赖远端登录状态。

缓存通过文件锁独占管理，总额度 8 GiB、最多 50 个文件，接收前预留完整体积；未删除的残留及活动领取仍占额度。启动清理可识别旧残留，每分钟清理空闲过期文件，停止时清理可释放内容；未知名称、符号链接及用户最终文件不自动删除。HTTP 正文领取单独限制为全局 4 路、同一文件 2 路，60 秒无进展或单次 15 分钟终止请求，避免受 MCP 查询窗口截断。完整规则见 [MCP 文件传输设计](specs/agent-mcp-file-transfer.md)。

MCP 本机上传已接入共享 Engine、History 与 CLI／GUI 工具，明确要求源文件属于服务电脑。普通文件和目录由 Go 准备压缩包，已有压缩文件保持打开的源句柄；传输复用 SFTP 与 ZMODEM 发送能力。远端程序与下载共用监督、取消和结束确认，上传清单经标准输入发送，避免命令参数长度限制。SFTP 暂存映射以随机内容跨协议验证，失败后通过专用 SSH 执行 `rz`，复用同一份准备内容。还原在目标目录内的隔离位置完成，以系统提供的排他重命名逐项发布，遇到冲突或不支持所需语义时失败。每项上传预留两条连接，上传元数据与活动预留共用独立的 64 MiB 上限；清理不删除已发布文件。HTTP 中转已接入同一远端流程，具体边界见[上传设计](specs/agent-mcp-file-transfer.md#上传)。

HTTP 上传缓存独立位于应用目录的 `cache/mcp-uploads`，以文件锁保持独占，接收前预留 8 GiB／50 个对象额度。准备阶段固定目标身份和归档清单，限时凭据仅授权单个对象的 PUT；MCP 与正文请求沿用相同 Host、Origin 和 TLS 约束，正文采用独立并发、空闲和总时限。收齐后禁止改写，提交在共享请求登记与容量受理中单次接管只读句柄，重新校验身份和授权，再进入既有上传任务。来源元数据和凭据仅存在于当前实例内存，缓存不提供通用本机文件访问。清理保护活动接收和任务句柄，失败残留继续占额度；告警通过有界队列交给共享日志，避免受理锁与日志锁重入。

MCP 默认远端时限模式的非交互命令在各自的执行通道内携带停止控制，业务命令的标准输入保持关闭。共享核心先验证控制能经实际 SSH 路径送达目标，再开放该模式；取消、确认期限和清理均归属于具体任务，不依赖网关转发 SSH 信号，也不影响后续复用连接的任务。

JumpAccess 已建立单一 Go module、`cmd/jumpctl` CLI 入口和 `cmd/jumpaccess` Wails 桌面入口。跨平台应用目录、保留未知字段并校验已知字段的 TOML 配置、OAuth Token 生命周期、JumpServer 连接准备协议、直接 SSH 客户端和通用 ProxyCommand SSH server façade 已由 CLI 使用；GUI 已接通类型化桌面应用 API、手工 OAuth 回调、进程生命周期内自动续期、分页资源与 Alias 管理、统一主题、可持久化 Tab 工作区、多 xterm SSH 会话、独立 SFTP 文件页和 Wails 事件桥接。Windows 使用前端自绘标题栏与窗口按钮，macOS 使用隐藏内嵌标题栏并保留原生 traffic lights。真实环境与平台验证按能力记录，见 [MCP 当前验证状态](specs/agent-mcp.md#当前验证状态)和 [Linux 验证记录](specs/linux-support.md#5-验证与发布)。

## 系统范围与整体架构

JumpAccess 使用单个 Go module `github.com/cmstar/jumpaccess` 承载共享能力，由多个可执行入口复用：

- `jumpctl` 既可以作为独立 SSH 客户端运行，也可以作为通用 SSH `ProxyCommand` 被外部客户端调用。
- `jumpaccess` 是基于 Wails 2 的桌面入口，负责认证、资源管理、直接 SSH 和 SFTP 文件传输，不提供 ProxyCommand 或其他代理能力。
- OAuth、配置、JumpServer API、目标解析、Token 管理和 SSH 能力位于可复用核心中，不能依赖具体 CLI 或 GUI 的表现层。

本项目不安装 Windows Service，也不依赖 JumpServer 桌面 Client 才能完成认证或连接。JumpServer Client `v4.1.6` 仅作为首个协议与行为分析基线。

## 技术栈与技术选择

- 核心实现采用 Go，并保持单一 module。
- 桌面入口采用 Wails 2.14，前端采用 React、TypeScript 和 Vite；Wails 仅位于表现层，不进入共享核心。
- Wails 的 `bindings` build tag 入口只提供可反射的桌面适配器与默认窗口参数，不装配运行时服务或读取用户数据；真实桌面入口才解析应用目录并校验配置。
- OAuth Token 使用应用根目录内受严格权限保护的 Profile 独立文件；ProxyCommand host key 在 Windows/macOS 使用原生凭据存储，在 Linux 使用独立私密文件。
- SSH 使用 `golang.org/x/crypto/ssh`，SFTP 使用 `github.com/pkg/sftp`；OAuth 与 JumpServer API 通过 Go 标准库 `net/http` 实现。CLI 使用 Cobra，TOML 读写使用 `github.com/BurntSushi/toml`；具体版本以根目录 `go.mod` 为准。

## 系统组成与模块职责

以下表格记录当前模块职责；同一模块中的未实施能力会明确标注：

| 逻辑部分 | 当前职责与边界 |
| --- | --- |
| 入口适配器 | `cmd/jumpctl` 和 `internal/cli` 已建立；负责参数与进程 I/O，不承载 JumpServer 协议细节 |
| 应用层 | `internal/application/settings` 承载 Profile、Organization 与 Alias 修改，`internal/application/auth` 承载登录状态与 Token 生命周期，`internal/application/resources` 和 `internal/application/connect` 分别负责资源查询与连接编排 |
| [资产标签与检索](specs/asset-tags.md) | `internal/tags` 负责本机定义、UUID 关联、兼容性判断与查询分词。`internal/application/assetquery` 在资源服务返回的授权范围内匹配资产、别名和标签，供 GUI、CLI 和 MCP 共用。连接解析仍直接使用资源服务 |
| 桌面应用层 | `internal/application/desktop` 把启动状态、Profile 认证摘要、Organization、分页 Asset、Account、Alias、资产标签、快速搜索、GUI 偏好、Tab 工作区和许可证整理为 Wails 可绑定的类型化 API，并协调异步主机密钥确认；本地 Alias 搜索结果与远端 Asset 按 ID 去重 |
| 依赖装配 | `internal/bootstrap` 统一构造 CLI 与 GUI 共用的配置、HTTP、Token、认证、资源和连接服务；终端 I/O 与 ProxyCommand 仍由 CLI 适配层负责 |
| OAuth | `internal/oauth` 已实现 Discovery、Authorization Code + PKCE、严格 state 校验、浏览器启动、`jms://auth/callback` 手工回调、Token 获取、刷新与撤销；GUI 通过内存中的登录尝试完成“打开浏览器—粘贴回调—交换 Token”，发布版私有协议注册与进程间回调转交尚未实现 |
| 配置 | `internal/config` 管理 Profile、Alias、行为配置以及 MCP 网络设置与访问 Token；校验已知字段并原子保存 TOML，与 `internal/guiconfig` 共用 `internal/configfile` 保留其他版本写入的未知字段和较高版本号；OAuth 凭据独立保存 |
| GUI 偏好 | `internal/guiconfig` 独立读取和原子保存 `gui.toml`，按应用外观、终端、Tab 和 MCP 启动行为分组承载主题、终端配色 ID、字体、字号、行高、光标样式与闪烁、右键、多行粘贴警告与回车复制选区等交互、窗口状态和 Tab 顺序/活动项。内置 `terminal-schemes.json` 同时供 Go 校验与前端渲染读取；预览与会话共用终端渲染参数。设置 UI 将终端样式、终端背景图与终端行为拆为同级面板；背景图保存在 `[terminal.background]`，其余共用 `[terminal]`。SSH/SFTP Tab 只保存重连所需描述符，不保存终端输出、目录、传输队列、live session ID 或秘密；该文件不进入 CLI 配置 schema |
| 系统字体 | `internal/systemfont` 隔离 Windows GDI 与 macOS CoreText 字体枚举，向桌面表现层提供已安装等宽字体族；不支持的平台返回空候选并由前端回退到通用 `monospace` 与手工输入 |
| 凭据存储 | `internal/credential` 已实现跨平台私有文件后端；ProxyCommand host key 在 Windows/macOS 使用原生凭据存储，在 Linux 使用独立私密文件 |
| JumpServer 集成 | `internal/jumpserver` 已实现 Organization、Asset、Account、Connection Token 和 `jms://` client-url 协议；`internal/application/connect` 负责资产首个匹配解析、账号选择与连接准备 |
| SSH | `internal/sshclient` 提供 CLI 与 GUI 共用的可注入数据流会话；`internal/application/sshsession` 管理多个 GUI 会话、输入、窗口变化、取消、状态与批量输出；`internal/sshproxy` 将本地 SSH server session 映射到上游 SSH client channel；`internal/sshhostkey` 维护两层主机信任 |
| SFTP | `internal/sftpclient` 在独立 SSH transport 上打开 SFTP subsystem，复用 gateway 主机信任；`internal/application/sftpsession` 管理目录、文件操作和进程内传输队列，流式 I/O 留在 Go，前端只接收元数据与进度 |
| 桌面前端 | `cmd/jumpaccess/frontend` 使用 React 和 xterm.js 表现浏览器式 Tab 栏、Profile、Organization、分页 Asset、资产标签和标签管理、行内 Alias、GUI 偏好及多会话终端；纯 reducer 管理单例页和可重复 SSH/SFTP Tab，生产环境只通过 Wails 绑定访问应用服务，Vite 开发服务器使用独立的内存预览适配器 |

## 关键数据流

### 跨入口共享规则与状态归属

CLI 和 GUI 共用 `bootstrap`、`application/auth`、`application/settings`、`application/resources`、`application/connect` 及 SSH transport。桌面 DTO、原生对话框、终端交互和 ProxyCommand 仍由各自 Adapter 承担；账号歧义、凭据站点绑定等领域判断只保留一个 Implementation。

```mermaid
flowchart TD
  CLI[jumpctl / internal/cli] --> Core[共享应用 Module]
  GUI[Wails / application/desktop] --> Core
  React[React 工作区] --> GUI
  Core --> Auth[auth：凭据生命周期与站点校验]
  Core --> Connect[connect：目标与账号解析]
  Core --> Settings[settings：Profile 与 Alias]
  Connect --> Transport[sshclient / sftpclient / sshupstream]
  Transport --> Trust[sshhostkey：共享 known_hosts]
```

`auth.LockProfile` 统一刷新、登录提交、退出、Profile URL 修改及删除的凭据锁，锁键与应用根目录在两个入口间一致；同时需要配置锁时，固定先取 Profile 凭据锁、再取配置锁。`auth.CommitLogin` 在保存前重新读取 Profile 并核对 Token.Site，资源查询和连接准备在创建客户端前再次核对凭据站点。浏览器交互不持有跨进程锁。GUI 登录交换结果只有在尝试仍有效时才能提交；取消或替换的尝试不能写回凭据。当前没有持久化的登录代际：其他进程退出登录不会撤销已经打开的浏览器授权意图，同名同 URL 的 Profile 删除后重建也不能识别旧授权意图；需要更强契约时应增加跨进程代际，而不是长时间持锁等待浏览器。

`connect.ResolvePermittedAccount` 是显式账号引用的唯一解析入口，连接准备和 GUI Alias 绑定共同使用；重复匹配返回歧义错误。CLI 的交互选择及连接伪账号仍属于连接用例，GUI 清空 Alias 账号仍表示连接时询问。

GUI 新建 Alias 使用 `settings.CreateAlias`，在配置锁内原子检查名称未占用并写入；CLI `alias set` 继续使用允许替换的 `SetAlias`。二者复用同一配置修改 Module，但保留创建与设置的不同契约。

每个 SSH Tab 持有独立的 xterm 实例，切换页面只隐藏或显示终端，后台继续解析输出；有 SSH 输出时重连沿用同一实例与输出队列，关闭 Tab 或退出应用时才释放；从未收到 SSH 输出、仅有本地连接提示时，重连更换空队列并重建终端，清除旧提示。历史由 xterm 按 `terminal.scrollback_lines` 管理，默认 10,000，接受 0–50,000 的整数；各 Tab 独立计算，不共享额度。自动折行计入显示行数，窗口缩小导致超限时沿用 xterm 的即时裁剪行为。`model/terminalOutput` 只排队尚未解析的输出，xterm 写回调完成后释放；事件桥在文本解析完成或 ZMODEM 数据处理完成后确认输出块，关闭时解除等待。不再另存固定字符额度的长期原始历史，也不在切换 Tab 时重放输出。后台终端保留最后的网格尺寸，激活时重新 fit，隐藏时不抢焦点。断连与重连提示同样排队，待旧输出解析完成后恢复终端模式并追加；备用屏幕的最后画面转为普通文本追加到主缓冲，颜色与交互状态不延续。建连返回前的待解析输出整体接入原 Tab 队列，保持顺序与解析后确认。

`model/useHostKeyPrompts` 按请求 ID 排队，异步决定仅移除对应请求，已失效的请求不会堵住后续确认。资产授权详情属于 Profile/Organization 上下文，切换上下文必须清理旧详情及待处理操作。

GUI 分别维护资产页当前结果和当前 Profile／Organization 累计加载的资产集合；分页或搜索返回的资产按 ID 合并更新，完整的无搜索结果则替换集合。手动同步和每 24 小时的自动同步共用一个入口，按搜索词重读已浏览的分页，并对缓存差集从授权资产列表按 ids 分批核对，每批最多 100 个 ID。分页、核对和认证状态读取全部成功后统一更新视图与缓存。快速连接用自己的搜索词筛选已加载资产，并匹配当前 Profile 和 Organization 的本地 Alias。命中尚未加载的目标时，按绑定的资产引用补查，将成功返回的资产、账号和协议信息加入当前窗口缓存。同一目标的多个别名共用补查结果。多关键词、含空格的短语、命中尚未加载资产的标签或集合为空时，快速连接调用共享检索服务补充结果。Alias 修改同步更新列表、集合、快速搜索结果及详情。切换上下文、退出登录或修改当前站点地址时清理集合，集合不持久化。快速搜索按 effect 生命周期隔离已经发出的请求；旧查询、旧 Profile 和已经关闭的搜索窗口不再接收其迟到结果或错误。SFTP 修改弹窗绑定发起时的 Session ID，断连和重连清理旧目录、选择与弹窗；操作代际用于隔离旧修改、原生文件选择和冲突决定的异步完成。代际隔离只防止旧结果更新新界面，已经发到远端的操作仍由原 Session 的后端生命周期负责。

浏览器演示通过独立的 Vite `demo` 模式加载真实 React 界面与 `createPreviewBackend` 内存实例，提供已配置、首次使用、登录过期和 MCP 首次配置场景；刷新页面重置数据。模拟 SSH 仅解释预设命令，SFTP 仅操作内存目录。MCP 通过独立内存后端模拟服务生命周期、连接管理和分级日志，使用显式标识的演示 Token，不监听端口、不执行远端命令。演示模块不进入正常生产前端构建，也不装配 Go 服务或访问正式配置和凭据。桌面程序尚无演示启动参数。文档截图由独立 Playwright 脚本在人工触发时生成，输出到 `docs/screenshots`，支持只运行 MCP 场景，不属于构建、测试或发布流程。

资产页和设置页的组件生命周期跟随对应 Tab 是否存在；切换时通过 `hidden` 隐藏页面并保留 DOM、滚动位置及设置导航状态，关闭 Tab 才卸载。不活跃页面不占布局或参与键盘焦点导航，临时视图状态不写入 `gui.toml`。

桌面 Asset DTO 同时保留类型、类别的稳定标识与显示名称；`AssetIcon` 只根据这些元数据选择图标，连接入口仍由授权协议决定。资产列表与详情复用 `AssetAliasItem` 和既有 Alias 应用操作，详情不维护独立的别名副本。详情加载失败在相应资产内显示并允许重试，与无授权协议状态区分。

新 Tab 的插入位置由 Tab reducer 统一处理，桌面前端传入当前 GUI 偏好 `tabs.new_tab_position`：`end` 追加到末尾，`after_current` 插入当前 Tab 右侧。单例页和 SSH/SFTP 页共用该规则；已存在单例页的激活及工作区恢复不重排 Tab。

桌面 Tab 导航使用 Windows/macOS 共用的 `Control+Tab` / `Control+Shift+Tab`，由前端捕获完整按键序列，Tab reducer 按当前排列循环激活；组合键不会进入 xterm 或发送给 SSH。模态弹窗期间不切换，全屏时复用窗口恢复流程，成功后才激活目标；切换后将目标标签滚动至可见范围，SSH 恢复终端焦点，其他页面聚焦对应 Tab 按钮。快捷键聚焦使用选中底色提示，不额外显示按钮焦点框；失焦或改用普通 Tab、方向键等键盘导航后恢复默认焦点提示。

终端当前使用 xterm DOM 渲染器。产品光标值 `quarter_block` 在共用渲染参数中映射为原生 `underline`，预览和会话宿主通过限定 CSS 将其加粗为字符格高度的约 25%，沿用原生光标颜色与闪烁。此适配依赖 DOM 光标结构；将来切换 Canvas/WebGL 渲染器或升级 xterm 时，必须重新验证或补充对应实现，不能直接把产品自定义值传给 xterm。

终端背景由应用级 Provider 统一加载，预览和 SSH 会话共用独立的背景容器。容器以终端方案底色打底，图片层单独设置透明度；xterm 创建时启用透明背景支持，图片加载成功后仅把默认背景的 alpha 设为 0，保留 RGB、ANSI 色、光标和选区参数。背景范围包含终端内容及内边距，排除外层框体和工具栏，固定在可视区域并不随输出滚动；切换图片或开关只更新显示，不重建终端和 SSH Session。图片失败时恢复纯色，设置页显示原因。

### 浏览器登录

1. 用户执行独立的认证命令。
2. 程序生成 PKCE 和防伪状态，默认启动系统浏览器；CLI 并发接收手工回调和启动器结果，Linux 的 `xdg-open` 持续运行不阻塞授权，等待回调期间打开失败则报错并提示使用 `--no-browser`。CLI 指定 `--no-browser` 时只打印授权地址并等待手工回调，浏览器可以位于另一台能访问 JumpServer 的电脑上，无需同时指定 `--manual`。
3. JumpServer 完成授权后生成 `jms://auth/callback`。当前开发版由用户把该链接或包含它的确认页 URL 粘贴回终端；发布版计划由已注册的私有协议处理程序自动接收。
4. 程序严格校验回调目标和 `state`，使用原登录进程持有的 PKCE verifier 交换 Token，并把敏感 Token 原子写入该 Profile 的私有凭据文件。
5. Profile、Alias 等非敏感信息继续保存在 TOML 配置中。

当前实现依据 `v4.1.6` 使用 OAuth Discovery、`write read` scopes、S256 PKCE 和服务器已登记的 `jms://auth/callback`。真实环境已确认服务器拒绝未登记的 `http://127.0.0.1:14876/auth/callback`，并能为 `jms://auth/callback` 生成外部跳转确认页；MFA、Token 交换与完整登录仍需继续验证。

当前开发版默认采用手工回调，`jumpctl auth login --manual` 和 GUI 的回调粘贴框使用同一套严格校验。GUI 只在进程内、限时保存 state 和 PKCE verifier，成功、取消或超时后清除，不写入配置或磁盘。正式发布后，默认模式计划注册 `jms` 私有协议：操作系统启动 callback 子进程，子进程通过受限于当前用户的本地 IPC 把原始 URL 交给等待中的登录进程，再由后者完成 state/PKCE 校验和换 Token。不安装 Windows Service，也不把 PKCE verifier 持久化。手工模式作为长期能力永久保留，支持官方客户端仍占用 `jms` 协议、设备策略禁止协议注册或用户主动不注册的环境。

同一操作系统用户下不能按 URL 路径把 `jms` scheme 同时路由给两个程序。发布版注册协议时必须检测现有处理程序、明确告知冲突且不得静默覆盖；选择手工模式时不修改协议注册。

### 连接准备与 SSH 会话

`sshclient.Open` 的建连超时和取消覆盖 TCP、SSH 握手、session channel、PTY 及 Shell 请求；建连完成后，该超时不再控制活动 Session。`known_hosts` 每次验证都读取当前内容，保存信任使用跨进程文件锁；等待锁响应调用方取消，并有独立的 10 秒等待上限。等待用户确认不持锁，确认后重新核对，防止并行 CLI/GUI 写入相互冲突或重复的密钥。

1. 应用根据当前 Profile、Organization、Asset、Account 和 Alias 解析连接目标；人用入口的资产搜索逐页查找首个完整匹配，账号保留唯一性与交互选择规则。MCP 名称查询须确认资产和账号唯一，歧义时返回候选与查询范围，不能选择首项。
2. 在创建新连接前检查 Access Token；临近过期时使用 Refresh Token 刷新。多个 CLI 进程通过 Profile 级文件锁避免并发轮换 Refresh Token。
3. 应用通过 JumpServer API 获取创建 SSH 会话所需的短期连接信息。
4. SSH 会话建立后，其生命周期与 OAuth Access Token 解耦。后续 Token 刷新或刷新失败不得主动中断已有会话。

直接模式在 CLI 终端支持 Account 选择；GUI 从资产连接时若存在多个 Account 会先要求明确选择，从 Alias 连接时使用其绑定 Account，未绑定时同样要求选择。GUI 允许多个 SSH Tab 并行存在，通过 Wails 事件批量传递终端输出，并在桌面程序退出时关闭全部活动会话。活动 GUI Session 使用需要应答的 SSH keepalive global request 测量 JumpAccess 到 JumpServer SSH 网关的往返延迟，立即探测一次并每 3 秒更新；延迟通过独立 Wails 事件传递，不写入终端数据或持久化工作区，也不表示网关到最终 Asset 的链路耗时。GUI 远端断开或连接失败只会清理 live session，不会移除 Tab；终端追加 `Connection closed.` 与 `Press Enter to reconnect ...`，仅无修饰键 Enter 触发重连。回车及工具栏重连都在原内容后追加 `Reconnecting ...` 和新连接输出，有 SSH 输出的 Tab 在失败重试时保留之前的显示，所有连接共用该 Tab 的历史行数额度；仅有本地连接提示时重连从空屏开始。CLI 直接 SSH 没有内置回车重连循环，输出由外部终端管理；ProxyCommand 继续字节透传。两种直接模式在首次遇到未知 gateway 主机密钥时都显示 SHA-256 指纹并要求明确确认；GUI 的确认请求与具体会话 context 绑定，取消会话会解除等待。信任记录写入应用根目录下的 `known_hosts`；已知主机密钥变化始终失败。GUI 的 OAuth 刷新监督器使用独立 context，随桌面进程启动和停止，每轮重新读取配置与凭据并检查所有保存了 Refresh Token 的 Profile；它只为后续 API 请求维护 Token，不拥有 SSH client/session。

### 桌面 SSH 全屏

全屏由应用层 `useTerminalFullscreen` 拦截捕获阶段的键盘事件，通过桌面适配器 `SetWindowFullscreen` 串行调用 Wails 原生窗口接口。桌面适配器保留进入前的普通边界与最大化标记，全屏期间退出程序使用该快照保存配置；退出后复用显示器恢复逻辑。macOS 禁用 Esc 自动退出全屏，并等待动画边界稳定。前端在原生状态确认后隐藏框体，复用现有 xterm 与 ResizeObserver；系统退出全屏时同步恢复界面，最小化不视为退出。

`terminal.fullscreen_hide_toolbar` 默认 true，控制全屏时 SSH 工具栏（含传输区域）是否隐藏，独立于普通窗口的状态栏设置。设置、演示数据与 Wails 偏好映射保持一致；浏览器演示报告不支持原生全屏，不使用网页全屏模拟桌面窗口状态。

### 桌面 ZMODEM

取消传输先使旧异步回调失效，再经发送队列发送 8 个 CAN 和 10 个退格组成的取消序列；发送队列的先前失败不得阻止取消信号。协议库 `abort()` 后会把剩余数据当作普通终端输出，因此控制器在解析入口隔离取消后的在途数据，立即丢弃并完成输出确认，不继续写入下载文件。取消信号发送成功后等待 500 ms 无数据的静默窗口，每个迟到数据块重新计时；本地文件清理与静默窗口都结束后才恢复输入和显示取消结果。静默窗口是流恢复策略，不代表远端明确确认；期间的 Shell 提示符可能被一并丢弃。终端保留原有传输进度行中的 `Transfer cancelled`，不额外打印要求按 Enter 刷新的提示，也不主动向远端发送回车。10 秒仍未停止或取消信号发送失败时提示重新连接 SSH，并继续隔离数据，不误报取消完成。销毁会话清除计时器和等待任务。

SSH ZMODEM 协议由前端 `lib/zmodem.ts` 的会话级控制器和 `zmodem.js` 0.1.10 实现。控制器在 App 层按 live session ID 管理，不依赖活动 Tab 或 xterm 的渲染生命周期。先收齐起始帧，协议字节不写入终端历史；用户选择上传文件，或后端按下载偏好取得目录授权后才确认握手、发送协议应答。

`sshsession` 对桌面输出使用 Base64 和有序序号，每块最多 32 KiB。前端解析并将下载内容交给 Go 端缓冲或文件写入后确认该块，后端再继续输出，形成到 SSH channel 的反压。普通文本使用流式 UTF-8 解码。CLI 使用独立的直接终端适配器。

`internal/application/zmodemfiles` 持有原生对话框授权的文件句柄，以及原生对话框或用户保存的自动下载偏好产生的目录授权；上传最多每次读取 64 KiB，下载协议块交给 Go 端 `bufio.Writer`，JS 不缓存整文件。所有 live Session 共用 50 MiB 的下载缓冲额度，单文件预留容量为声明大小与剩余额度的较小值；额度耗尽时直接写文件。能容纳的文件收齐后保存，较大文件在缓冲满后分批写入。额度限制活动下载缓冲，不包含运行时、桥接临时对象和操作系统缓存。下载拒绝路径分隔符、控制字符、Windows 设备名和 ADS，使用排他创建避免覆盖；同名文件添加数字后缀。完成时核对大小、Flush 后 Sync，成功才报告完成；取消、错误、断连及退出丢弃剩余缓冲，清理未完成文件和授权并释放额度。ZMODEM 的受限二进制块跨 Wails 桥接；独立 SFTP 的文件流仍全部留在 Go。

桌面 SSH 下载目录策略位于 `cmd/jumpaccess/download_directory.go`，复用 `internal/downloads` 的系统目录解析。GUI 偏好使用 `[downloads]` 配置分组，界面将“下载保存位置”放在“终端行为”面板内；支持固定从系统下载目录询问、自动下载到系统目录、记住上次目录询问、自动下载到指定目录。目录历史仅由 Go 端在选择并授权成功后以锁保护的 read-modify-write 更新，不发送到前端。`SavePreferences` 仅更新模式与指定目录，保留目录历史，避免与并发的会话选择或工作区保存互相覆盖。
`lib/zmodemProgress.ts` 将字节计数格式化为终端中的本地进度行，约每 100 ms 使用 CR 和清行刷新，本机完整文件路径单独一行并过滤控制字符。上传显示 `Upload <path>`，下载显示 `Download to <path>`；Go 文件元数据返回绝对 `path`，下载采用排他创建后实际文件名，包含同名另存后缀。协议上传仍仅发送 `name`，本机路径不进入 SSH 输入或 ZMODEM 文件元数据。应用生成的 SSH 终端文案统一使用英文，文件名和服务器原始输出不翻译；可能为中文的后端错误详情留在顶部传输区域，终端显示英文失败提示。进度只进入显示和历史，不进入 SSH 输入或协议解析。会话控制器在整批传输结束、有成功文件且后端清理完成后发出一次完成回调，App 按完成回调所属的 live session ID 查找 SSH Tab，复用 Tab 标题规则优先取别名、无别名时取资产名称，将其加在消息前（如 `alias1 下载完成：xxx.txt`），通过通用 `showInfo` 显示顶部中央提示，不依赖当前活动 Tab，也不通过匹配状态文案推断成功。完成消息附带本批次成功文件的文件名，多文件以顿号连接；只使用 Go 返回的 `name`，不包含本机路径，下载同名另存时显示实际文件名。文件名列表按批次重置，上传被跳过的文件不计入。取消、失败、断连、空批次和上传全部跳过不发完成回调。收齐后仍显示 99% 及 `Saving` 或 `Waiting for confirmation`，完成保存或远端确认后才显示 100% 和 `Complete`；零字节文件同样等待完成。下一下载文件等待上一文件保存结束。为防止本地保存期间到达的 Shell 提示符被进度覆盖，普通输出暂存最多 64 Ki 字符，进度结束换行后恢复；超限时停止该文件的终端进度重画并立即恢复输出，顶部传输区域继续计数。

终端完成行通过 `ZmodemProgress` 追加 `Elapsed` 耗时和 `Avg` 平均速度。每次 `start` 记录 `performance.now()` 单调时间，仅在保存成功或远端确认后的 `end(..., true)` 计算并输出，避免系统时钟校正影响结果；计时包含该文件的本地读写及最终确认，不包含原生选择器和文件间等待。平均速度按该文件已传输字节数除以未取整的耗时计算，沿用 B、KiB、MiB、GiB 单位；耗时显示到百分之一秒，长传输显示小时／分钟。不足 0.01 秒显示 `<0.01 s`，空文件速度为 `0 B/s`；非空文件在计时器尚未产生时间差时显示 `—`，避免除零。下一文件重置计时，取消、失败、跳过和中断不输出成功统计。GUI 统计在终端本地显示层实现，CLI 按下文采用相同口径。

能力探测在同一 SSH transport 上请求独立 `exec` channel，分别检查 PATH 中的 `rz` 和 `sz`，超时为 5 秒。响应不匹配或网关拒绝时为未知，不能当作未安装，也不向交互 PTY 自动写探测命令。手工命令握手能证实对应方向的能力。工具栏向当前 PTY 写入 `rz` 或引用后的单文件 `sz -- <path>`，用户需要处于 Shell 提示符。普通终端输入在传输期间由后端暂停，二进制协议输入单独放行。

文件选择最多等待 5 分钟，传输无数据活动最多等待 60 秒，可手工取消。每个 Session 同时传输一个批次，不持久化能力、进度或授权。真实 JumpServer 策略下的兼容性仍需本机 smoke test。

Windows 在 ZMODEM 原生文件选择器打开前和返回后，检查当前前台窗口是否属于本进程。指针隐藏且没有按住鼠标按钮时，向其 WebView 子窗口发送原生鼠标移动通知，由 Chromium 恢复指针可见性，规避 WebView2 152 的回归（[上游问题 #5687](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5687)）。不移动实际鼠标、不修改系统设置或 `ShowCursor` 计数；通知超时有上限。非 Windows 不应用此兼容项。Wails 的 WebView2 loader 会清空额外浏览器环境参数，因此不能仅通过设置 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 关闭该功能。

### 独立 SFTP 会话

SFTP 连接准备使用 `protocol=sftp`、`connect_method=sftp_client`，并校验资产授权协议。连接到 client-url 返回的 gateway，使用短期 Connection Token 请求 `sftp` subsystem，不启动 Shell，也不复用 SSH Tab 的连接。两种连接共享 `known_hosts` 和主机密钥确认。

从 SSH 打开 SFTP 时，桌面适配器用原 Session 的 Profile、Organization、Asset ID 和 Account 固定连接身份。目录仅取打开时的 OSC 7 快照。KoKo 的 `/` 是平台配置的 SFTP 根目录；只有已知 `sftp_home` 的物理映射时，才把 SSH 目录换算为 SFTP 路径。无法映射或访问时静默尝试 home／起始目录，不假设 `/home/<username>`。文件浏览与终端此后独立。

上传和下载使用原生文件选择器及 Wails 文件拖入；Go 逐文件流式传输，冲突等待、取消和重试由会话队列负责。文件内容不跨 Wails 事件桥。传输临时文件在成功后发布为目标文件；递归操作跳过已识别的符号链接；针对 KoKo 的文件类型兼容行为，通过 READLINK 补充识别。关闭连接会取消其任务，切换 Tab 不影响任务；退出前有未完成任务时先请求前端确认。

文件类型检查兼容普通文件 READLINK 的两类返回：OpenSSH 将 `EINVAL` 编码为 `SSH_FX_BAD_MESSAGE`（`Bad message`），pkg/sftp 使用 `SSH_FX_FAILURE`；KoKo 可能再将上游 status 包装为一层 Failure。只有已知的非链接返回才继续 Lstat，权限拒绝、未实现和未知错误仍返回失败；READLINK 成功时保留符号链接类型，避免递归进入目标。此兼容仅用于 READLINK，不全局忽略下载或删除操作的 Bad message。

### CLI ZMODEM

`sshclient.Runner` 在 stdin/stdout 均为终端时，把输出交给 `internal/clitransfer`，默认识别 CRC 有效的起始帧。普通 SSH 字节不变；文件选择期间键盘仅进入本地路径提示，传输期间只处理本地 Ctrl+C，完成后恢复远端输入。用户选择期间若远端输出普通文本，则请求失效，不再向 Shell 发送协议应答。起始帧前缀等待上限为 1 秒，本地选择为 5 分钟，协议读写空闲为 60 秒；取消残留数据只在有限窗口内丢弃，并提示 Enter 刷新 Shell。写入串行且可取消，阻塞的远端写入通过关闭会话解除，输出解析提前退出时先关闭管道再等待 SSH 结束。

`internal/zmodem` 是独立 Go 协议层：接收 CRC16/CRC32，发送 CRC16，子包最多 8 KiB，发送确认窗口最多 1 MiB 并遵循远端缓冲声明；校验 CRC 和 32 位文件偏移，支持多文件下载、上传恢复偏移、有限重传及远端跳过。普通终端数据和远端协议在 Go 层分流，不运行 JavaScript，不依赖本机 `rz` / `sz`。下载复用 `zmodemfiles.Store` 的名称校验、排他创建、50 MiB 缓冲和清理规则；上传由本地明确选择的普通文件句柄提供可定位读取。文件小于 4 GiB，协议不提供目录传输。

`internal/clitransfer` 的进度显示在每个文件成功完成后追加 `Elapsed` 和 `Avg`，沿用 CLI 的 ` - ` 分隔符，统计口径、时间精度及速度单位与 GUI 一致。上传在本地文件选择结束、调用 `zmodem.Send` 前记录带单调时钟的 `time.Now()`，下载在创建文件后的首个进度回调记录；直到协议报告保存成功或远端确认完成才输出统计。首个进度回调的偏移作为本次传输起点，平均速度按最终偏移减去起点后的有效字节数计算，排除上传续传时远端已有内容，也不重复累计重传字节。下一文件（即使同名）重置计时；取消、失败、断连和远端跳过不显示该文件的成功统计。

`internal/downloads` 提供系统目录解析：Windows Known Folder 遵循用户重定向，macOS CGO 构建通过 Foundation 读取 Downloads；Linux 及 macOS 无 CGO 构建使用 `~/Downloads`，不读取 `XDG_DOWNLOAD_DIR`，路径不可用时由 CLI 请求另选目录。`jumpctl ssh --download-dir` 只覆盖本次连接，不修改持久配置。非终端 I/O 和 `jumpctl proxy` 保持透传。

### 通用 ProxyCommand

兼容客户端通过 stdin/stdout 启动 `jumpctl proxy`。该模式的目标契约是：

- stdout 仅承载 SSH 协议数据；诊断信息只写入 stderr。
- 未登录、Refresh Token 失效、账号歧义等错误以明确诊断和非零退出码返回。
- Proxy 模式不触发需要人工操作的浏览器登录；用户应先通过独立认证命令登录。
- 功能和文档不与 Tabby 或其他单一客户端耦合。

当前实现不是普通 TCP 转发，而是先完成全部非交互 preflight，再在 stdin/stdout 上启动本地 SSH server façade，同时用 JumpServer 动态连接凭据建立已校验主机密钥的上游 SSH client。它转发 session channel 的 env、PTY、shell/exec、窗口变化、信号、stdout、extended stderr 和退出状态；拒绝端口转发、agent、X11、SFTP/subsystem 及未知请求。

ProxyCommand 有两层独立主机信任：

1. 外部 SSH 客户端验证 JumpAccess façade 的稳定 Ed25519 host key；私钥在 Windows/macOS 使用操作系统凭据存储，在 Linux 使用应用根目录下权限受限的 `ssh/proxy_host_ed25519_key`。
2. JumpAccess 使用应用根目录的 `known_hosts` 验证上游 JumpServer gateway。Proxy 模式不接受未知密钥，用户需先通过直接 SSH 审阅指纹。

## 数据与平台边界

当前用户应用根目录下的 `tags.json` 保存所有 Profile 共用的明文标签。标签变更使用独立文件锁，持锁重读修订号后通过同目录临时文件替换。未知格式或修订冲突会拒绝写入。桌面端通过 `ListTags` 与 `ChangeTag` 获取和更新本机数据。MCP 的 `list_tags` 仅返回本机定义，无需访问 JumpServer。资产标签值仅对已授权资产可见，设置和移除时先在指定 Profile 和组织中核实资产 UUID，再通过共享标签存储更新该资产的关联。标签数据不写入 JumpServer。

`config.toml` 与 `gui.toml` 采用前向兼容读写：未知字段不阻止启动，较高版本号在已知结构仍可解析且校验通过时允许读取；现有旧版 GUI 迁移继续生效。保存前重新读取原文件，按当前模型更新已知字段，保留未知字段及较高版本号，不将已经删除的 Profile、Alias 或 Tab 恢复回来。Tab 扩展字段按 ID 对应，排序不改变归属；原文件无法解析时停止保存，避免丢失未知数据。保存保留字段值，不承诺保留 TOML 注释与排版；未知字段在当前版本中不生效。决策及兼容边界见 [配置前向兼容](decisions/20261029-config-forward-compatibility.md)。

每个用户使用单一应用根目录：

- Windows：`%LOCALAPPDATA%\JumpAccess`
- macOS：`~/Library/Application Support/JumpAccess`
- Linux：`$XDG_CONFIG_HOME/JumpAccess`，未设置 `XDG_CONFIG_HOME` 时为 `~/.config/JumpAccess`

共享的 Profile、Organization、Alias 和连接行为保存在根目录的 `config.toml`；应用外观、终端显示与交互、Tab 行为、MCP 自动启动偏好、窗口状态和 Tab 工作区单独保存在 `gui.toml`，CLI 不读取后者。窗口状态使用显示器标识、显示器工作区内的相对坐标和普通窗口尺寸保存；启动时先在隐藏状态下解析目标显示器、约束到当前可见工作区，再显示或最大化窗口。原显示器不存在时回退到主显示器居中，分辨率或工作区变化时收回越界部分。窗口最大化退出时保存最大化标记并保留最近的普通窗口边界；普通状态退出时更新显示器、坐标和大小；由自绘按钮最小化前记录普通边界，恢复获得焦点时校正到原显示器。工作区在 Tab 增删、切换或排序后串行保存；重启时恢复顺序与活动项，SSH/SFTP Tab 一律以断连状态恢复且不自动连接。配置写入使用同一应用目录中的跨进程锁串行化 read-modify-write，避免并发修改相互覆盖。`known_hosts` 也位于该根目录下。OAuth Access Token 与 Refresh Token 位于 `credentials` 子目录，每个 Profile 对应一个 JSON 文件；文件名使用 `oauth/` 加精确 Profile 名的 SHA-256 摘要，因此不受文件系统非法字符、保留名或路径长度影响，也不会因字符替换发生碰撞。Profile 本身不按文件名规则规范化。

`credentials` 是敏感数据边界。Windows 为目录和文件设置不继承的受保护 DACL，只允许当前用户与 `SYSTEM`；macOS 与 Linux 要求目录归当前用户所有且权限为 `0700`，文件权限为 `0600`。读取时拒绝重解析点或符号链接、错误所有者和过宽权限；更新时在同目录创建私有临时文件、刷盘并原子替换。

OAuth Token 不读取或写入 ProxyCommand 凭据存储。ProxyCommand façade 的稳定 Ed25519 host key 在 Windows/macOS 使用原生凭据存储，在 Linux 使用应用根目录下的 `ssh/proxy_host_ed25519_key`，与 OAuth Token 文件分离。Linux 的 `ssh` 目录权限为 `0700`，密钥文件为 `0600`，依赖当前用户所有权与 Unix 文件权限保护，无需桌面 Keyring。

各平台在读取、首次生成和保存 ProxyCommand host key 时，统一持有应用根目录 `locks/ssh-proxy-host-key.lock` 的跨进程锁，确保并发首次连接复用同一把密钥。锁等待遵循调用者上下文，最长 10 秒；已有密钥无法解析时返回错误，不自动覆盖。

## 外部集成

- JumpServer：提供 OAuth、资源查询和连接准备接口；首个参考基线为 Client `v4.1.6` 对应行为。
- 系统浏览器：承载用户授权和可能存在的 MFA 流程。
- 文件系统与平台 ACL：保存并保护 OAuth Token。
- Windows Credential Manager / macOS Keychain / Linux 私密文件：仅保存 ProxyCommand host key。
- 支持 SSH `ProxyCommand` 的客户端：通过标准输入输出调用通用代理模式。

## 兼容性验证边界

实现、自动化测试和真实环境验收分别描述。已通过的目标与版本不自动代表其他 JumpServer 部署、终端客户端或平台；下列边界需随相关变更继续核对：

- OAuth MFA、Token 交换和 Refresh Token 轮换的真实服务器兼容性；私有协议注册／IPC 仍属未实现范围，不能由手工回调成功推定已支持。
- Organization、Asset、Account、Connection Token 和连接 URL 的真实服务器兼容性与版本差异。
- ProxyCommand 与真实终端客户端的兼容性，以及窗口变化、信号和退出状态的真实环境表现。
- Windows、macOS 与 Linux 凭据文件权限及构建产物的实际行为；构建成功不能替代对应平台的运行验收。
