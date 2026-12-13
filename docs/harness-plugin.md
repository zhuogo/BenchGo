# 在官方 DeepSeek Harness 中使用 BenchGo

**本地候选版，尚未发布。** 现有桌面版、服务器、npm 安装方式和更新源继续保留。已有官方桌面版的用户只需要独立插件，手机端另选 Android APK。官网源文件在 `benchgo-web/site/download.html`，未放行的安装器没有链接，复制命令按钮保持不可用。

## 用户流程

1. 在官方 DeepSeek Harness 0.3.0-rc.1 启动一次桌面版，再从菜单或系统托盘完全退出。
2. 发布后在下载页选择「已有 Harness」。Windows x64 双击插件管理器，核对应用路径、版本和配置目录后点击「安装插件」。自动识别失败时选择官方的 `DeepSeek Harness.exe`。安装器不要求管理员权限，不替用户关闭进程。
3. 重新打开 Harness，在「扩展」中检查 BenchGo 五个组件和左侧活动栏。使用「设备中心 → 生成连接信息」，在手机的 Link 中扫码并回到电脑确认。电脑保持运行，手机不需要桌面安装包。
4. 使用独立管理器检查版本、更新、回退或卸载。操作完成后重新打开 Harness。原应用继续通过 DeepSeek 的渠道更新。插件详情页的「检查插件更新」只读取独立签名目录，不替换应用。卸载保留数据。

命令行可使用 `status`、`check`、`install`、`update`、`rollback`、`uninstall`、`recover`。Windows 使用 `benchgo-plugin.exe <操作>`。macOS 和 Linux 由一行命令校验并调用 `benchgo-manager.cjs`，宿主为官方应用的 Electron Node 模式。非默认安装位置可设置 `BENCHGO_HARNESS_EXE` 指向实际可执行文件。Linux 需要可访问的解包桌面应用，单独的 CLI、服务端和未挂载的 AppImage 都未通过验收。配置根目录沿用官方 `DSH_HOME` 或 `~/.dsh`。使用自定义根目录时应从同一环境启动管理器和应用。

## 官方机制与限制

- 基准为未改动的 `dsh-v0.3.0-rc.1`，提交 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`。核对了 `apps/desktop/cli/dsh.cmd`、`apps/desktop/cli/dsh`、`apps/desktop/src/project-manager.ts`、`apps/cli/src/plugin.ts`、`packages/boot/plugin-manager/src/operations.ts` 和 `packages/boot/app-boot/src/profile.ts`。
- 管理器通过桌面自带的 `dsh-desktop-host/lib/cli.js` 执行 `dsh plugin --profile desktop add link:<绝对目录>` 和 `remove benchgo-harness`。使用官方 pnpm、兼容性检查和配置锁，不创建 CLI profile，不开启版本豁免，不启用依赖构建脚本。若其他插件需要尚未缓存的依赖，离线操作可能失败。失败时检查恢复记录，避免覆盖并发修改。
- `dsh.bundle.patch` 只插入 Base、Harness、SuperAgent、Voice、Link。标准组合包的根是 `package/package.json`，嵌套 `node_modules/benchgo-plugin` 和私有生产依赖。官方安装目录提供 Cordis 和共享服务。旧的 `release.json + node_modules` 更新归档仅供 BenchGo 桌面版使用。独立包不携带服务器离线部署种子。它使用自己的 `engines.dsh`、平台声明、版本和签名清单。
- 实测将组合包链接到 profile 外会显示五个组件均未运行。RC1 对外部开发链接与配置目录内包采用不同的回退规则。版本放到 `profiles/desktop/.benchgo-harness/v-*/package` 后，官方加载器正常解析五个入口。Windows 原生边缘扩展不存在时，活动栏留在窗口内。独立版跳过桌面版的模型重试重置和配置修复逻辑，不移入旧版数据，不设置 Full 权限或 SQLite 索引。数据目录为 `storages/benchgo-harness`。
- 实际官方「添加插件」对话框明确接受包名、GitHub 仓库地址和本地目录，见 `artifacts/standalone/add.png`。仅输入了示例地址，未提交联网安装。RC1 文档还列出 tarball 和自定义 npm registry。自定义插件索引是需要启用的实验性「发现」功能，见 `market.png` 和 `apps/plugin-market-generator/README.md`。该生成器以 npm 或 Git 为来源，排除 private 根包，不接受直接 tarball 作为索引源。现仓库根包为 private，旧的桌面 patch 会调整权限；现有仓库 URL、更新目录 JSON 和本独立包都不能直接当作已验证的发现索引。没有在公网验证 Git 拉取或发布索引。

## 构建与发布衔接

维护者在完成仓库依赖准备后运行 `npm run package:harness -- --pair`。可增加 `--runtime <官方已准备的 dsh 目录>`。默认用内存中生成的临时 Ed25519 密钥，输出 `artifacts/harness-plugin/test`，测试私钥不落盘。版本对供更新测试使用，只有 `TEST-` 工具信任本次临时公钥。测试操作要求显式设置隔离 `DSH_HOME`、同路径的 `BENCHGO_FIXTURE_HOME`，并在隔离根目录创建 `.benchgo-isolated-test` 标记。CLI 的第二个参数为对应的本地清单目录，图形测试使用 `BENCHGO_FIXTURE_SOURCE`。不要把测试程序、密钥或源目录作为线上下载。

- `scripts/harness-plugin/version.json` 管理插件版本和精确兼容基线。Windows、macOS arm64/x64、Linux x64 分别原生构建，保留对应的 Sharp 和 dsh-ops。Windows 构建使用 .NET Framework 编译 WinForms 程序和命令行程序，校验逻辑共用同一份内嵌管理器。
- `node --test --test-isolation=none scripts/harness-plugin/contracts.test.mjs` 可离线检查签名、兼容性、归档摘要、更新服务、主备源、命令和官网禁用状态。运行 `node scripts/harness-plugin/preview.mjs artifacts/harness-plugin/rc1` 可重建离线预览。命令模板只有在网页实际资源可用后才能对外开放。
- 正式阶段另行授权后用 `--release --out <新的平台目录>` 和原有签名作业的 `BENCHGO_UPDATE_PRIVATE_KEY`。构建时用仓库内 `update-public-key.pem` 复验。独立的 `scripts/release/assemble-harness.mjs --out <新输出目录> <平台目录...>` 复用发布流程的 fileDigest、Ed25519 和原始字节验签，校验每个平台的安装器和包，产生合并清单、签名和带固定工具摘要的网页候选文件。该命令不发布。若做 Windows Authenticode 签名，应先完成二进制签名再计算并签署工具摘要，目前尚未接入该步骤。
- 预定主源为 `https://benchgo.cn/downloads/harness/`，备用为 GitHub Releases 的 `harness-plugins` 标签。下载工具先核对网页固化的 SHA-256，工具再验签 `harness-plugin.json.sig`、校验版本平台、归档字节数、SHA-256 和解包边界，最后调用官方插件命令。网络不可用时允许回退，签名或内容损坏直接报错。安装中断时 `recover` 只处理管理器记录的包管理文件。公开之前需真实部署两份一致资源、核对下载和命令，再切换网页。此次没有执行任何发布、推送或部署，没有使用正式签名密钥。

