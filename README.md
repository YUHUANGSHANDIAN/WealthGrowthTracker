# WealthGrowthTracker

一个**本地优先**的个人财富管理应用：通过可视化资产、成长等级、目标倒计时和游戏化反馈（金币雨），让个人财富积累过程更有动力、更有仪式感。

本项目是从灵光 AI 导出的生产产物（压缩后的 React bundle）**完整重建**的可维护源码工程——不再依赖灵光运行时，可在普通现代浏览器中独立运行，也可作为 **Windows 桌面应用**（Tauri 2）安装使用。

> ⚠️ 本应用是个人记账/目标管理工具。「财富预测」为**本地规则算法**，仅对历史数据做数学外推；「AI 连接」默认关闭，只有在你启用、配置连接并在工作区逐次授权数据范围后才会发送所选事实，**不构成任何投资收益建议或保证**。

---

## ✨ 功能

- **资产管理**
  - 父渠道 / 子渠道两级结构（默认提供支付宝、微信、华为钱包、校园卡、银行卡、京东金融，可自由增删改）
  - **无损父子转换**：添加首个子渠道时可选择已有直接金额归属（转入新子渠道 / 创建「未分类」/ 清空），删除最后一个子渠道时显式选择金额处理，默认保持总资产不变
  - 单字段排序、多维排序、自定义排序规则、**智能综合排序**（金额/增长/活跃/更新时间加权，可解释）、渠道置顶
- **财富等级体系**
  - 8 级财富等级（理财新手 → 百万富翁），每级有独立**动态主题**（CSS Variables 全局生效）
  - 等级体系查看器、等级详情、里程碑、升级庆祝动画
- **历史记录**
  - 按天记录总资产，自动同步今天的数据点；渠道快照 + 财富等级 + 时间戳
  - 手动增删改、批量管理、日期范围筛选、趋势图
- **财务报告**
  - 周报 / 月报 / 年报，自动计算期初/期末、变化量、变化率、极值/均值（过去周期用历史快照）
  - **层级资产构成（Report Schema v3）**：父渠道汇总金额 + 子渠道明细；点击父渠道展开子渠道明细（占父渠道 / 占总资产），父渠道汇总与子渠道明细不重复计入
  - **Data As Of**：报告记录数据快照截止日期（该周期最后有效记录），不虚构真正月末值
  - 报告搜索、类型筛选、归档、批量管理、JSON 批量导出
  - **报告分享**：PNG/JPEG/WebP 图片、复制到剪贴板、微信分享、邮件、系统分享（分享图展示父子层级）
- **数据分析**
  - 历史趋势图、渠道对比、资产构成、2D 雷达图（增长趋势 / 拟合质量 / 数据规则性）
- **财富预测**（本地规则算法，非投资建议）
  - 线性 / 指数 / 保守情景 / 积极情景 / 混合 五种模型，统一真实时间轴
  - 95% 预测区间、多时间跨度（1月~2年）、目标金额到达估计
  - rolling-origin 回测 + MAE / RMSE / sMAPE 诊断、模型比较、残差图
  - **图表控制**：显示范围 / 时间维度 / 训练窗口 / 图表样式 / 显示项开关（持久化）
- **目标与激励**
  - 百万财富目标、**时区感知倒计时**（起始/目标日期时间、多种显示格式、时间+金额双进度）
  - 达成目标自动触发金币雨 + 升级庆祝（遵循 `prefers-reduced-motion`）
