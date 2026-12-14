# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。
版本号在 `package.json` / `src-tauri/Cargo.toml` / `src-tauri/tauri.conf.json` 三处保持一致。

## [Unreleased]

## [0.5.1] - 2026-12-14

### 数据操作

- 网格粘贴支持提交前预览，批量粘贴、批量删除和覆盖传输改用事务。支持 SQLite、MySQL/MariaDB InnoDB 和 PostgreSQL；无法保证事务的驱动会拒绝这些操作。
- 同步计划绑定目标会话、数据库、表和选项；匹配键为空、重复或表超过 20 万行时停止比对。
- 备份成功后才替换旧文件，修复还原脚本遇错未停止、取消后误报成功的问题。
- 修复大整数精度丢失、查询准备阶段取消失效及取消传输影响其他任务的问题。

### 编辑器与界面

- 改进 SQL 表名和列名补全、ER 图字段展示、对象树加载性能及深色主题下的对话框布局。

## [0.5.0] - 2026-12-02

### 新增

- **Redis 键浏览器**：左侧按 `:` 命名空间展示 key 树，支持 SCAN 分页、类型筛选、搜索、加载更多；右侧显示 key 的类型 / TTL / 编码 / 大小 / 元素，支持 String / Hash / List / Set / ZSet / Stream。
- **对象树默认类型筛选**：选项 → 对象树可勾选默认显示的对象类型（表 / 视图 / 函数 / 存储过程 / 触发器 / 事件 / 序列 / 包 / 类型 / 表空间 / 扩展 / 回收站 / 索引），空选 = 全部。
- **会话认领**：页面重载 / HMR 后自动从后端认领仍然活着的会话，不再出现「界面未连接、点连接又提示会话已存在」的死角。
- **标签栏横向滚动条**：标签过多时可拖动 / 点击轨道快速定位。
- **菜单栏并入标题栏**：减少一整行高度，界面更紧凑。
- **Redis 专属入口收敛**：ER 图、数据字典、数据传输、结构同步、备份、用户权限等关系型功能在 Redis 连接下置灰并给出原因。

### 修复

- 连接对话框点击遮罩不再关闭，避免填了一半的连接信息 / 密码 / SSH 配置误点丢失。
- 数据传输 / 结构同步对话框只关闭自己新建的会话，不再误关主界面正在使用的连接。
- 工具栏分组标题与菜单 Alt 助记符清理，减少重复信息。
- 开发端口调整为 1520，避开本机 1420 占用。

### 安全

- 依赖安全保持 0 漏洞：`cargo audit` / `npm audit` 通过。

## [0.4.0] - 2026-12-02

### 修复

- **PostgreSQL 调试器 continue**：`pldbg_continue` / `pldbg_step_*` 返回 `breakpoint`
  复合类型，改为 `SELECT * FROM ...`；目标函数结束时服务端返回
  `debugger connection terminated`，现在按“正常结束”处理，不再误报 `db error`。
  PostgreSQL 错误信息补充 SQLSTATE / detail / hint，便于定位。
- **CI 真实库任务**：三平台测试任务只编译集成测试；新增 `live-mysql` 与
  `live-postgres` 任务，用 Docker Compose 起真实 MySQL / PostgreSQL + pldebugger
  跑集成测试；RustSec 任务补 `checks: write` 权限。

### 安全

- **依赖安全清零**：`tiberius` 升级到 0.13（移除旧 `rustls 0.21` / `rustls-webpki 0.101`），
  `curve25519-dalek` 升级到 5.1.0，`webpki-root-certs` 升级到 1.0.10；`cross-spawn`
  锁定到 7.1.2。`cargo audit` 与 `npm audit` 当前均为 0 漏洞。
- **Snowflake 依赖补丁**：本地 vendored `snowflake-api 0.14.0` 修复关闭 `cert-auth`
  时的 cfg 编译 bug，移除未使用的 `rsa 0.9`；vendored `quick-xml 0.41.0` 源码
  （版本号保持 0.38.4 以满足 `object_store 0.12` 约束）修复两个 DoS 通告。
  详见 `vendor/README.md`。

