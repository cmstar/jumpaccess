# 开发说明

## 当前阶段

Go 工程、CLI 配置能力、OAuth Token 生命周期、JumpServer 连接准备协议、直接 SSH 和通用 ProxyCommand 已经建立；Wails GUI 已接通类型化资源 API、手工 OAuth 回调、进程生命周期内自动续期、Profile/Organization、分页资产与行内 Alias 管理、GUI 偏好、可持久化 Tab 工作区、无标准标题栏窗口、多 xterm SSH 会话和独立 SFTP 文件传输。CLI 与 GUI 共用 MCP 核心，CLI 已支持 Linux。真实环境验证按能力和平台分别记录，见 [MCP 当前验证状态](specs/agent-mcp.md#当前验证状态)与 [Linux 验证记录](specs/linux-support.md#5-验证与发布)；不能把某一入口或历史版本的结果扩展到其他范围。

## 技术栈、版本与开发约束

- 主要实现语言：Go 1.25 或更高版本，以根目录 `go.mod` 为准。
- Module 路径：`github.com/cmstar/jumpaccess`。
- 工程采用单个 Go module，支持多个入口适配器共享核心逻辑。
- 可执行入口包括 `jumpctl` 与 `jumpaccess`；GUI 不得迫使 OAuth、配置、JumpServer API、目标解析或 SSH 逻辑复制一份。
- GUI 使用 Wails 2.14，前端使用 React、TypeScript 和 Vite。Wails 项目根位于 `cmd/jumpaccess`，与根 Go module 共用依赖。
- 前端开发和 CI 使用 Node.js 24；前端依赖和脚本以 `cmd/jumpaccess/frontend/package.json` 与 `package-lock.json` 为准。
- 桌面应用图标的唯一设计源为 `cmd/jumpaccess/build/appicon.svg`；`appicon.png` 是由该 SVG 渲染的 1024×1024 构建输入，Windows 多尺寸图标为 `cmd/jumpaccess/build/windows/icon.ico`。三者使用同一“终端 chevron 穿过跳板网关”标记，不以生成式栅格图作为发布源。
- CLI 支持 Windows、macOS 和 Ubuntu LTS（当前持续验证基线为 Ubuntu 24.04 LTS amd64/arm64）；Ubuntu 22.04 LTS 预期兼容但未纳入持续验证。Wails GUI 目标平台仍为 Windows 和 macOS。详细范围见 [Linux 支持设计](specs/linux-support.md#4-支持矩阵)。
- JumpServer Client `v4.1.6` 是首个协议行为参考，不应成为运行时依赖。

## CLI 与 GUI 共同行为变更

[Agent MCP 设计](specs/agent-mcp.md)也遵循本节约束：完整交付须分别验证 CLI、GUI 的启动与管理，以及相同的 Agent 接入、连接复用、命令执行和文件传输行为。分阶段交付时应明确中间阶段的实际能力；共享核心对既有人用行为的修改仍同步验证两端。当前 CLI 与 GUI 均已接入配置、Token、HTTP 服务及共享工具，CLI 提供前台日志，GUI 提供工作区与连接管理。已执行的真实环境验证及客户端、平台边界统一记录于方案的[当前验证状态](specs/agent-mcp.md#当前验证状态)。

以产品能力判断修改范围。CLI 和 GUI 都支持的功能，其业务规则、结果和通用终端输出属于共同契约；代码是否物理共享、用户示例来自哪一端、先定位到哪个文件，都不能据此缩小为单端修改。用户未明确限定入口时，默认要求两端同时生效。

修改这类功能时必须完成以下步骤：

1. 实施前同时定位 CLI、GUI 的调用路径、输出位置和相关测试，确认哪些逻辑已经共享，哪些仍分别实现。
2. 在同一变更中同步实现两端的共同要求，优先复用已有共享核心；分别实现的适配器和输出层也必须同步检查。某一端已满足要求或已通过共享核心获得变更时，可以不改该端源码，但必须用该入口的验证结果说明，不为凑齐文件改动制造空修改。
3. 按同一组行为和边界条件验证两个入口。生产行为变更遵守 RED–GREEN–REFACTOR；新增输出字段、状态条件或统计规则，须在 CLI 和 GUI 各自的相关测试中覆盖。共享核心测试、协议两端互通测试不能替代 CLI／GUI 各自的用户可见行为验证。
4. 交付前分别核对 CLI 实现与验证、GUI 实现与验证，以及共同规则和入口差异的文档。交付说明明确两端覆盖情况；只完成一端或另一端检查未通过时，不得宣称共同能力已完成。

### ZMODEM 修改对应表

`jumpctl ssh` 与桌面 SSH 终端中的 `sz` / `rz` 是同一项产品能力。修改下列任一共同契约时，都要检查对应的两端实现：

| 修改内容 | CLI 入口 | GUI 入口 | 必须同步核对的内容 |
| --- | --- | --- | --- |
| 协议适配、上传和下载生命周期 | `internal/zmodem/`、`internal/clitransfer/controller.go` | `cmd/jumpaccess/frontend/src/lib/zmodem.ts` | 开始与完成条件、逐文件处理、跳过、失败、取消、断连和清理 |
| 终端进度与结果输出 | `internal/clitransfer/controller.go` 中的 `progress` | `cmd/jumpaccess/frontend/src/lib/zmodemProgress.ts` | 信息项、状态含义、文案、数值单位和精度、统计起止点、平均速度口径、Shell 输出恢复 |
| 本地文件保存和同名保护 | `internal/clitransfer/controller.go` 调用 `internal/application/zmodemfiles/` | `cmd/jumpaccess/zmodem.go` 及前端控制器调用同一文件存储 | 保存成功后才完成、同名另存、空文件、失败或取消后的清理 |

通用终端输出采用同一信息契约。例如新增耗时和平均速度时，两端都必须显示，并使用相同的计时边界、单位和精度，覆盖上传、下载、空文件、多文件和未成功完成的情况；续传等仅某端已支持的协议能力，还要验证该端的统计边界。终端结果文案沿用英文约定。现有 CLI 的 ` - ` 与 GUI 的 ` · ` 等排版差异不要求逐字符相同，但不能用排版或实现语言差异作为遗漏信息项的理由。现有实现差异以代码和架构文档为准，不能把同步修改要求描述成所有历史输出已完全一致。

涉及共同传输行为或输出时，至少运行 `go test -race ./internal/zmodem ./internal/clitransfer ./internal/sshclient` 和 `npm --prefix cmd/jumpaccess/frontend test -- src/lib/zmodem.test.ts src/lib/zmodemProgress.test.ts`。修改共享文件存储、SSH 事件桥或顶部传输组件时，再运行下文对应的相关检查。两套测试应针对本次修改使用一致的输入条件和预期语义；只验证一种上传或下载方向不足以覆盖适用于双向的要求。

### 入口专属交互与范围例外

GUI 的原生文件选择器、工具栏、Tab 和顶部通知，以及 CLI 的本地路径输入提示，可以保留各自的交互方式；这些载体展示的共同传输结果仍受上述约束。`jumpctl proxy` 和非交互 I/O 维持字节透传，不插入本地传输进度或统计。SFTP 当前是 GUI 的独立能力，不因 ZMODEM 同步规则新增 CLI SFTP 功能。

用户明确要求只修改某一入口时，按其范围执行，并在交付说明中标明另一入口是否受影响。新增或调整入口差异时，在对应架构／领域文档中记录原因和适用边界；不能仅以“CLI 和 GUI 是两份实现”为由形成差异。

## 目录边界

当前目录边界：

```text
cmd/jumpctl/        # CLI 入口适配器
cmd/jumpaccess/     # Wails 桌面入口、前端与平台构建资源
internal/appdir/    # 单一应用数据根目录
internal/application/settings/ # Profile 与 Alias 修改用例
internal/bootstrap/ # CLI 与 GUI 共用的依赖装配
internal/application/auth/     # 登录状态、刷新与生命周期编排
internal/application/resources/# Organization、Asset 与 Account 查询
internal/application/desktop/  # Wails 使用的类型化桌面应用 API
internal/application/sshsession/ # GUI 多 SSH 会话与批量输出管理
internal/application/sftpsession/ # GUI SFTP 目录、文件操作与传输队列
internal/cli/       # CLI 参数和输出适配
internal/clitransfer/ # CLI ZMODEM 检测、本地输入切换和进度
internal/zmodem/    # Go ZMODEM 协议收发和 CRC 校验
internal/downloads/ # 系统下载目录查询
internal/config/    # TOML 模型、校验和存储
internal/configfile/ # 跨版本 TOML 字段保留与保存合并
internal/guiconfig/ # GUI 独有偏好与 gui.toml 存储
internal/credential/# 私有文件凭据与原生凭据兼容适配
internal/filelock/  # 多进程配置、凭据生命周期和主机信任锁
internal/jumpserver/# JumpServer REST 与 client-url 协议客户端
internal/oauth/     # OAuth Discovery、PKCE、callback 与 Token 协议
internal/proxyconsole/ # Windows ProxyCommand 控制台脱离与 Ctrl+C 处理
internal/sshclient/ # 直接 SSH 客户端会话
internal/sftpclient/# 独立 SFTP subsystem、路径映射与文件流
internal/sshhostkey/# SSH gateway 主机密钥信任
internal/sshproxy/  # 本地 SSH server 与上游 session 桥接
internal/sshupstream/ # 共享上游 SSH gateway 拨号
internal/stdioconn/ # ProxyCommand stdin/stdout 的 net.Conn 适配
internal/systemfont/# Windows/macOS 已安装等宽字体枚举
internal/systemopen/# 打开配置文件的平台适配
internal/target/    # Profile、Alias 和远程目标解析
internal/terminalprompt/ # Account 与主机密钥的直接模式提示
docs/               # 长期项目知识
```

桌面入口继续使用根目录的同一个 `go.mod`。`cmd/jumpaccess/frontend` 保存 React 前端，`cmd/jumpaccess/build` 保存 Windows 与 macOS 构建资源；入口层只处理表现与进程交互，核心用例不依赖 CLI 框架或 Wails。

## 文档维护

按职责维护现有文档，完整规则保留一个主要归属，其他入口使用摘要或链接。本项目当前的开发约束以本文和 [AGENTS.md](../AGENTS.md) 为入口；出现需要长期单独维护的专项规范时，再通过 [standards/README.md](standards/README.md) 登记。

| 文档入口 | 内容归属与更新时机 |
| --- | --- |
| [README.md](../README.md) | 面向使用者的简介、环境、安装、运行和发布入口；这些入口变化时同步更新 |
| [manual/README.md](manual/README.md) | 面向使用者的入门步骤与功能用法；详细操作、用法示例和使用中的常见问题集中在用户指南，README 和 CLI 参考通过链接引用详细用法；步骤或功能变化时同步更新 |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | 面向贡献者和维护者的 Issue、PR、审查与合并流程；协作约定变化时更新，技术细节链接到本文 |
| [Issue 表单](../.github/ISSUE_TEMPLATE/) / [PR 模板](../.github/pull_request_template.md) | 收集复现、需求、改动范围和验证信息；协作约定或必填信息变化时与贡献指南同步维护 |
| [AGENTS.md](../AGENTS.md) / [CLAUDE.md](../CLAUDE.md) | Agent 按需阅读和工作规则；约束变化时更新 AGENTS，CLAUDE 保持引用同一入口 |
| [architecture.md](architecture.md) | 当前系统组成、模块职责、依赖、数据流和技术选择；架构边界变化时更新，未实施设计明确标注 |
| [domain.md](domain.md) | 业务对象、关系、流程、规则和术语；需求或业务边界变化时更新 |
| [development.md](development.md) | 工程布局、配置、安全、测试、构建和发布约束；工具链、命令或开发流程变化时更新 |
| [cli.md](cli.md) | 当前 CLI 对外契约；命令、参数、输出或兼容性变化时同步更新，继续保留现有路径 |
| [standards/README.md](standards/README.md) | 专项规范用途、维护约定及规范索引；新增或修改专项约束时维护 |
| [releases/README.md](releases/README.md) | 按版本保存的用户可读发布说明；正文随对应版本提交，编写与发布规则见[版本发布规范](standards/release.md) |
| [decisions/README.md](decisions/README.md) | 决策的历史依据与当前、历史两类索引；Agent 新增决策文档（含草案、补录和替代记录）须事先取得用户明确确认；重要取舍或有效范围变化时维护状态与后续说明 |
| [specs/README.md](specs/README.md) | 当前需求与设计、历史版本两类索引；具体方案确定、实施或替代时更新状态和引用 |
| [runbooks/README.md](runbooks/README.md) | 操作手册与验证状态索引；流程需要独立交接，或命令、环境、权限变化时维护 |

`standards/`、`decisions/`、`specs/`、`runbooks/` 四个目录的 README 使用固定格式的六张索引表，无专题文档时保留空表；新增、移动、替代或废弃文档时，同步维护索引和相对链接。`manual/README.md` 按使用场景维护用户指南链接。既有基础文档和 CLI 参考不为填充目录而拆分或复制。已确定决策的原始正文保留历史原意，具体维护边界见[决策记录](decisions/README.md)。

贡献指南当前仅维护中文版。Issue 的问题反馈与功能建议分别提供 `zh`、`en` 两份表单；成对表单同步维护字段 ID、类型、必填要求和选项含义，只翻译面向填写者的文案。PR 使用一份中英文双语 Markdown 模板，填写者任选一种语言。修改模板时检查 YAML 语法、GitHub Issue Forms 字段结构、中英文表单一致性和文档链接；模板需进入远端默认分支后才会作为 GitHub 的默认入口使用。

本项目的文档结构省略 `.agents/skills/`，不要求为保留空目录创建 `.agents/`。通用脚手架校验涉及该目录时，按本项目明确例外报告，其余结构与内容仍需检查。

## 生成物与构建资源

- `cmd/jumpaccess/frontend/wailsjs/` 由 Wails 生成绑定，接口变更从 Go 适配器和前端调用处修改，再由 Wails 生成，不手工修补绑定产物。
- `cmd/jumpaccess/frontend/dist/` 保存前端构建产物，`cmd/jumpaccess/build/bin/` 保存桌面构建输出；通过对应构建命令更新，不把产物作为源码修改。`frontend/dist/gitkeep` 是受版本控制的 embed 占位文件，应保留；前端构建脚本会重新创建它。
- 图标以 `cmd/jumpaccess/build/appicon.svg` 为设计源，PNG 与 Windows ICO 按[桌面构建资源说明](../cmd/jumpaccess/build/README.md)生成。平台 manifest、plist 等构建资源按实际需求维护。
- `docs/screenshots/` 只在用户明确要求时通过截图脚本更新；界面修改、测试、构建和发布均不自动触发。

## 配置与凭据

- 非敏感配置使用 TOML；MCP 访问 Token 与网络设置统一保存于该文件，OAuth 凭据仍独立管理。相关边界见 [MCP 设计](specs/agent-mcp.md)。
- `config.toml` 和 `gui.toml` 不因未知字段或较高版本号拒绝启动；已知字段仍执行类型及业务校验，破坏性结构变化不保证兼容。保存必须保留未知字段和原文件较高版本号，已清空字段及已删除实体不能被合并恢复，Tab 扩展字段按 ID 保留。原文件语法错误或不可读取时不得覆盖。详见[配置前向兼容决策](decisions/20261029-config-forward-compatibility.md)。
- CLI MCP 配置入口将 Token 作为普通明文配置：`mcp config` 无修改选项时只读显示完整值，`mcp config --token <value>` 手动设置，`--rotate-token` 首次生成或替换，两者互斥，不设置独立 Token 命令组。`config` 带显式修改选项时，通过共享 `Settings.UpdateConfig` 在配置锁内读取最新值、合并指定字段、完整校验并原子保存，成功后按只读查看的相同格式回显全部配置；失败不保存部分字段或新 Token。根据修改选项是否显式传入判断读写，`--allow-lan=false` 属于修改，帮助等展示选项不写配置；不提供 `set`、`get` 子命令或兼容别名。GUI 仍使用整份保存接口，两者共用校验。完整契约见 [CLI 命令与配置](specs/agent-mcp.md#cli-命令与配置)，参数见 [CLI 参考](cli.md#mcp-server)。
- MCP 网络设置与 Token 统一保存在共享配置的可选 `[mcp]` 节，由配置锁保护并原子替换；核心装配不启动监听。旧配置读取和普通保存不新增该节；旧开发版独立 MCP Token 仅在配置中尚无 Token 时兼容读取，读取不写文件，用户显式保存后以 TOML 为准。运行中的服务继续使用启动快照，所有变更均在重启后生效；实例描述只保存去除 Token 的配置和指纹，不保存明文 Token。端口、地址、访问范围、Token 和 TLS 配对由共享核心校验，显式保存时还验证证书与私钥可加载。已采用前向兼容读写的版本会保留但不启用未知的 MCP 字段；回退到仍使用严格解码的旧版本前，停止服务、备份配置并移除其不支持的 `[mcp]` 节，保留其他配置和 OAuth 凭据。
- MCP 使用官方 [Go SDK](https://github.com/modelcontextprotocol/go-sdk) 的无协议会话 Streamable HTTP，保留业务状态在共享 Runtime 中。协议检查覆盖 `2025-11-25` 初始化与 `2026-07-28` 发现流程。SDK HTTP 集成测试不替代真实 Agent 客户端验收。HTTP 使用必填的预共享 Token、Host／Origin 检查、可选 TLS、请求大小和并发上限，不提供 OAuth 授权服务器或跨域浏览器入口。显式允许 LAN 后可以使用 HTTP + Token。TLS 两项须同时留空或同时填写。
- `/mcp` 默认仅通过 Bearer 请求头鉴权。共享配置 `[mcp].allow_url_token` 只允许在关闭 LAN 且监听 `localhost` 或回环 IP 时开启。回归[本机 URL 鉴权](specs/agent-mcp.md#本机-url-鉴权)时，分别验证 CLI 配置回显和 GUI 明文地址显示与复制的一致性，检查重启前后的实际凭据、冲突配置和多重凭据拒绝。实例描述、`mcp status`、日志及错误使用不含 Token 的服务地址，上传和下载链接仍独立签名。
- MCP 命令控制的回归须覆盖 SSH 网关不转发信号、停止控制输入丢失、取消早于执行应答、取消确认超时和旧取消不影响新任务。POSIX/Python 3 封装测试在 Windows 上通过 `JUMPACCESS_TEST_WSL` 显式选择 WSL 发行版；未启用时会跳过，不能以跳过结果代替远端控制验证。共享核心与 HTTP 集成检查使用 `go test -race ./internal/application/agentmcp ./internal/mcpserver`。
- MCP 连接与日志的业务数据保留在 `internal/application/agentmcp`，GUI 只负责独立 Tab、过滤与文本投影，CLI 从同一共享 History 读取并输出前台日志。共享操作仓库与每个 Engine 使用同一把锁，不能在锁内调用订阅者、Wails 或终端 I/O。日志不包含 stdout/stderr、环境变量、Token 或上游原始错误；命令输入仅在详细投影中显示。工具查询的标准摘要与详细条件属于同一操作，条件按类型白名单提取并限制长度，不序列化完整请求或响应；新增工具须核对正常、失败、重复请求和无状态变更路径的日志覆盖。覆盖混合日志挤出结果后不重放、活动保护、2500 条去重总容量、跨重启输出总额度与旧 Engine 释放，以及日志级别切换、暂停、清空、迟到响应和关闭 Tab 不停止服务。CLI 与共享核心回归入口为 `go test -race ./internal/cli ./internal/application/agentmcp ./internal/mcpserver`；GUI 回归入口为 `npm --prefix cmd/jumpaccess/frontend test -- src/components/MCPWorkspace.test.tsx src/components/MCPSettings.test.tsx src/App.test.tsx`，宿主适配另运行 `go test ./cmd/jumpaccess`。新增 Go 绑定必须由 Wails 构建生成。
- Windows 应用数据根目录为 `%LOCALAPPDATA%\JumpAccess`。
- macOS 应用数据根目录为 `~/Library/Application Support/JumpAccess`。
- Linux 应用数据根目录为 `$XDG_CONFIG_HOME/JumpAccess`，未设置 `XDG_CONFIG_HOME` 时为 `~/.config/JumpAccess`。
- OAuth Token 以每个 Profile 一个 JSON 文件保存在应用根目录的 `credentials` 子目录，不能写入 TOML、测试 fixture、日志或命令输出。Windows 使用受保护 DACL，macOS 与 Linux 使用 `0700` 目录和 `0600` 文件，并在读取时校验路径类型、所有者和权限。
- Profile 名不按文件名规则清洗或规范化；配置拒绝空名称、首尾空白、控制字符以及 `.`、`..`，凭据后端使用 `SHA-256("oauth/" + profile)` 生成固定长度文件名。这样允许 Unicode 和文件系统保留字符，并避免字符替换规则造成确定性碰撞。
- Windows Credential Manager 与 macOS Keychain 只用于 ProxyCommand host key，不参与 OAuth Token 读写。macOS Keychain 后端使用 CGO 直接链接系统 Security framework；关闭 CGO 的 macOS 交叉构建仍可读写 OAuth 文件，但不能加载或创建 ProxyCommand façade host key。
- Linux ProxyCommand host key 保存到应用根目录下的 `ssh/proxy_host_ed25519_key`，目录权限为 `0700`，文件权限为 `0600`；不依赖桌面凭据服务，不与 Windows/WSL 共享凭据目录。
- macOS 使用 `SecItemCopyMatching`、`SecItemAdd`、`SecItemUpdate`、`SecItemDelete`，保持文件型 Keychain、`JumpAccess:` service 前缀和空 account，兼容旧版本条目，不切换到 Data Protection Keychain。原生回归在 macOS 上运行 `JUMPACCESS_TEST_KEYCHAIN=1 CGO_ENABLED=1 CGO_CFLAGS='-Werror=deprecated-declarations' go test ./internal/credential -run TestNativeKeychainLegacyCompatibility -count=1`；该测试会在默认 Keychain 创建并清理唯一命名的合成条目，可能触发系统授权提示，默认不运行。它覆盖传统条目读取、更新、二进制与空值、新增、删除和未找到语义。
- Profile 范围内保存 Alias。修改配置时应支持用户直接批量编辑，并提供打开配置文件的快捷命令。
- 读取配置与构造外部客户端应显式发生在应用启动流程中，避免包初始化因缺少本机配置而失败。
- Wails 生成 bindings 时会编译并执行带 `bindings` build tag 的临时程序；该模式只构造用于类型反射的桌面适配器，不得解析应用目录、读取用户配置或凭据、创建外部客户端。严格配置校验只属于真实应用启动流程，构建结果不能依赖构建机上的 JumpAccess 用户数据。
- 桌面程序在 Wails 窗口初始化前发生启动错误时，必须同时写入 `stderr` 并通过 Windows/macOS 原生错误对话框告知用户；bindings 临时程序不得显示该业务对话框。

共享配置文件名为 `config.toml`。当前 schema 版本为 `1`；Profile 保存在 `[profiles.<name>]`，Alias 保存在 `[profiles.<name>.aliases.<alias>]`。GUI 独有偏好保存在同目录的 `gui.toml`，当前 schema 版本为 `16`：`[appearance]` 只保存应用主题，`[terminal]` 保存终端配色 ID（`color_scheme`，默认 `nord`）、字体、字号、行高（`line_height`）、光标样式（`cursor_style`）、闪烁（`cursor_blink`）、滚动条显示方式（`scrollbar_visibility`，默认 `active`）、SSH 状态栏可见性（`show_status_bar`，默认 `true`）、全屏工具栏隐藏（`fullscreen_hide_toolbar`，默认 `true`）、右键行为、多行粘贴警告和回车复制选区（`copy_on_enter`，默认 `true`），`[downloads]` 保存桌面 SSH 下载行为（`mode`：`ask` / `automatic` / `remember` / `custom`，默认 `ask`）、指定目录（`directory`）及后端维护的上次选择目录（`last_directory`）；旧配置缺少该分组时采用默认值。`[mcp]` 只保存 GUI 的 `auto_start`（默认 `false`），连接参数和 Token 仍保存在共享 `config.toml`；缺少该字段的旧配置默认关闭，显式开关值须在保存和重启后保留。MCP 配置页顶部的启动开关复用 GUI 偏好串行保存与失败回滚，下次应用启动时才生效。桌面启动回调异步尝试一次；手动管理和退出须取消待启动任务，失败写入共享日志并供前端提示。`[tabs]` 保存新 Tab 打开位置（`new_tab_position`，仅接受 `end` / `after_current`，默认 `end`）、Tab 关闭按钮显示和关闭活动会话确认，此外还包含窗口最大化/普通边界、Tab 顺序、活动项和 SSH/SFTP 重连描述符；CLI 不读取该文件。读取 schema v1/v2 时保留原有主题、终端字体、字号、Tab 偏好、工作区和窗口位置，读取 schema v3–v15 时保留原有分组偏好，均在内存中补全为 v16；缺少配色时使用 Nord，缺少行高、光标样式和闪烁时分别使用 1.0、`block` 和 `true`。行高必须是 1.0–2.0 之间的有限数值，光标样式只接受 `block`、`bar`、`underline`、`quarter_block`；显式 `cursor_blink = false` 必须保留。v1–v3 缺少多行粘贴警告时默认开启，v4 及以后已有的关闭值必须保留。读取本身不重写文件；较旧配置下次保存采用 v16，较新配置保留其原版本号。v1 在 Windows 保存的是虚拟桌面绝对坐标，在 macOS 保存的是当前显示器相对坐标，读取时仍保留原值，由窗口恢复逻辑按平台解释。终端输出、SFTP 当前目录、传输队列、live session ID 与运行状态不得写入 `gui.toml`。最大化或最小化退出时不得用临时窗口边界覆盖已保存的普通窗口边界。GUI 偏好和工作区写入也必须串行化 read-modify-write，防止并发保存互相覆盖。 “终端样式”中的“显示滚动条”下拉框依次提供“始终显示”（`always`）、“仅活跃时显示”（`active`，默认）和“隐藏”（`hidden`）。废弃未发布的布尔字段 `show_scrollbar`，将其作为未知字段保留但不应用；需要沿用其行为时手工改用 `scrollbar_visibility`，旧值 `true` 对应 `active`，`false` 对应 `hidden`。新字段只接受这三种值，选择即时作用于预览和已有 SSH 终端，隐藏自绘滚动条的完整槽位（遗留原生滚动条始终移除），保留历史缓冲区、滚轮操作与会话，不增加事件监听。`TerminalFitAddon` 按样式中的实际滚动条宽度计算列数，隐藏时回收全部预留宽度；模式变化会重新计算会话和两个设置预览的尺寸，不重建终端。 “显示 SSH 状态栏”开关位于“终端样式”中“显示滚动条”之后，关闭时立即隐藏所有 SSH Tab 的底部状态栏并回收 25px 空间，复用现有 ResizeObserver 调整终端网格；不重建终端、不影响顶部传输区域或 SFTP 状态栏。缺少该字段的旧配置默认开启，显式 false 必须在保存和重启后保留；保存失败沿用偏好队列恢复最近成功值。

“终端行为”第一项为历史保留行数，保存为 `[terminal].scrollback_lines`，默认 10,000，仅接受 0–50,000 的整数；0 表示不保留历史，显式 0 和 1 必须保留。旧配置缺少字段时使用默认值，界面、配置加载和保存均执行范围校验。输入框在失焦或 Enter 时保存，复用偏好串行保存与失败回滚；已有和新建的 SSH Tab 都独立使用完整额度，设置预览仍固定为 100 行。每个 SSH Tab 保留自己的 xterm 实例，切换不销毁或重放；后台保留最后的网格尺寸并继续解析，激活时重新 fit 和恢复焦点。有 SSH 输出时重连保留输出队列和终端，关闭 Tab 或退出时才清理；仅有本地连接提示时，重连允许清理队列和终端。切走时取消粘贴确认并忽略迟到剪贴板输入。历史按显示行裁剪，折行和窗口缩放直接沿用 xterm 规则，不按原始输出字符数换算；降低额度可能立即清除历史，保存失败恢复偏好值也不能恢复已裁剪内容。`model/terminalOutput` 仅保留待解析队列，事件桥等待 xterm 写回调后确认本块，消除固定字符历史缓存。回归须覆盖真实 xterm 的 0／1／50,000 行、后台 Tab 独立额度、超过原字符上限的输出、动态调整、缩放和关闭清理。重连还需覆盖回车与工具栏入口、连续失败重试、有 SSH 输出时保留与仅有本地提示时清屏的区别、建连返回前的多块输出顺序及解析后确认、同一 Tab 跨连接共享历史额度、输入与尺寸切换到新会话、备用屏幕最后画面保留及终端模式恢复。连接提示通过与远端输出相同的队列写入，不能抢在未解析的控制序列之前处理；不得用完整终端重置清除历史。

终端滚动条统一使用 xterm 自绘控件，移除遗留原生滚动条的槽位和上下箭头。宽度由宿主的 `--terminal-scrollbar-width` 定义为 7px（原自绘控件宽度的一半），槽底使用当前方案的不透明背景色，滑块在普通、悬停和拖拽状态下均使用普通文字色与约 50% 透明度。背景图不改变槽底和滑块的配色；会话、终端样式预览和背景图预览共用这些规则，不增加事件监听或修改历史缓冲区。 两个设置预览保留最多 100 行历史，并重复三组配色示例形成可滚动范围；预览禁用输入且不抢焦点。`always` 模式固定显示滚动条，`active` 模式沿用 xterm 的交互显示、闲置隐藏行为，`hidden` 模式隐藏整个槽位；所有模式均可使用滚轮，不重建终端。

终端背景图保存在 `[terminal.background]`：`enabled` 默认 false，`file_path` 默认空，`transparency_percent` 为 0–95 的整数（默认 70），`fit_mode` 为 `cover` / `contain` / `stretch` / `tile`（默认 `cover`），`position_x_percent`、`position_y_percent` 为 0–100 的整数（默认 50），`tile_fit_long_edge`、`tile_only_whole_tiles` 默认 false。旧版本缺少该分组时补齐默认值；显式 0 和 false 必须保留。图片由 Wails 原生对话框选择，Go 仅读取普通图片文件并检查 20 MiB 上限和 PNG/JPEG/WEBP/GIF MIME；浏览器负责解码并拒绝超过 4000 万像素的图片。路径只保存在本机 GUI 偏好，图片不复制到应用目录、不写入 TOML、不发送到远端。前端应用级 Provider 共享当前图片，切换 Tab 或调整显示参数不重复读取；仅平铺模式增加容器 ResizeObserver。滑块拖动期间本地预览，释放指针、键盘操作结束或失焦后沿用已有串行保存队列落盘。

内置终端方案的唯一数据源为 `internal/guiconfig/terminal-schemes.json`，Go 通过 embed 校验合法 ID，前端静态导入后经 `model/terminalTheme.ts` 统一适配到 xterm。方案在构建时打包，运行时不联网下载。当前共 28 款，包括 Nord、Dracula、Catppuccin 四款、Tokyo Night 四款、所采用固定版本的全部 16 款 Windows Terminal 内置配色（Campbell、Campbell Powershell、CGA、Dark+、Dimidium、IBM 5153、Ottosson、Vintage、One Half 深浅两款、Solarized 深浅两款、Tango 深浅两款、VSCode Modern 深浅两款），以及 Ubuntu 22.04 深浅两款。Ubuntu 方案来自 `ubuntu/WSL` 官方发行配置片段，显示名称保留 `Ubuntu-22.04-ColorScheme` 和 `Ubuntu-22.04-Light-ColorScheme`；它们由发行版提供，不属于 Windows Terminal 默认配色文件。数据记录固定提交来源与许可证；Tokyo Night 使用 Apache-2.0，其余使用 MIT。Windows Terminal 字段已转为 xterm 字段，缺少选区颜色时派生半透明前景色，浅色方案补充反色选区前景以保持可辨识；新增方案的显式不透明选区使用对比清晰的文字颜色：默认使用终端底色，VSCode Modern 深浅两款均保留终端前景色，避免文字与选区底色过于接近。普通/明亮 ANSI 色值保留来源原值。新增方案时应同步检查授权、版权及变更说明，并更新 `THIRD-PARTY-NOTICES.txt`。

默认每 30 秒检查一次 Token，并在过期前 1 分钟刷新；凭据更新使用同目录临时文件和原子替换。`jumpctl ssh`、`jumpctl proxy` 和桌面 GUI 使用独立的刷新监督器；GUI 监督器覆盖所有保存了 Refresh Token 的 Profile，每轮重新读取配置和凭据以发现运行期间的变化，并在桌面程序退出时取消。刷新失败会报告告警，但监督器不拥有也不取消活动 SSH Session。SSH gateway 信任记录位于同一应用根目录的 `known_hosts`。

## CLI 与进程 I/O

- CLI 使用 Cobra 的唯一前缀匹配，进程级开关只初始化一次。`internal/cli/prefix.go` 为命令组统一校验未匹配的子命令，并校验 `help` 的目标路径；内置 `help`、`completion` 在构建命令树时初始化。新增命令需考虑同层级名称和别名的前缀冲突，测试完整名称优先、唯一缩写、歧义不执行及位置参数和选项值保持原样。
- 普通交互命令可以使用 stdout/stderr 与用户沟通。
- `jumpctl mcp serve` 前台阻塞并按共享日志游标串行输出，`DEBUG`／`INFO` 写 stdout，`WARN`／`ERROR` 和宿主诊断写 stderr；不根据远端命令退出码或 stderr 重新划分日志级别，不重复打印已记录的同一错误。显示详细程度复用 GUI 三档；ANSI 语义覆盖级别、时间、连接 ID 和命令输入，两个流分别判断终端能力，支持自动、强制和关闭颜色。终端 I/O 不持有 History 锁，停止时的资源释放与日志输出均有界；日志普通追加，不使用备用屏幕，Ctrl+C 退出保留已输出文本及终端滚动历史，不清屏。回归分别验证 GUI 日志与 CLI 分流、颜色、重定向及停止行为，具体约定见 [CLI 前台日志与输出](specs/agent-mcp.md#cli-前台日志与输出)。
- CLI 直接 SSH 会话在建连后立即复查本地 PTY 尺寸，并每 200ms 检查窗口、分屏或字号变化；只在有效尺寸变化时发送 SSH `window-change`，会话退出后停止。macOS 回归测试使用本地真实 PTY 和模拟 SSH 服务端覆盖放大、缩小和正常退出，不连接真实服务器。
- `jumpctl proxy` 的 stdout 专用于 SSH 协议数据；日志、诊断和可操作错误只写 stderr。
- Proxy 模式不得启动浏览器或请求交互选择。认证或目标解析失败时返回明确的非零退出码。
- Windows 的 `proxy` 在连接准备和本地 SSH façade 握手期间保留 stderr。握手成功且确认 stdin、stdout 均已重定向后，代理尝试用 `FreeConsole` 脱离私有控制台。在共享控制台或脱离失败时，用 `SetConsoleCtrlHandler(NULL, TRUE)` 忽略本进程的 `CTRL_C_EVENT`，由外层 SSH 客户端传送按键。标准流仍连接终端或控制台检查失败时保留默认行为。
- CLI 文档和代码使用通用 `ProxyCommand` 术语，不增加 Tabby 专用标志、配置字段或包。
- 错误信息和日志不得包含 Token、密码、Cookie、私钥或完整敏感响应。

## GUI 公共提示

GUI 表单、输入框、文本区和选择框显式设置 `autoComplete="off"`，关闭 WebView 的自动填充与输入历史建议。已有配置仍由应用自己的加载、保存和重置流程维护；字体候选、资产查询等应用内选择能力保持独立，不通过清空用户配置或 WebView 数据目录实现这一规则。

开发调试分组位于 `cmd/jumpaccess/frontend/src/components/DeveloperSettings.tsx`，后续界面演示可在该组件内按功能添加 `settings-group`。`SettingsView` 仅在后端 Bootstrap 版本精确为 `dev` 时渲染该分组，并使用同一判断过滤导航和滚动定位列表。源码默认 `main.version = "dev"`，本地默认 `wails build` 保留此值；tag 发布工作流通过 `-ldflags "-X main.version=<version>"` 注入版本后隐藏入口，无需运行时访问 Git，也不根据 Vite 开发服务器状态判断。此开关只控制入口，不作为安全边界或编译期代码剔除机制。

全局提示由 `cmd/jumpaccess/frontend/src/components/Notifications.tsx` 的 `NotificationProvider` 在 `App` 外层挂载，各子组件通过 `useNotifications()` 的 `showInfo`、`showWarning`、`showError` 复用，无需逐层传递回调。浮层经 Portal 挂到 `document.body`，共用明暗主题，位于标题栏下方且高于 Modal；容器空白区域不拦截指针，长文本换行，过多提示可滚动。`useCopyText()` 统一普通文本复制及其结果反馈，不在提示中回显复制内容。表单和会话内的上下文错误继续由原组件管理，不重复弹出全局提示。测试使用模拟计时器验证自动关闭、暂停和卸载清理，使用可控 Promise 验证异步完成、失败及过期结果隔离。

## 测试约定

跨入口架构回归应从共享用例验证行为，并补对应 Adapter 的最小集成测试：账号歧义不得因 CLI/GUI 不同而变化；登录完成、退出和修改 Profile 必须遵守同一凭据锁；旧站点 Token 不得传入新站点客户端；主机密钥确认期间其他进程写入信任后必须重新校验。测试只用临时目录和合成凭据。

异步界面回归用可控 Promise 验证旧结果不能覆盖当前上下文，尤其是 Profile/Organization 切换、并行确认和 SFTP 重连。终端需覆盖缓冲达到上限、连续相同输出及一次输出超出保留窗口；SSH 建连需用本地服务器分别阻塞 channel、PTY、Shell，验证取消和超时均能退出，而活动会话不受建连 deadline 影响。

ZMODEM 修改需验证全字节二进制数据、分片握手和 UTF-8、双端真实协议收发、原生选择取消、断连后迟到的选择结果、下载文件名边界和同名文件保护、分块输出确认与关闭解锁。`go test -race ./internal/application/sshsession ./internal/application/zmodemfiles ./internal/sshclient` 检查核心并发边界；前端测试不使用真实账号或生产文件。用户本机还需使用实际 `lrzsz` 和 JumpServer 验证策略兼容性。

下载缓冲还需覆盖恰好 50 MiB、超过额度后的分批写入、多会话共享额度、空文件、取消清理和 Flush 失败。进度需覆盖原地刷新与节流、保存完成前不显示 100%、Shell 提示符恢复、多文件顺序、取消后的迟到回调和完整路径控制字符过滤；验证上传提示包含本机完整路径但协议仅发送文件名，下载提示使用实际保存路径及同名另存后缀。

CLI 传输运行 `go test -race ./internal/zmodem ./internal/clitransfer ./internal/sshclient`，验证默认启用、可选目录覆盖、系统目录不可用回退、本地路径隔离和取消后输入恢复。前端执行过 `npm ci` 且 Node.js 可用时，测试自动启动独立的 `zmodem.js` 对端验证互通；缺少这些测试依赖会明确 skip，不影响 CLI 构建或运行。PATH 中存在真实 `rz` / `sz` 时运行 lrzsz 互通；Windows 可用 `JUMPACCESS_TEST_LRZSZ_WSL_DIR` 指向 Ubuntu-22.04 中的测试二进制目录，使用 WSL 进行互通验证。macOS 默认目录的原生实现仍需 macOS smoke test。

生产行为采用 RED–GREEN–REFACTOR：先添加能够说明行为的失败测试，确认失败原因正确，再实现最小改动并重构。

默认测试不需要真实 JumpServer 账号，优先覆盖：

- TOML、Profile 和 Alias 解析。
- OAuth PKCE、原生 `jms` callback、JumpServer 确认页 URL、Token 过期、轮换和并发刷新。
- 使用本地 HTTP server 模拟 JumpServer API。
- 使用本地 SSH client/server 验证直接模式和 ProxyCommand 的协议边界。
- stdout、stderr、退出码以及敏感信息脱敏。
- Token 刷新失败不会关闭活动 SSH Session。
- React 界面通过可注入的类型化后端测试分页、Alias 搜索与账号选择、设置持久化、Tab 状态机与工作区恢复、SSH 断连/重连/输出事件和主机密钥确认。
- Tab 快捷键覆盖 Windows/macOS 的 Control 双向循环、拖动后顺序、连续按键、焦点恢复、弹窗和全屏恢复失败；在 xterm 处理前消费整段组合键事件，并验证普通 Tab 不受影响。浏览器演示中的实体 Ctrl+Tab 可能由浏览器保留，合成事件测试不代表完成原生 WebView2/WKWebView 按键验收。

真实账号只用于开发者本机手工 smoke test，用来确认浏览器登录、MFA、真实 API、Connection Token 和 SSH 完整链路。账号、密码和 Token 不通过对话传递，不进入自动 CI；程序需要登录时，由开发者本人在系统浏览器中完成。

当前开发版 OAuth smoke test 使用：

```powershell
& $Jump auth login --profile $Profile --manual
```

预期浏览器完成授权后进入外部跳转确认页。不要点击“确认”；复制页面内的 `jms://auth/callback?...` 链接或地址栏完整 URL，粘贴到终端的 `OAuth callback URL:` 提示后回车。成功时命令输出 `authenticated profile <name>`；随后 `auth status` 应显示已认证、Access Token 过期时间及 Refresh Token 可用性。测试记录不得保存回调 URL、Authorization Code 或 Token。

## 跨平台约定

- 将平台文件权限、原生凭据存储和路径解析隔离在平台适配层，并为可离线验证的部分提供接口或替身。
- 不安装或依赖 Windows Service。
- 共享核心不能假定 Windows 路径语义；平台路径由对应适配实现计算。
- 形成真实构建入口后，至少验证 Windows 与 macOS 目标构建；具体架构和发布矩阵随发布流程确定。
- Windows 窗口使用 Wails `Frameless` 并保留 DWM 装饰，由 React 渲染标题栏和最小化/最大化/关闭按钮；只有标题栏空白区标记为可拖动。最大化按钮通过 Wails 窗口状态在最大化与还原图标之间同步切换，并在窗口 resize、重新获得焦点及按钮操作后校正状态。
- Wails 2.14 的前端边缘缩放检测未判断最大化状态；同步窗口状态时需更新内部 `window.wails.flags.enableResize`，最大化时清除 `resizeEdge` 并恢复原光标，还原时重新启用边缘缩放。升级 Wails 时需重新核对这些内部字段及运行时行为。
- Wails 2 的 HWND-hosted WebView 不原生支持把 HTML 自绘按钮注册成 Windows caption button，因此当前不实现最大化按钮悬停 Snap Layout；用户仍可使用 Windows 的其他窗口布局入口。待 Wails 3 正式版提供稳定的 composition hosting 与 non-client region 支持后再评估接入，不在 Wails 2 上维护原生覆盖窗口方案。
- macOS 使用 `TitleBarHiddenInset` 并保留左侧原生 traffic lights，前端不渲染右侧窗口控制按钮。
- Windows 通过 `EnumDisplayMonitors` 与显示器工作区恢复窗口；macOS 通过 AppKit `NSScreen` 恢复窗口。不得把 Wails 在不同平台返回的窗口坐标直接当作统一的虚拟桌面绝对坐标持久化。
- 终端字体候选在 Windows 通过 GDI 枚举并按 fixed-pitch 指标筛选，在 macOS 通过 CoreText family 与 monospace trait 筛选；其他目标或原生接口失败时返回空候选，由前端保留 `monospace` 和手工输入能力。
- xterm 6.0.0 优先使用 OffscreenCanvas 测量字符尺寸，但 macOS WKWebView 的本机字体匹配可能与 DOM 显示不同。`TerminalFitAddon` 在 macOS WebKit 首次 fit 时安装 `terminalCharMeasurement.ts` 的 DOM 测量策略，每次计算行列数前重新测量；采用相同字体、字号和普通字重的隐藏 DOM 元素，重复 32 个字符降低取整误差，并通过 offset 尺寸避开祖先 transform。隐藏时保留最后有效 DOM 尺寸，首次隐藏时不沿用 Canvas 尺寸；释放适配器时还原策略并移除测量元素，不修改全局 Canvas API。由于 xterm 没有公开测量扩展点，此处依赖 `_core._charSizeService._measureStrategy`，升级时必须核对这些字段并运行 `TerminalFitAddon.fontMeasurement.test.ts`，该测试使用真实 xterm，模拟 Canvas 16.99px / DOM 11.16px 的差异，覆盖网格、resize 事件、字号、行高、隐藏恢复与销毁。原生验收仍需在 macOS WKWebView 使用实际安装的字体检查，Windows 模拟测试不代表完成原生验证。相关上游报告见 [WebKit #316777](https://bugs.webkit.org/show_bug.cgi?id=316777)，尚不能据此认定所有字体异常都由同一内部原因引起。

## 许可证与发布物

- JumpAccess 自身采用根目录 `LICENSE` 中的 MIT License；README 只使用链接到该文件的许可证徽章，不另设重复章节。
- 桌面资产的产品图标来自 `cmd/jumpaccess/frontend/src/assets/asset-icons/`，随前端构建打包。图标按小写类型标识命名，多个类型共用图标时在 `AssetIcon.tsx` 中声明别名。新增图标时核对来源和许可，保留文件内声明并更新 `THIRD-PARTY-NOTICES.txt`。类别通用图标继续使用 Lucide。
- 当前 CLI 与 Windows／macOS GUI 的生产依赖使用 MIT、ISC、Apache-2.0、BSD-2-Clause 或 BSD-3-Clause，没有 GPL、AGPL、LGPL 等 copyleft 依赖。依赖版本、版权声明和完整条款汇总在 `THIRD-PARTY-NOTICES.txt`。
- `LICENSE` 和 `THIRD-PARTY-NOTICES.txt` 通过 Go `embed` 编译进 `jumpctl`，`jumpctl licenses` 必须在单个可执行文件中保持可用；普通 `go build` 不需要复制额外文件即可保留可读声明。
- 正式 ZIP、tar 或安装包仍应把两份文本作为独立文件一并分发，方便不执行程序的接收者阅读。嵌入是单文件分发的保障，不替代正式归档中的显式材料。
- 新增或升级生产依赖时，必须重新检查目标平台的实际 package graph，更新第三方声明，并验证 `jumpctl licenses`。只用于测试、文档生成且不进入发布二进制的模块不需要混入发布声明。

## 跨平台持续检查与警告策略

GUI 构建脚本保持兼容 macOS 系统 Bash：启用 `set -u` 时，参数数组需包含基础构建参数，避免展开空数组。`node --test scripts/*.test.mjs` 会用 Wails 替身验证三个目标平台的实参；Windows 默认查找 Git 安装目录中的 Bash，也可通过 `JUMPACCESS_TEST_BASH` 指定路径。

`.github/workflows/native.yml` 在分支 push、PR 和手工触发时运行，也供发布工作流调用。Windows amd64、macOS Intel 与 Apple Silicon runner 都启用 CGO，执行全量 Go 测试、`go vet`、CLI 构建及 Wails GUI 构建；无需等到打版本标签才发现平台编译问题。macOS runner 通过 Homebrew 安装 `lrzsz`，运行 POSIX 上传与下载脚本测试，并在 Go 测试中覆盖模拟 SSH 网关的 SFTP 与真实 `sz`／`rz` 回退。需要 Keychain 授权的显式集成测试仍按上文方式手工运行，macOS CI 会编译该测试但不启用它。

Linux CLI 使用 Ubuntu 24.04 LTS 的 amd64、arm64 原生 runner（`ubuntu-24.04`、`ubuntu-24.04-arm`），安装 Python 3 与 `lrzsz` 后运行 POSIX 上传与下载脚本测试，并以 `CGO_ENABLED=0` 执行全量 Go 测试、`go vet`、CLI 构建和帮助 smoke；Go 集成测试覆盖模拟 SSH 网关的 SFTP 与真实 `sz`／`rz` 回退。凭据、文件锁、应用目录、系统打开适配及 OAuth 另以 `CGO_ENABLED=1` 执行 race 测试。Linux 不构建 Wails GUI。Ubuntu 22.04 LTS 仅为预期兼容；其他 LTS 或发行版需独立验证后更新支持矩阵。

Windows 与 macOS 的检查和发布构建统一设置 `CGO_CFLAGS`、`CGO_CXXFLAGS` 的 `-Werror`，把 C/C++/Objective-C 编译器已启用的警告提升为错误；`CGO_LDFLAGS` 在 Windows GCC/GNU ld 工具链使用 `-Wl,--fatal-warnings`，在 macOS 使用 `-Wl,-fatal_warnings`，让链接警告也返回失败。差异只在工具链参数，失败策略相同。Go 类型错误本来就会令构建失败。这里不将 npm、Actions 平台提示等所有含有 warning 字样的日志一律判为编译失败，也不额外开启 `-Weverything`。

本机 Windows PowerShell 验证前可在当前会话设置以下参数，再运行下文测试与构建入口；它们不会更改用户级 `go env -w` 配置。macOS 本地验证使用相同的 CGO 开关和编译参数，但把链接参数换成 `-Wl,-fatal_warnings`。

```powershell
$env:CGO_ENABLED = '1'
$env:CGO_CFLAGS = '-O2 -g -Werror'
$env:CGO_CXXFLAGS = '-O2 -g -Werror'
$env:CGO_LDFLAGS = '-O2 -g -Wl,--fatal-warnings'
```

默认没有警告豁免。确实无法立即修复的诊断必须在改动中写明具体文件或依赖版本、诊断名称、保留理由和移除条件；自有 C/Objective-C 代码仅在最小调用范围内用 diagnostic push/pop 将指定诊断降为 warning，保留日志。禁止全局 `-w`、`-Wno-error`、`continue-on-error` 或忽略构建退出码；第三方依赖警告优先升级或修复依赖，不预设整类豁免。

失败会显示为 Actions 红色检查，并在原生检查摘要中标记；发布必须等待全部平台检查通过。若要阻止失败的 PR 合并，还需在 GitHub 分支 ruleset 中将 Windows amd64、macOS amd64、macOS arm64、Linux amd64 和 Linux arm64 五项检查设为 required status checks。主动通知由 GitHub 个人通知设置控制：在 Actions 通知中选择“Only notify for failed workflows”，并按需关注仓库；仓库内 YAML 不会更改个人通知偏好。处理时打开失败步骤，根据诊断修复后推送，由新一轮检查确认，不自动改代码或发布。

macOS GUI 的原生检查与 Universal 发布构建通过 `-extld` 使用 `scripts/darwin-link.sh` 调用 clang。Go 1.25 会为本项目和 Wails 2.14.0 中各个含 Objective-C 的 CGO 包追加 `-lobjc`，触发 [Go #67799](https://github.com/golang/go/issues/67799) 所述的重复库警告。脚本只保留首个 `-lobjc`，其他参数、严格警告与链接失败退出码均保持原样；不关闭重复库警告。上游修复后可移除脚本与两处 GUI 构建的 `-extld` 参数。本机 macOS 严格构建也应向 Wails 的 `-ldflags` 传入该脚本的绝对路径。

## 自动发布

`.github/workflows/release.yml` 监听 `v*.*.*` 标签，并进一步校验版本格式。`vX.Y.Z` 为正式版；带合法非正式尾缀的 `vX.Y.Z-...` 均为非正式版，不限于 `pre`，也包括 `alpha`、`beta`、`rc`、`nightly` 和自定义尾缀；当前不支持 `+build` 元数据。标签指向的提交必须已经包含该工作流。版本排序、发布说明和 Agent 发布操作的完整规则见[版本发布规范](standards/release.md)。发布顺序为：

1. 在 Windows runner 上通过 `go run ./scripts/testgo` 运行全部 Go 测试，再运行 `go vet ./...`、前端测试、前端生产构建和发布脚本测试；随后调用跨平台持续检查，完成 Windows amd64、macOS amd64/arm64 与 Linux amd64/arm64 的原生测试和构建。
2. 在 Windows amd64 runner 上构建 `jumpctl.exe` 与 Wails `jumpaccess.exe`，分别连同许可证文件压缩为 ZIP；不生成 NSIS 安装程序。
3. 在 Intel 与 Apple Silicon macOS runner 上原生构建对应架构的 `jumpctl`，保持 CGO 与 Keychain 能力，并使用 tar.gz 保留可执行权限。
4. 在 Apple Silicon macOS runner 上使用 Wails `darwin/universal` 构建同时包含 x86_64、arm64 的 `JumpAccess.app`，再连同许可证文件压缩为 ZIP。
5. 在 Ubuntu 24.04 LTS amd64/arm64 原生 runner 上分别以 `CGO_ENABLED=0` 构建 `jumpctl`，连同许可证文件生成 `jumpctl-v版本号-linux-amd64.tar.gz` 与 `jumpctl-v版本号-linux-arm64.tar.gz`。
6. 汇总七个归档、生成 `checksums.txt`，读取标签对应提交中的 `docs/releases/<tag>.md` 作为 Release Notes 正文，再附加下载说明和完整变更链接；文件不存在时给出警告，并回退到 Conventional Commits 分类说明，文件存在但为空白时失败。最后创建 GitHub Release；标题直接使用完整标签（如 `v0.2.0-pre.1`），保留前导 `v` 和非正式尾缀，不添加产品名称前缀。任一前置 Job 失败都不会发布 Release。

源码中的 CLI/GUI `version` 保持为 `dev`，`wails.json` 的 `info.productVersion` 只作为开发占位值。发布工作流从标签移除前导 `v`，通过 `-ldflags "-X main.version=<version>"` 注入程序版本，并调用 `scripts/set-wails-version.mjs` 在 runner 临时工作副本中写入仅含 `X.Y.Z` 的平台元数据版本。该临时改动不会提交或推回仓库。

CLI 优先使用注入版本。未注入时，`jumpctl version` 通过 `runtime/debug.ReadBuildInfo` 读取主模块信息，仅在 `Main.Sum` 非空且 `Main.Version` 为正式版 `vX.Y.Z` 时显示去掉前导 `v` 的版本号。这样可以识别 `go install` 安装的正式版，同时让本地源码构建保持 `dev`，即使 Go 从 Git 标签推导出了正式版本号。

Release Notes 由 `scripts/release-notes.mjs` 统一生成。本机预览与工作流使用相同基准规则：候选版本来自成功发布、非草稿的 GitHub Releases，且对应标签必须在目标提交的历史中可达、语义版本低于目标。正式版选最高的较低正式版；非正式版先选相同 `X.Y.Z` 中最高的较低非正式版，没有时选最高的较低正式版；无基准时使用完整历史。不能仅按 Git 标签距离或发布时间选择基准，也不能把发布失败留下的标签当作已发布版本。

逐版本正文由维护者或 Agent 根据真实差异归纳用户可见的最终变化，不逐条复制开发提交；详见[发布说明目录](releases/README.md)。Conventional Commits 仅作缺少正文时的回退，仍识别 `feat`、`fix`、`perf`、`refactor`、`docs`、`build`、`ci`、`test`、`chore` 以及 `!`/`BREAKING CHANGE`，提交说明继续沿用现有格式。当前机制不在 Actions 中调用模型；Agent 在推送标签前完成正文并纳入标签对应提交，Actions 负责验证、构建和发布。

GitHub 托管 runner 已提供发布步骤使用的 `gh`，本机不要求安装 GitHub CLI。工作流只给最终 `publish` Job 配置 `contents: write`，并使用 GitHub 自动生成的短期 `GITHUB_TOKEN`。通常不需要保存额外 Secret；如果仓库或 Organization 策略禁止 Actions 写入内容，需要在 GitHub 的 `Settings → Actions → General → Workflow permissions` 中允许工作流写入。代码签名与 macOS notarization 尚未配置，后续启用时应通过 GitHub Actions Secrets 提供证书和凭据，不能提交到仓库。

## 当前验证入口

### Go 测试与防火墙

Windows、macOS、Linux 的本地开发和 CI 统一使用 `go run ./scripts/testgo`，仅依赖项目已有的 Go 工具链。本文其他位置的 `go test` 表达待验证的包与选项；常规执行时通过此入口传入对应参数。入口按包执行 `go test -c`，再从 `.tmp/testbin/<包的仓库相对目录>/<包末级名称>.test` 直接运行；Windows 自动加 `.exe` 后缀，根包使用 `_root` 目录。例如 MCP 测试在 Windows 固定为 `.tmp/testbin/internal/mcpserver/mcpserver.test.exe`，在 macOS、Linux 固定为同目录下的 `mcpserver.test`。每次都会先编译，编译失败不运行旧文件；测试的工作目录仍为对应包目录。

```powershell
# 默认运行全部包，各测试执行一次，单包超时 10 分钟。
go run ./scripts/testgo
# 指定包并启用 race；各平台均以空格分隔包路径，选项放在包列表之前。
go run ./scripts/testgo -race ./internal/application/agentmcp ./internal/mcpserver
# 筛选测试、重复执行、设置超时和详细输出。
go run ./scripts/testgo -run 'TestLAN|TestTLS' -count 2 -timeout 2m -v ./internal/mcpserver
```

入口还支持 `-skip`、`-short` 和 `-tags`；构建标签同时用于枚举包和编译。它串行执行各包，首次编译或测试失败即返回非零退出码，不使用 Go 测试结果缓存。同一仓库的入口复用项目跨平台文件锁互斥，等待可通过 Ctrl+C 取消，避免覆盖正在运行的二进制。入口要求 GOOS／GOARCH 与当前运行平台一致，不用于交叉平台测试，也不代理 benchmark、fuzz 或 coverage 等专用参数；这些专项任务仍使用原生 Go 命令。

普通 `go test` 在各平台都会使用临时构建路径；仅加 `-o` 只是保存副本，不保证从该路径执行。`go run` 启动的测试管理程序本身不监听网络；真正可能监听网络的测试二进制始终从固定路径运行。入口不创建、删除或修改防火墙规则；已有临时程序规则需另行清理。

各系统的授权机制不同：Windows 普通程序规则使用完整路径；macOS 也有按应用授权入站连接的防火墙，是否提示还受签名与策略影响；Linux 常见防火墙主要按服务、端口和网络区域管理流量。固定路径可以稳定程序位置，但不承诺所有系统都能永远复用一次授权。各平台日常测试都应避免不必要的外部网卡监听。机制参考：[Microsoft](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/rules)、[Apple](https://support.apple.com/guide/mac-help/mh34041/mac)、[firewalld](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/html/configuring_firewalls_and_packet_filters/using-and-configuring-firewalld)。

日常 HTTP、HTTPS、SSH 集成测试只监听回环地址，端口仍由系统分配，以避免与正在运行的应用冲突。MCP 的 LAN 配置校验，以及 IPv4／IPv6 通配监听下的 Host、Origin 和 Token 校验，由不绑定网卡的配置测试和内存 HTTP 请求覆盖；LAN 模式的真实 HTTP 请求默认走 `127.0.0.1`。全网卡监听测试 `TestLANWildcardListener` 仅在显式设置 `JUMPACCESS_TEST_LAN=1` 时启用，可能触发所在系统的防火墙提示或拦截。PowerShell 示例：

```powershell
$env:JUMPACCESS_TEST_LAN = '1'
try {
    go run ./scripts/testgo -run '^TestLANWildcardListener$' ./internal/mcpserver
} finally {
    Remove-Item Env:JUMPACCESS_TEST_LAN
}
```

macOS、Linux 的 shell 示例：

```bash
JUMPACCESS_TEST_LAN=1 go run ./scripts/testgo -run '^TestLANWildcardListener$' ./internal/mcpserver
```

此用例验证全网卡绑定及本机客户端请求，不代表已经验证跨设备 LAN 连通性。默认跳过此用例不能记作真实 LAN 验收通过。

### 按功能验证

MCP 名称目标的回归覆盖默认 Profile、别名优先、组织与账号覆盖、唯一托管账号、跨页歧义、查询失败分类及有限候选；同键重试在当前 Profile 或别名变化后仍返回原目标。连接、上传、下载和 HTTP 上传准备均需覆盖省略 Profile 的名称入口，HTTP 集成分别验证 CLI、GUI 宿主，资源列表查询继续要求显式范围。

MCP 文件传输的常规测试包含任务去重、长等待、取消、容量、历史回收、归档校验与路径约束。POSIX 文件传输集成测试在 macOS 上直接运行，需预先安装 Python 3 与 `lrzsz`；Windows 需显式设置 `JUMPACCESS_TEST_WSL` 为本机发行版名，`JUMPACCESS_TEST_LRZSZ_WSL_DIR` 为该环境中包含 `sz`／`rz` 的目录，然后运行 `go test -race ./internal/application/agentmcp`。这些测试使用模拟 SSH 网关及临时样例文件，不读取业务日志；测试临时目录先解析为真实路径，避免 macOS 的系统目录链接触发远端拒绝链接的校验。另运行 `python3 -B internal/application/agentmcp/download_remote_test.py` 和 `python3 -B internal/application/agentmcp/upload_remote_test.py`，分别验证下载有限读取、上传隔离还原、冲突及部分发布、清理时的目录身份；完整覆盖需在 POSIX 环境执行。上传集成测试还覆盖本机准备、受限 SFTP 映射、真实 `rz` 回退、取消清理及大清单输入，Windows 通过 WSL 原生文件系统验证排他发布，不以挂载盘上的文件系统兼容结果代替。ZMODEM 独立互操作测试见上文 CLI 传输约定，未启用所需环境时的跳过不代表真实网关验收通过。

HTTP 上传回归覆盖准备与提交的独立去重、未收齐禁止提交、接收失败后重试、单对象写入、就绪禁止覆盖、身份复核和任务结束清理；运行 `go test -race ./internal/application/uploadcache ./internal/application/agentmcp ./internal/mcpserver`。以真实 HTTP 请求验证空闲／总时限、取消和服务停止，缓存用可控时钟验证到期；清理告警不得在持有任务受理锁时同步回调共享历史。

HTTP 下载测试应在服务端 handler 返回后检查领取名额是否释放，客户端收到完整 `Content-Length` 不代表服务端清理已经结束。默认写超时覆盖使用小正文和服务端延迟验证，空闲／总超时仍通过阻塞的大正文验证，避免将 CI 的 TCP 吞吐速度当作功能要求。

下载复用 Go SFTP 客户端与 ZMODEM 接收协议时，同时回归 `internal/sftpclient`、`internal/clitransfer`、`internal/sshclient`，以及 GUI 的 `zmodem.test.ts`、`zmodemProgress.test.ts`。MCP 状态与停止提示另回归 `MCPSettings.test.tsx`、`MCPWorkspace.test.tsx`。不要通过截图脚本代替行为验证。

Linux CLI 从仓库根目录执行（无需前端或 Wails；文件传输集成测试需预先安装 Python 3 与 `lrzsz`）：

```bash
python3 -B internal/application/agentmcp/download_remote_test.py
python3 -B internal/application/agentmcp/upload_remote_test.py
CGO_ENABLED=0 go run ./scripts/testgo
CGO_ENABLED=1 go run ./scripts/testgo -race ./internal/credential ./internal/filelock ./internal/appdir ./internal/systemopen ./internal/oauth
CGO_ENABLED=0 go vet ./...
CGO_ENABLED=0 go build -trimpath -o /tmp/jumpctl ./cmd/jumpctl
node --test scripts/*.test.mjs
```

以下命令从仓库根目录开始执行；前端 npm 脚本通过 `--prefix` 定位到前端目录，Wails 命令在桌面入口目录执行：

```powershell
go run ./scripts/testgo
go vet ./...
go build -trimpath ./cmd/jumpctl
npm --prefix cmd/jumpaccess/frontend ci
npm --prefix cmd/jumpaccess/frontend test
npm --prefix cmd/jumpaccess/frontend run build
node --test scripts/*.test.mjs
cd cmd/jumpaccess
wails build
```

仅修改文档时，核对新增文件、内容归属、六张索引表、相对链接与 `git diff --check`；文档中的命令需与实际脚本入口核对。未运行的构建、平台检查或真实环境流程不得标记为已验证。

Windows 发布或人工验收构建不得使用 `wails build -nopackage`：Wails 2.14 会因此跳过平台资源生成，裸 EXE 不包含应用图标和版本资源。更新 `appicon.svg` 后应重新渲染 `appicon.png`，移除旧的 `build/windows/icon.ico` 并执行一次 `wails build`，由 Wails 重新生成 256、128、64、48、32 和 16 像素的 Windows 图标。

每次代码修改结束前，运行与本次修改最相关的测试；在交付完整阶段前运行全量测试、静态检查和目标平台构建检查。只有真实执行成功的命令才能写成当前可用入口。