- **数据管理**
  - **自定义数据目录**：桌面端可更改数据根目录（跨磁盘安全迁移，失败自动回滚），配置保存在系统 App Config 目录；新安装默认使用「文档\WealthGrowthTracker」，旧默认目录只做兼容读取
  - JSON 全量导出 / 导入（**合并/覆盖两种模式** + 预览），**兼容灵光旧版备份 JSON**
  - **数据健康检查**（可安全修复，含周报 ISO 周期完整性检查）、渠道/历史 CSV 导出、自动备份 + 从备份恢复
  - **AI 数据健康助手**：可从具体问题或自由提问开始多轮分析；默认只发送脱敏规则摘要，精确证据需逐次授权，修复必须经过本地重扫、差异预览、确认和审计
  - **报告覆盖情况** + 缺失月报补生成（使用当月最后有效记录，绝不重复生成、绝不虚构月末值）
  - **匿名诊断导出**（只含版本 / schema / 各域数量 / 健康问题类型，不含任何敏感数据）
  - **历史报告导入器**（TXT / 图片配对解析 + 与现有数据 reconciliation）

- **数据一致性（v1.6）**
  - **ISO 8601 周报规范**：一周 Monday→Sunday、正好 7 天；旧周报周期元数据自动 canonicalize
  - **一周期唯一报告**：每周/月/年只保留一份报告，冲突只允许「更新」或「取消」
  - **一天一条历史记录**：手动添加/改日期撞车弹冲突确认；周报生成先写当天 Daily Snapshot，保证报告与历史一致
- **工作台与可靠性（v1.7）**
  - **新应用外壳**：桌面侧边导航 / 移动底部导航、独立总览页、全局搜索（Ctrl/Cmd+K，只在本地数据中检索）、金额隐私模式、Light/Dark/System 主题（图表与导出同步）
  - **报告与历史事务化**：报告「准备 → 确认」一次提交，取消不改变历史；周期唯一性由领域层强制；报告编辑带 revision、审计与派生字段重算；报告文件投影 outbox 可重试
  - **存储恢复**：桌面端单写入队列 + 原子替换 + 坏数据只读恢复界面；浏览器 IndexedDB 快照 + revision 校验
  - **受控 AI 边界**：连接中心（多连接、模型探测、合成消息测试）与 AI 工作区逐次授权；AI 默认关闭并在每次启动重置
- **设置与账户**
  - 个人资料、外观、**本地账户锁**（PBKDF2，不明文，登出不删除资产）、手动版本更新检查、隐私说明

- **月度理财与 AI 能力（v1.8）**
  - **月度理财工作台**（`#/monthly`）：本期总览 / 资料与对账 / 渠道与持仓 / 资金与风险 / 计划与执行 / 情报与目标 / 月度归档七区 + 分步向导；文档在本地解析入库（按 SHA256 幂等），每月一份正式会话，跨月结转携带来源会话与 revision，来源变更后标记过期而不自动改写
  - **图片视觉提取**：只有你显式勾选「此连接可接收图片」的连接才会收到图片；最多 4 张 PNG/JPEG/WebP，超限即在发送前失败关闭，不做本地 OCR
  - **网页研究检索**：只抓取你显式给出的公网 HTTPS 链接（禁止重定向、无凭据、限额限时），**仅桌面可用**，Web/移动端如实提示不可用；模型不能自行生成 URL
  - **品牌统一为 WealthGrowthTracker**：窗口标题、PWA 名称、关于页与导出元数据一致；`identifier`、存储键、IndexedDB 库名与 Service Worker 缓存前缀保持不变，旧安装与旧数据可原地升级

- **统一理财与可靠交付（v1.9 preview）**
  - **七类理财任务**：初始对账、月度复盘、临时调仓、基金分析、止盈审查、市场情报、专项研究；正式月记录与多个临时任务分离，任务修订可追溯
  - **五主入口**：总览 / 资产 / 理财 / 复盘 / 规划，彩票与设置作为辅助入口；旧 hash 与实体深链继续兼容
  - **AI 连接治理**：每条连接独立启停，当前连接持久化；切换不影响其他连接的在途任务，停用只取消目标连接请求
  - **完整备份**：`.wgtbackup.zip` 同时包含主状态、任务、证据引用和原始附件，可在新的空数据根校验恢复；结构备份与附件导出明确分离
  - **外部化本地构建**：源码、DevCache、安装目录和用户数据根互不混用，本地前端/Cargo 产物不再写回源码树