### 新增

- **全量功能审查修复**：Oracle / 达梦 / Snowflake 查询与连接超时；Snowflake
  认证失败不再被吞掉；Snowflake / SQLite 禁用不适用的 SSH / 代理；Oracle / 达梦
  表空间删除不再错误加 schema 前缀；PostgreSQL 扩展 / 类型 / 表空间 DDL；MySQL
  表空间删除语法；MongoDB 导入行号与 system 集合过滤；Oracle / Snowflake / 达梦
  SQL 高亮；用户授权作用域按数据源给默认值；计划任务复用 SSH / 代理；备份 /
  传输取消会终止源查询；插件命令超时终止子进程；清除 SSH / 代理时同步清理密钥库。
- **连接与解析边界修复**：MySQL 连接 / 版本查询超时改为外层 `tokio::time::timeout`；
  PostgreSQL / SQL Server / MongoDB 版本与 ping 查询补超时；MongoDB 支持带点集合名
  （`db.logs.2026.find({})`）；MongoDB / Redis 单引号标识符不再 panic；MongoDB
  `updateOne` 参数中的字符串 `}` / `,` 不再破坏拆分。
- **生产级查询硬化**：SQL Server / MySQL / MongoDB / SQLite 增加 300 秒查询超时；
  SQL Server 通过独立连接 `KILL <spid>` 取消查询；SQLite 使用 `InterruptHandle`
  真正中断长查询；Redis 事务改为解析 `EXEC` 返回数组，运行时错误准确回填到步骤；
  `package.json` 描述同步为 11 种数据源。
- **TLS 初始化硬化**：`driver_for` 与各驱动入口兜底安装 rustls ring provider，
  避免直接调用驱动 / 集成测试时因缺少 `CryptoProvider` 而 panic；SSL 6 项集成测试通过。
- **真实库集成验证**：MySQL / SQL Server / SQLite 取消长查询、Redis 事务错误回填、
  SSL 模式、MongoDB / Oracle / Snowflake / 达梦等 118 个集成测试全部通过。
- **事务安全**：调试器要求回滚但事务开不起来时，MySQL / SQL Server /
  PostgreSQL / SQLite / Redis 直接报错，不再无事务执行过程体。
- **Proptest 模糊测试**：覆盖 SQL 切分、PG 参数解析、Redis 命令解析、
  MongoDB 调用解析、CSV 解析；发现并修复 3 个 UTF-8 多字节切片 panic。
- **安全与三平台验收**：新增 RustSec / npm audit / gitleaks 工作流，
  新增 Windows / macOS / Linux 真机验收清单。
- **Oracle 查询取消**：记录 `SID/SERIAL#`，取消时用独立连接执行
  `ALTER SYSTEM CANCEL SQL`；需要 `v$session` 与 `ALTER SYSTEM` 权限。
  修复 MySQL 进程列表测试的时序 flaky。
- **Snowflake 查询取消**：记录 `CURRENT_SESSION()`，取消时用独立连接执行
  `SYSTEM$CANCEL_ALL_QUERIES(<session_id>)`；需要 `OPERATE` 权限。
- **能力矩阵 UI 与 Redis 取消**：调试器按 `driver_capabilities` 显示
  「服务端调试 / 模拟调试 / 不支持调试」；Redis 记录 `CLIENT ID`，
  取消时用独立连接 `CLIENT UNBLOCK`，并新增真实 BLPOP 取消测试；
  查询工具栏按能力禁用不支持立即取消的数据源。
- **继续生产级方案**：MySQL INOUT / OUT 参数生成 `SET @var` + `SELECT @var`，
  并通过真实 MySQL 过程测试；PostgreSQL 新增取消长查询 / 10 万行流式读取测试；
  新增 `DriverCapabilities` 能力矩阵与 `driver_capabilities` 命令。