## 2026-12-13 本机验收及复测

本轮完整 Base、Link 及分发合同测试共 1115 项通过、11 项跳过、0 失败，单独复测不重复计数。候选目录为 `artifacts/harness-plugin/candidate`，下列日志和桌面截图的相对路径均以 `artifacts/standalone` 为起点。旧目录 `rc1` 和 `test` 属于前一轮，保留用于排查。全部产物仅供本地测试。

| 检查 | 实际结果及证据 |
| --- | --- |
| 官方 Windows x64 桌面 | `git -C deepseek-harness rev-parse HEAD` 为上述 RC1，跟踪文件无改动。用官方源码、准备好的 RC1 运行时和官方 electron-builder 配置生成未签名目录版，跳过安装器界面构建及签名，策略地址为 localhost。使用真实 Electron 44.11.5、内置 Node 24.22.3 和 pnpm 11.28.5，未使用官网签名安装包。 |
| 无系统 Node | 目标 PATH 仅含 Windows 和 System32，`where.exe node` 返回未找到。隔离 HOME、DSH_HOME、APPDATA、临时目录和 Electron userData。使用无效测试值，无真实登录。构建和测试驱动使用开发环境 Node。 |
| 中断后核对 | 上次中止发生在解包阶段，未写入事务，没有活动配置锁。对比 `before-final.json`、`before-final.txt` 核实原配置和哨兵未变。管理器 recover 返回没有待恢复操作。旧测试密钥的四个无引用缓存保留，未清理未知归属目录。 |
| 纯净新装 | 第二个隔离目录 `clean-candidate` 初始只有三个官方组合包和空依赖，见 `candidate-profile.json`。安装器对新包执行检查、安装并验证官方配置补丁哈希不变，见 `candidate-install.log`。实际启动及重启两次均报告五个 available 为 true，见 `candidate.log`、`candidate-restarted.log`、`candidate.png`、`candidate-devices.png` 及 `candidate-restarted.png`。 |
| 图形管理器 | 实际启动测试版 WinForms 可执行文件并截图，见 `candidate-setup.png`。另将同一测试程序集加载到隐藏 WinForms 窗口，通过 PerformClick 操作检查更新和安装，实际执行内嵌管理器。检测到官方配置并成功启用 0.1.0，见 `candidate-gui-install.log`、`candidate-gui-installed.png`。未通过桌面鼠标逐一操作全部管理按钮。 |
| 更新及回退 | 版本对 `artifacts/harness-plugin/verified` 使用同一代码和临时密钥生成 0.0.9、0.1.0，早于最终 Link 空列表修复。升级、重启、回退、再次启动、卸载通过，普通更新拒绝降级。见 `verify-{install,update,rollback,uninstall}.log` 与 `verified-{first,update,rollback,restored}.png`。回退后只留下当前版和上版，卸载后本轮两个版本缓存均消失。 |
| 配置及会话保留 | 安装、更新、恢复、回退、卸载全程比对 6 项 SHA-256，包括 cordis.patch.yml、pnpm-workspace.yaml、另装的 local-fixture 包、会话哨兵及两份实际隔离会话的 session.v4.jsonl.zstd，见 `sentinels.json`。含其他插件的 package.json 卸载后与基线语义相同。纯净配置的 pnpm 会移除空 dependencies 并留下空锁文件，`candidate-uninstall.err` 首轮严格对象比较记录这一差异。复验按空依赖等价比较，确认无残留链接、当前版本或事务，桌面恢复原状，插件存储保留。见 `candidate-restore.log` 和 `candidate-restored.png`。关闭 Electron 后日志偶有本机回环 socket 关闭信息。 |
| 并发和故障恢复 | 实际存活进程持锁时拒绝，过期 PID 锁能重新获取。模拟包记录写入中断，注入独立配置变更时拒绝覆盖，存在日志时阻止其他操作，撤销注入后 recover 通过官方安装命令恢复原始记录，见 `verify-journal.log`。未做断电或随机杀进程压力测试。 |
| 真实性与完整性 | 正式信任工具拒绝临时测试签名，见 `verify-install.log`。将同尺寸全零归档送入实际管理器，拒绝且不改变配置，见 `candidate-restore.log`。7 项离线合同测试均通过，覆盖版本、平台、旧格式、错误签名、主备源和篡改工具，见 `contracts-final.log`。 |
| 更新界面 | 官方详情页实显 5 运行中，真实服务返回独立版 0.1.0 和 RC1。点击检查更新时仅在测试页面注入模拟 0.1.1 响应，见 `candidate-detail.png`、`candidate-checked.png`。向隔离窗口发送模拟的原生更新通知，展开侧栏原生按钮实测 71 × 28，收起时原生徽标 6 × 6，见 `verified-rollback.log`、`verified-rollback-native.png`、`verified-rollback-badge.png`。未触发真实应用升级。 |
| 官网离线预览 | 运行 `node scripts/harness-plugin/preview.mjs artifacts/harness-plugin/candidate` 和 `node scripts/harness-plugin/preview-smoke.mjs artifacts/harness-plugin/candidate`。使用 Playwright Chromium，无线上访问。截图 `preview/{desktop,plugin,android}-{1440,390}.png` 在候选目录。验证三入口、离线签名目录、APK 后缀和未发布插件禁用状态。只在浏览器内存中模拟已发布状态和剪贴板，两个宽度共验证 42 次复制、4 次拦截下载的安装器摘要，见 `candidate-smoke.log`。PowerShell 解析 7 条、Git for Windows sh -n 解析 14 条命令，见 `templates-final.log`。未运行真实公网命令，未下载线上 APK。 |
| Link | `link-complete.log` 全套 438 项，428 通过、10 项因需 Linux Certbot/systemd 跳过、0 失败。本机环回 TLS 配对、同意、撤销、项目、会话、设备离线恢复和隔离移动 Chromium 工作台通过。配对使用邀请 URI。系统未找到 Android SDK、adb、模拟器和 AVD，Android 引导参数及 QR 逻辑为模拟测试，未实测 APK 安装或相机扫码。 |
| Base | `base-complete.log` 全套 681 项，680 通过、1 项公网登录 iframe 测试跳过、0 失败。单独复测 `shell-ui` 12/12，插件安装与更新等 140/140，见 `shell-rc1.log`、`rc1-updates.log`。 |