---

## 🛠 技术栈

| 类别 | 选型 |
|------|------|
| 框架 | React 18 + TypeScript 5 |
| 构建 | Vite 6 |
| 状态 | Zustand（单一 store，按领域拆分 action） |
| 样式 | Tailwind CSS 4 |
| 图表 | 自研轻量 SVG（折线 / 条形 / 雷达，无重型图表库） |
| 桌面 | Tauri 2（Windows x64，文件持久化 + 自动备份） |
| 运行时 | Node 24.21（CI 与桌面 sidecar 统一版本） |
| 测试 | Vitest + Testing Library |

刻意**不引入**的依赖：`three.js`（3D 雷达改用 2D SVG）、`math.js`（用少量纯函数替代）、`recharts/echarts`（自研 SVG 足够且更轻）。核心纯逻辑无副作用，便于单测。

---

## 🚀 本地运行

```bash
npm install        # 安装依赖
npm run dev        # 启动开发服务器（默认 http://localhost:5173）
```

## 🏗 构建 & 测试

```bash
npm run build         # 类型检查 + 生产构建（本机由 .wgt-local.json 指向外部缓存）
npm run preview       # 本地预览生产构建
npm run typecheck     # 仅类型检查
npm run lint          # ESLint
npm test              # 运行单元测试（Vitest）
npm run privacy:check # 发布前隐私检查（阻止用户数据/备份/Excel/历史报告进入 Git）
npm run privacy:history # 精确历史指纹审计；仅接受人工核验过的既有内容
npm run privacy:test  # 当前树与历史风险门自身的回归测试
cd ai-runtime && npm test # AI 运行时（Node 内置 test runner，无网络、无凭据）
```

Windows 开发与桌面打包请优先使用 `scripts/dev-local.ps1` 和
`scripts/build-local.ps1`；两者只在本进程设置缓存、临时目录和构建身份，
并拒绝已退役的项目根。

---

## 💾 数据保存在哪里

所有资产数据**默认只保存在你自己的电脑本地**，不会上传到任何服务器：

- **Windows 桌面版**：`C:\Users\<用户名>\Documents\WealthGrowthTracker\`（即「我的文档」下的 `WealthGrowthTracker` 文件夹）
  - `data/app-state.json` —— 全部业务数据
  - `backups/` —— 自动/手动备份
  - `reports/{weekly,monthly,yearly}/` —— 报告（JSON + HTML）
  - `exports/` —— 导出的文件
- 普通浏览器：`IndexedDB`（单一快照 + revision 校验；仅在首次迁移时只读读取旧 `localStorage`）
- 灵光小应用环境：若检测到 `window.lingguang.storage`，自动复用其存储 API 与**相同的存储键**

存储键与灵光旧版逐字对齐（`wealth_tracker_data`、`financial_reports`、`countdown_data` 等），是数据兼容的核心契约。

> 提示：复制整个 `WealthGrowthTracker` 文件夹即可完成完整人工备份。桌面版每天首次保存时自动备份一次。

---

## 🔁 数据导入 / 导出

- **导出**：在「数据」页点击「导出 JSON 备份」，生成 `wealth_tracker_backup_<时间戳>.json`。
- **导入**：在「数据」页选择 JSON 文件 → 预览内容 → 确认覆盖导入。

导入会做 schema 校验与字段归一化（缺失字段回退安全默认值），并保留版本号以支持未来迁移。

---

## 📦 如何从灵光旧版本迁移

1. 在**旧版灵光 App** 中导出数据为 JSON 文件。
2. 在**新版**「数据」页选择该 JSON 文件导入。

新版导出格式与旧版一致（`version: "1.0.0"` + `appInfo` + `data.wealth_tracker_data` 等），并**额外**附带金币雨/图表/排序历史等设置，实现完整往返；旧版导入时会自动忽略这些额外字段，因此**双向兼容**。

旧版导出的 HTML 和资源目录继续由 `.gitignore` 排除，应用运行无需这些文件。

---

## 📁 项目目录结构

```
src/
  components/
    charts/          # 自研 SVG 图表（折线 / 条形 / 雷达）与配色
    ui/              # 通用 UI 原子组件（按钮 / 弹窗 / 表单 / 提示等）
  constants/         # 财富等级、默认渠道、存储键、预测模型元信息
  features/
    assets/          # 资产管理（渠道 CRUD、排序）
    history/         # 历史记录与趋势
    reports/         # 财务报告生成 / 列表 / 详情
    analysis/        # 对比 / 雷达
    prediction/      # 预测模型与本地 AI 推荐
    goals/           # 目标倒计时 / 金币雨设置
    data/            # 数据导入导出
    coinRain/        # 金币雨动画（canvas）
  services/
    storage/         # 存储适配层（浏览器 / 灵光）
    export/          # 备份构建、解析、迁移、下载
  store/             # Zustand 全局状态 + 持久化
  utils/             # 纯函数工具（金额 / 日期 / 数学 / 渠道）
  types/             # 领域类型定义
  App.tsx / main.tsx