- **生产级方案落地**：新增 `docker-compose.test.yml` 与 PostgreSQL + pldebugger 镜像；
  `pgdebug_live` 支持 `DBSTUDIO_REQUIRE_LIVE=1`；PostgreSQL `execute` 改为
  `prepare + query_raw` 流式读取；SQL Server OUT / INOUT 参数生成
  `DECLARE ... OUTPUT ... SELECT`；新增真实 pldbgapi 断点 / 回滚测试。
- **无懈可击审计修复**：PostgreSQL 参数解析支持多词类型 / 默认值 / OUT / INOUT /
  VARIADIC / 引号参数名；调试默认值按方言生成；SQL Server 存储过程改用 `EXEC`、
  表值函数用 `SELECT * FROM`；MySQL OUT / INOUT 改用 `@变量`；PostgreSQL 服务端调试
  目标函数在事务中执行并回滚；PostgreSQL 查询补 300 秒超时与取消；Redis 编辑器保存
  改为 `MULTI / EXEC` 并修复 Hash 字段改名残留；Redis `execute` 出错会 `DISCARD`；
  导入新增取消入口；备份取消不再误伤导入 / 行级同步。
- **MongoDB 查询取消**：`execute` 把 `query_id` 注入为 `comment`，
  `cancel` 通过 `currentOp` 找到 `opid` 后 `killOp`，不再只能等 5 分钟超时；
  新增 `mongodb_cancel_long_query` 集成测试（不可达时跳过）。
- **PostgreSQL 真服务端调试**（Navicat 第 11 章）：新增 `debug_pg_start` / `debug_pg_step` / `debug_pg_stop`，
  PostgreSQL / GaussDB 通过 `pldbgapi` 创建监听、设置全局断点、等待目标，
  读取调用栈 / 变量 / 源码，并支持单步进入 / 单步跳过 / 继续 / 停止；
  调试器对话框新增「服务端调试」按钮，关闭时自动中止目标。
  未安装 `pldebugger` / `pldbgapi` 时明确提示，不冒充支持。
- **Redis 专用数据编辑器**（Navicat 第 6 章）：数据页新增「编辑键」，
  按类型编辑 String / Hash / List / Set / ZSet，Stream 只读；保存时保留原 TTL，
  List / Set / ZSet 通过重建内容实现增删改。
- **MongoDB 查询构建器**（Navicat 第 8 / 13 章）：新增 Find / Aggregate / Count
  可视化构建器；Find 支持 filter / projection / sort / limit / skip，Aggregate 支持
  快速添加 `$match` / `$project` / `$group` / `$sort` / `$limit` / `$skip` /
  `$unwind` / `$lookup` 阶段，生成 MongoDB 原生命令并打开到查询编辑器。
- **Redis 查询编辑器增强**（Navicat 第 8 章）：新增 100+ Redis 命令补全与
  「命令模板」下拉，继续复用历史记录、结果网格、取消 / 超时和命令监控。
- **连接兼容性设置**（Navicat 第 4 章）：连接「高级」新增「使用旧版语法」，
  MySQL 5.7 用 `CHANGE COLUMN` 代替 `RENAME COLUMN`，PostgreSQL 9.x 用
  `SERIAL / BIGSERIAL / SMALLSERIAL` 代替 IDENTITY；按连接保存并随配置导出 / 导入。
- **三平台 CI**：新增 GitHub Actions Windows / macOS / Ubuntu 矩阵，执行前端检查、
  Rust fmt / clippy / 单元测试、集成测试编译、前端构建与 `tauri build --no-bundle`。
- **Oracle 数据泵**（Navicat 第 19 章）：备份对话框新增「Oracle 数据泵」入口，
  基于服务端 `DBMS_DATAPUMP` 导出 / 导入 Schema 或表，支持作业名、DIRECTORY、
  dump / log 文件与作业状态轮询。
- **服务器对象补齐**（Navicat 第 5 章）：Oracle / 达梦 对象树新增表空间、包、类型、回收站；
  PostgreSQL 新增扩展、自定义类型、表空间；MySQL 新增表空间；对象树分组与删除操作同步支持。