### 产物与回归说明

Windows 组合包 `benchgo-harness-0.1.0-win32-x64.tgz` 为 100070934 字节，SHA-256 为 `d51d6ce74582d372b3340e985a912f42b743e0a710366898abae2f4499b5e6f9`。同目录的 `harness-plugin.json`、`.sig` 和 `fixture-public.pem` 是测试清单、签名及临时公钥。安装器 `BenchGo-Plugin-Setup.exe` 及 CLI `benchgo-plugin.exe` 均为 132096 字节，正式信任版本只接受正式公钥。前缀为 TEST- 的工具仅供标记隔离目录使用。各个文件摘要见 `tools.json`。所有二进制均未做 Authenticode 签名。

首轮完整 Base 回归有 35 项失败，Link 有 3 项失败。三个原 shell-ui 失败来自旧设置遮罩断言、状态行样式缺失和测试没有模拟新版 layout，已覆盖页面与对话框两种路径、原生更新徽标和状态行。修复了官方更新提示被旧适配器删除和设备列表成功返回空数组时无法添加首台设备的问题。补齐 RC1 测试中缺少的 /client 入口、会话数据服务、设置分组、门户、移动布局和活动栏对象。旧 Worker 测试仍期待禁止归档，核对已有提交 fe0f1b8ced 后改测可逆归档、恢复和删除被拒，未修改 Worker 权限或业务实现。

**发布前缺口** 仍需官网签名安装版、原生 macOS 和 Linux、Android 模拟器或测试设备、线上主备下载、正式签名与发布流水线验证。本次没有推送、部署、发布或使用正式私钥。未更改用户安装、渠道、npm 已发版本或真实设备。