tests/               # Vitest 单元测试
```

---

## 🌐 部署

### GitHub Pages / Vercel / Netlify

项目 `vite.config.ts` 已配置 `base: './'`（相对路径），可直接部署到任意子路径。

```bash
npm run build        # 产物在 dist/
```

- **GitHub Pages**：将 `dist/` 作为发布源（或用 `gh-pages` 等把 `dist` 推送到 `gh-pages` 分支）。
- **Vercel / Netlify**：构建命令 `npm run build`，输出目录 `dist`。

纯静态站点，无需服务器或环境变量。

---

## 📥 平台下载

所有安装包都在 [GitHub Releases](../../releases) 页面，随 `SHA256SUMS.txt` 一起发布。各平台数据存储、导入导出、分享、更新支持情况见 [PLATFORM_SUPPORT.md](docs/PLATFORM_SUPPORT.md)。

### Windows（Stable）

- `WealthGrowthTracker_*_x64-setup.exe`（NSIS，按用户安装、无需管理员权限，推荐）
- `WealthGrowthTracker_*_x64.msi`
- 数据目录：新安装为 `文档\WealthGrowthTracker\`；旧版默认目录仅作为兼容根继续读取。卸载**不会**删除该目录。
- 首次安装 SmartScreen 可能提示「未知发布者」：点击「更多信息 → 仍要运行」即可（当前未商业代码签名）。

### macOS（Stable build，未签名）

- `WealthGrowthTracker_*_universal.dmg`（Apple Silicon + Intel 通用）。
- **当前为 ad-hoc 未签名构建**：首次打开若被 Gatekeeper 拦截，请在「系统设置 → 隐私与安全性」中点击「仍要打开」。正式 Developer ID 签名 + 公证见 `docs/FUTURE.md`。

### Linux（Stable）

- `WealthGrowthTracker_*_x86_64.AppImage`：`chmod +x *.AppImage` 后运行。
- `*.deb`：系统安装器或 `sudo apt install ./xxx.deb`。
- `*.rpm`：`sudo rpm -i xxx.rpm`。

### Android（CI 构建的 debug 签名预览包）

- `WealthGrowthTracker_*_android-preview.apk`：由 CI 使用 Android SDK/NDK 与 JDK 17 构建；若某次 Release 未列出该附件，说明该次未产出（开发机不具备该工具链，无法本地复现）。
- 该 APK 为 **debug 签名的预览版**，仅供试用；正式 release 签名（Play Store / 通用 AAB）需配置密钥后提供。

### Web / PWA（Stable）

- 直接部署 `dist/`（`base: './'` 已配置相对路径），可安装为 PWA（离线外壳）。
- 浏览器数据存于 IndexedDB 单一快照（revision CAS + 上一版本备份），跨设备不互通（本应用无云同步）。

### HarmonyOS（见 docs/HARMONYOS.md）

- **无 Stable 原生 HAP**：Tauri 官方尚未 stable 支持 HarmonyOS。
- 提供 **Web/PWA 兼容方案**（HarmonyOS 兼容浏览器可安装 PWA 使用）。

---

## 🔒 隐私说明

- 所有个人资产数据**仅存储在你自己的电脑本地**，默认不上传任何服务器。
- AI 默认关闭且每次启动重置：关闭时**不启动运行时、不联网、不读取任何凭据**。启用后可在「AI 连接中心」配置你自有的连接（订阅授权、API Key、本地模型或自建 HTTPS 网关），业务数据只在你逐次确认的 ContextManifest 范围内发送。
- 健康助手会话默认只保存在本地、默认 30 天到期，默认不进入完整备份；设置页可选择保留期，只有显式开启后完整备份才会包含会话。会话不增加财务数据版本。
- 应用不读取 Codex、Claude、GitHub CLI 等其它程序的登录令牌，不嵌入 OAuth 客户端密钥。
- 桌面端凭据写入系统安全存储（Windows Credential Manager / macOS Keychain / Linux Secret Service，失败或不可用时仅提供当前会话临时凭据，绝不落明文），Web 端只保留内存；二类合法订阅（OpenAI 开源应用订阅、GitHub Copilot 订阅）的真实认证/推理/撤销验收尚未完成，界面保持“待资格验证”。API Key、本地模型与 mock 都不代表订阅权益。
- 桌面包内置官方 Node 24.21.0 运行时（Tauri sidecar，按官方 SHA256 校验）与私有 AI 运行时资源，无需另装 Node；Web 端不含 Node 运行时，只支持显式配置的 HTTPS 网关或本地端点。
- 图片只在你启用 AI、选择被声明为可读图的连接、并在发送前看到外发范围预览后才会离开本机；网页检索只抓取你粘贴的公网 HTTPS 链接，**仅桌面端可用**，不做后台抓取，也不会用搜索引擎替你补链接。
- 不接入任何追踪 / 广告 / 统计脚本；日志不记录任何金额/资产数据。
- 建议定期导出 JSON 备份（桌面版会自动备份）。

### 本地账户说明

- 「本地账户 / 登录」是**本地应用锁**，不是云账号；PIN/密码用 Web Crypto PBKDF2 + 随机盐保存，**不明文存储**。
- **PIN 锁不等于磁盘数据加密**：`app-state.json` 仍为普通本地 JSON。真正的加密见 `docs/FUTURE.md`。
- 登出只结束当前会话，**绝不删除资产数据**。

### 微信分享说明

- 微信分享采用「**复制报告图片到剪贴板 → 打开微信粘贴发送**」的工作流；不存在安全可靠的系统级微信直连协议，本应用**不会假装已分享**。

### 版本更新检查

- 仅在用户**主动点击「检查更新」**时访问 GitHub API（查询 Latest Release），绝不发送任何资产/渠道/历史/个人资料数据。

---

## 🧪 测试覆盖

重点覆盖纯业务逻辑：

- 金额精度（浮点误差）、格式化、解析
- 线性回归 / log-linear / 误差指标（MAE/RMSE/sMAPE）/ 分位数 / 可复现 PRNG
- 渠道金额汇总、CRUD、排序
- 日期（周/月/年边界、倒计时天数）
- 预测引擎（真实时间轴、线性/指数拟合、情景、混合回测、预测区间、bootstrap 可复现、目标到达、数据质量，19 项）
- 报告生成（当前周期用现值 / 过去周期用历史快照 / 旧数据标记缺失）
- 导入导出往返、旧版 1.0.0 备份兼容、非法输入拒绝
- 桌面文件存储（首次启动 / 原子写 / 损坏恢复 / 自动备份轮换 / 恢复 / 报告写盘）
- 渠道面板渲染冒烟测试

---

## 📄 License

项目源码采用 [MIT License](LICENSE)。随应用分发的第三方组件和 Node.js sidecar
见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