- **达梦 DM8 驱动**（Navicat 第 4/5/6/8/19/20 章）：基于纯 Rust `tokio-dameng`；
  支持连接 / 查询 / 事务 / 对象树 / 列 / 索引 / 外键 / DDL / 执行计划 /
  逻辑备份 / 用户 / 角色 / 授权；新增 `dm_live` 集成测试。
- **Snowflake 驱动**（Navicat 第 4/5/6/8/19/20 章）：基于 `snowflake-api` 密码认证；
  支持查询 / 事务 / 对象树 / 列 / DDL / 执行计划 / 逻辑备份 / 用户 / 角色 / 授权；
  新增 `snowflake_live` 集成测试。
- **Oracle 驱动**（Navicat 第 4/5/6/8/19/20 章）：基于纯 Rust `oracle-rs`，无需
  Instant Client；支持连接 / 查询 / 事务 / 对象树 / 列 / 索引 / 外键 / DDL /
  执行计划 / 逻辑备份 / 用户 / 角色 / 授权；新增 `oracle_live` 集成测试。
- **MongoDump / MongoRestore**（Navicat 第 19 章）：整库 BSON 归档备份与还原，
  支持还原前删除同名集合；菜单「工具 → MongoDump 备份 / MongoRestore 还原」。
- **BI 交互控件**（Navicat 第 17 章）：仪表板可添加文本 / 数字 / 日期 / 下拉控件，
  卡片 SQL 用 `:name` 占位符，运行时自动替换并转义；支持默认值、下拉选项、一键应用。
- **模型内建对象 + 数据字典**（Navicat 第 10 章）：逆向工程时收集视图、函数 / 存储过程、
  MongoDB 集合及字段；模型器新增「对象」面板查看；正向工程导出视图 / 函数 / 集合；
  新增模型数据字典，可导出 Markdown / HTML。
- **BI 仪表板扩展**（Navicat 第 17 章）：新增图片 / 形状卡片、日期标签格式、
  图例 / 网格线开关、多页面、HTML 导出、打印；补齐 `dashboard_widget_kinds`
  里遗漏的瀑布 / 飓风 / 组合 / 热图 / 树状 / 透视表。
- **SQL Server 原生 `.bak` 备份 / 还原**（Navicat 第 19 章）：备份对话框新增
  「使用 SQL Server 原生 BACKUP / RESTORE」开关，执行服务端 `BACKUP DATABASE` /
  `RESTORE DATABASE`；路径需为数据库服务器可访问的路径。
- **Redis 哨兵**（Navicat 第 4 章）：主机填 `sentinel://h1:26379,h2:26379/master`，
  自动发现主节点，用户名 / 密码同时用于哨兵和主节点；支持 TLS。
- **MongoDB 用户 / 角色管理**（Navicat 第 20 章）：`usersInfo` / `createUser` / `dropUser` /
  `updateUser` / `grantRolesToUser` / `revokeRolesFromUser` / `rolesInfo` / `createRole` /
  `dropRole`，SQL 权限名自动映射到 `read` / `readWrite` / `dbOwner`。
- **GaussDB 驱动**（Navicat 第 4/5/6/8/19/20 章）：复用 PostgreSQL 协议与方言，
  支持连接、对象树、查询、执行计划、备份还原、用户 / 角色；新增 `src-tauri/tests/gauss_live.rs`。
- **MongoDB JSON / 字段树视图**（Navicat 第 6 章）：数据页新增 JSON 视图，
  左侧格式化 JSON、右侧可折叠字段树，支持上一行 / 下一行切换。
- **MongoDB 导入 / 导出**（Navicat 第 14 章）：支持 JSON 数组 / JSON Lines 文件，
  可选择数据库、集合、文件路径；导出为 JSON 数组，导入自动识别两种格式。
- **Redis ACL 用户管理**（Navicat 第 20 章）：`ACL LIST` / `ACL SETUSER` / `ACL DELUSER`，
  支持创建 / 删除用户、设置密码、按 SQL 权限名映射到 Redis ACL 类别（@read / @write / @all 等）。
- **Redis Pub/Sub**（Navicat 第 12 章）：独立订阅连接，支持频道订阅 / 退订、
  发布消息、实时消息列表（时间 / 频道 / 内容，最多 500 条），关闭面板自动退订。
- **MongoDB 驱动**（Navicat 第 4/5/6/8/13/19 章）：基于 `mongodb` crate 的异步连接，
  支持密码 / TLS、数据库与集合树、文档按字段并集展开、`find` / `aggregate` /
  `countDocuments` / `insertOne` / `updateOne` / `deleteOne`、原生数据库命令、
  索引与集合结构脚本；新增 `src-tauri/tests/mongodb_live.rs` 真机集成测试（连不上自动跳过）。
- **Redis 驱动**（Navicat 第 4/5/6/8/12/19 章）：基于 `redis` crate 的异步连接，
  支持密码 / TLS / 逻辑库选择、键树（按 string / hash / list / set / zset / stream 分类）、
  数据浏览（`SELECT * FROM key` 自动翻译成对应类型命令）、逐行 Redis 命令查询、
  `INFO` / `CLIENT LIST` / `CONFIG GET` 服务器信息、命令脚本逻辑备份还原；
  新增 `src-tauri/tests/redis_live.rs` 真机集成测试（连不上自动跳过）。
- **配置项补齐**（Navicat 第 22 章）：新增标签页（关闭按钮 / 双击关闭 / 自动保存 / 启动恢复）、
  代码补全开关、删除确认、默认连接超时、环境标识（开发 / 预发布 / 生产）、调试日志。
- **快捷键核对**（Navicat 第 23 章）：补齐 Ctrl+Q 新建查询、Ctrl+R 刷新、
  Ctrl+Shift+W 关闭全部、Ctrl+Shift+S 代码段、Ctrl+I AI 助手；
  修复 Ctrl+Shift+F 在查询标签里应格式化 SQL、在其他标签才打开库内查找的冲突。
- **SQL Server 驱动**（Navicat 第 4/5/6/8/19/20 章）：基于 `tiberius` 的纯 Rust TDS 协议栈，
  支持 SQL 登录、SSL、连接超时、对象树（表 / 视图 / 存储过程 / 函数 / 触发器）、
  列 / 索引 / 外键 / DDL、`GO` 批处理、`SET SHOWPLAN_ALL` 执行计划、逻辑 SQL 备份还原、
  用户 / 角色 / 授权管理；新增 `src-tauri/tests/sqlserver_live.rs` 真机集成测试（连不上自动跳过）。

- **追踪日志**（Navicat 第 24 章）：按天滚动日志文件 + stderr 双写；
  「帮助 → 追踪日志」查看最后 2000 行、刷新、复制、打开目录；
  「工具 → 选项 → 文件位置」提供日志目录入口。
- **模型比较 / 转换 / 正向工程**（Navicat 第 10 章）：模型 diff（表 / 列 / 关系）、
  概念 / 逻辑 / 物理模型互相转换、导出 MySQL / PostgreSQL / SQLite 的 CREATE TABLE / ALTER TABLE 脚本。
- **BI 图表补齐**（Navicat 第 17 章）：新增瀑布图、飓风图、组合图、热图、树状图、数据透视表，
  图表类型从 14 种增加到 20 种。
- **数据字典向导**（Navicat 第 16 章）：5 步向导（选库 → 选对象 → 选模板 → 布局 → 预览导出），
  支持对象勾选与排序、标准 / 精简 / 详细模板、目录 / 视图 / 索引 / 外键 / 行数开关，
  HTML / Markdown 实时预览与导出。旧的一步式导出保留在第一步，兼容原有用法。
- **命令监控**（Navicat 第 21 章）：实时记录用户主动执行的 SQL，显示时间 / 连接 /
  耗时 / 行数 / 影响行数 / 成功失败；支持每秒自动刷新、过滤、复制 SQL、在新查询标签重跑。
  内存环形缓冲 500 条，不落盘；内部元数据查询不记录，避免刷屏。
- **收藏夹 + 虚拟组**（Navicat 第 21 章）：跨库固定常用表 / 查询 / 库，按虚拟组归并，
  右键可重命名、移动分组、移除。此前后端 `favorite_*` 已实现但前端没有入口。
- **连接配置文件导入 / 导出**（第 4 章）：`文件 → 导出连接配置…` / `导入连接配置…`。
  导出文件**不含任何密码**（类型层面保证）；导入时重名自动加 ` (2)` 后缀、绝不覆盖，
  并提示哪些连接需要补填密码。
- **查询参数**（第 8 章）：SQL 里写 `:name` 即可，执行前弹出填写框，支持
  自动 / 文本 / 数字 / NULL 四种类型。扫描器会跳过字符串、注释、以及 PostgreSQL 的
  `::type` 转换，替换时按方言转义。
- **文本输入对话框**：新增 `promptDialog()`，替代原生 `window.prompt`
  （三平台表现一致，符合项目「禁用原生对话框」约定）。

### 变更

- **UI 系统化重构**：新增 `src/styles/tokens.css` / `src/styles/ui.css`，建立颜色、间距、
  字号、圆角、阴影、控件高度、行高、动效等设计 token；浅色主题补齐到与深色同等完整度，
  默认跟随系统。
- **应用外壳**：新增全局工具栏（连接 / 查询 / 对象 / 迁移 / 工具 / 视图）、标题栏面包屑、
  状态栏图标分段；标题栏 / 菜单栏 / 标签栏 / 工具栏 / 状态栏高度统一。
- **侧栏**：新增「连接 / 收藏」导航 tab、连接搜索、对象类型筛选 chips；连接行增加颜色条、
  状态点、类型徽标；对象树行高、选中态、引擎 badge 统一。
- **数据网格**：默认行高 22 → 26px，表头改为轻量底色 + 两行（列名 / 类型），
  空状态升级为图标 + 标题 + 操作提示；新增结果底部状态条。
- **标签栏**：高度 34px，未保存查询显示脏标记，连接颜色条与关闭按钮统一。
- **菜单 / 对话框**：菜单项增加图标；对话框统一 header / body / footer、圆角、阴影、
  表单控件高度与分组框样式。
- 新增 `docs/UI-GUIDELINES.md`，记录 token、组件约定、交互检查清单与验收标准。

### 修复

- `seed.rs` 的演示 SQLite 库改用绝对路径（相对路径会跟着进程工作目录漂移）。
- `loadDatabases` / `loadFavorites` / `metaTables` / `metaColumns` 对后端异常返回做数组兜底，
  避免 `null` 进入对象树或收藏夹导致整块 ErrorBoundary 接管。
- `proxy.rs` 三处测试读循环忽略 `read()` 返回值，对端 EOF 时会死循环。

## [0.3.0] — 2026-11-28

首个可对外发布的版本：**M1 功能完整 + 跨平台地基 + Navicat 习惯对齐**。

### 新增

**数据源与连接**
- MySQL / MariaDB / PostgreSQL / SQLite 四种驱动
- SSH 隧道（密码 / 私钥，纯 Rust `russh`，不依赖系统 OpenSSH）
- SOCKS5 / HTTP CONNECT 代理（本地端口转发，驱动层零改动）
- SSL 五档模式（`disable` / `prefer` / `require` / `verify-ca` / `verify-full`），全走 rustls
- 密码与 API Key 存系统密钥库（Credential Manager / Keychain / Secret Service）

**SQL 编辑器**
- CodeMirror 6，按方言高亮、schema 自动补全、格式化、查找替换
- `Ctrl+Enter` 执行全部或**选中片段**（工具栏「执行」同样尊重选区）
- `:name` 查询参数（执行前弹框填值，按方言转义）
- 多语句脚本执行（正确处理字符串内分号、注释、`DELIMITER`）
- 查询取消、多结果集分 tab

**数据浏览与编辑**
- 虚拟滚动网格（万级行）、类型着色、列宽自适应 + 拖拽 + 持久化
- 单元格编辑 / 行删除 / 新增行，实时显示生成的 SQL
- 列头漏斗筛选、去重值列表、高级筛选（AND/OR 三层嵌套）
- 表单视图、图表视图、单元格查看器

**结构与对象**
- 表设计器（预览 SQL → 确认后执行）
- 对象树：库 / 表 / 视图 / 函数 / 存储过程 / 触发器 / 事件 / 序列 / 索引
- 表节点显示行数、存储引擎、注释
- DDL 查看、ER 图、信息窗格

**迁移与运维**
- 数据传输（跨连接、列映射、三种冲突策略、流式 + 可取消）
- 结构同步（差异可视化、依赖排序脚本、强制预览）
- 数据同步（按主键比对，删除默认关闭）
- 备份 / 还原（原生协议，不依赖 `mysqldump` / `pg_dump`）
- 计划任务（自研 5 段 cron，后台调度）
- 导入向导（CSV / JSON / Excel）、导出（CSV / JSON / SQL / Markdown）
- 数据字典导出（HTML / Markdown）

**专业功能**
- 执行计划可视化（MySQL / PG / SQLite 统一解析）
- 数据生成器（44 种生成器，确定性种子）
- 数据分析（空值率 / 唯一值 / 分布直方图 / 质量评分）
- 模式分析（8 条规则、三档严重度、健康分）
- 数据模型器（5 种模型 + 正逆向工程）
- BI 工作区（14 种卡片、4 套配色、12 列栅格）
- 调试器（参数化调用、单连接事务回滚）
- 用户 / 角色 / 权限管理
- 插件 · 自定义数据源（外部命令接入任意 CLI 数据库）

**AI 助手**
- OpenAI 兼容 / Anthropic / Ollama 三类后端
- 快捷动作：解释 / 优化 / 修复报错 / 加注释 / 重排格式
- 瞬时错误自动重试（429 / 5xx / 超时，指数退避）
- 错误信息人性化（状态码 → 可操作提示），原始响应可复制
- 只发送表名和列名，不发送表内数据

**收藏夹与配置**
- 收藏夹 + 虚拟组（跨库固定常用对象）
- 连接配置文件导入 / 导出（不含密码）

**交互与体验**
- 专注模式（`F11`）、选项面板（`Ctrl+,`）、Ribbon 式工具栏分组
- 同连接标签聚合、标签拖出成新窗口、标签按连接颜色着色
- 连接 URI 共享（`dbstudio://connect?...`，不含密码）
- 深色 / 浅色 / 跟随系统主题
- 全键盘可达：对话框焦点陷阱、对象树方向键导航、网格单元格选择

**命令列界面（CLI）**
- `query` / `exec` / `list-connections` / `list-databases` / `list-tables`
- 输出 `table`（CJK 对齐）/ `csv` / `tsv` / `json`
- 与 GUI 共用同一套连接配置和系统密钥库

### 安全

- 生产环境启用 CSP（`default-src 'self'`，仅放行本地资源与 Tauri IPC）
- 所有 SQL 生成走方言层，标识符与字面量统一转义
- 用户 / 角色 / 权限操作全部白名单校验
- 危险操作强制「预览 → 确认 → 执行」

### 已知限制

- 数据源 8 种（MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Redis / MongoDB / GaussDB）；缺 Oracle / Snowflake / 达梦
- 未实现 Navicat 的 PHP 脚本式 HTTP 隧道（安全考虑，改用标准代理）
- macOS / Linux 代码就绪但未在真机验证

---

## 版本历史

| 版本 | 日期 | 说明 |
|---|---|---|
| 0.5.1 | 2026-12-14 | 批量写入事务、同步计划校验、备份还原与取消修复 |
| 0.5.0 | 2026-12-02 | Redis 键浏览器、对象树筛选、会话认领、标签栏滚动条 |
| 0.4.0 | 2026-12-02 | 11 种数据源、PostgreSQL 服务端调试、真实库 CI、安全修复 |
| 0.3.0 | 2026-11-28 | 首个公开发布版本 |
