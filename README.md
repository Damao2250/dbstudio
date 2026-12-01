# DB Studio

[![CI](https://github.com/Damao2250/dbstudio/actions/workflows/ci.yml/badge.svg)](https://github.com/Damao2250/dbstudio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#)

对标 Navicat 17 的**开源跨平台**数据库 GUI 客户端。技术栈：**Tauri 2 + Rust + React 19 + TypeScript**。

当前版本 **v0.3.0**，约 **9.2 万行**代码（含测试），**1757 个前端测试 + 484 个 Rust 单元测试 + 118 个集成测试**全绿。

> **作者：Damao** · 邮箱：damao2250@gmail.com · GitHub：[@Damao2250](https://github.com/Damao2250) · 开源协议：MIT · 欢迎 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md)。

> **商标声明**：本项目与 PremiumSoft CyberTech Ltd. 无任何关联，未获得其授权或背书。
> "Navicat" 是 PremiumSoft 的注册商标。文中提及仅用于说明功能范围（nominative fair use），
> 本项目不包含、不复制、不反编译 Navicat 的任何代码、图标、位图或文案资源。

## 功能矩阵

### 连接与会话
- ✅ 多数据源：**MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Redis / MongoDB / GaussDB / Oracle / Snowflake / 达梦 DM**
- ✅ **SSH 隧道**：密码 / 私钥（含口令）认证，本地端口转发，纯 Rust 实现（`russh` + `ring`），不依赖系统 OpenSSH
- ✅ 新建 / 编辑 / 删除 / 测试连接，连接分组与颜色字段已预留
- ✅ 密码存**系统密钥库**（Windows Credential Manager / macOS Keychain / Linux Secret Service），元数据库只存标记
- ✅ 连接池化会话（`session_id -> Arc<dyn Connection>`）
- ✅ **SSL 五档模式**（对齐 PostgreSQL `sslmode` / Navicat）：`disable` / `prefer` / `require` / `verify-ca` / `verify-full`，支持自定义 CA 与双向 TLS 客户端证书，全走 rustls（不依赖系统 OpenSSL）
- ✅ 连接对话框四页签（常规 / SSL / SSH 隧道 / 高级），含字符集、连接超时、分组、颜色；支持 MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Redis / MongoDB / GaussDB / Oracle / Snowflake / 达梦 DM
- ✅ **连接兼容性**：MySQL 5.7 用 `CHANGE COLUMN`、PostgreSQL 9.x 用 `SERIAL`，按连接保存
- ✅ **三平台 CI**：Windows / macOS / Ubuntu 自动测试 + 原生构建
- ✅ 对象树键盘导航（↑↓←→ / Enter / Space / Home / End），扁平化渲染 + roving focus
- ✅ 数据网格：单元格拖选、列头拖拽换列序、多列排序（Ctrl+点击）、列宽/隐藏/顺序持久化
- ✅ **列头筛选（对齐 Navicat 17）**：漏斗下拉 → 排序 / 筛选器（等于·包含·开头是·大于·介于·为空…）/ **去重值列表勾选**（带搜索、全选、NULL 项）/ 自定义筛选；生效条件以 chips 展示，可单条移除或全部清除
- ✅ **高级筛选**：AND / OR 任意嵌套（最多 3 层），每层括号在 SQL 预览里可见，视觉层级与执行语义一致
- ✅ 深色 / 浅色 / 跟随系统三档主题，全部走 CSS 变量，无硬编码颜色
- ✅ **界面视觉对齐 Navicat 17**：Darcula 灰阶配色、图标在上文字在下的工具栏大按钮、圆角标签页（激活态顶部强调线）、对象树彩色类型图标、渐变表头 + 列类型名、独立行号列、分段状态栏
- ✅ CodeMirror 用自研 Darcula / Light 主题，不再是 One Dark（避免和整体配色割裂）
- ✅ 编辑连接时密码留空 = 保留原密码

### SQL 编辑器
- ✅ CodeMirror 6，按数据源自动切换方言高亮（MySQL / PostgreSQL / SQLite / SQL Server / Redis / MongoDB / GaussDB / Oracle / Snowflake / 达梦）
- ✅ `Ctrl+Enter` 执行全部或选中片段
- ✅ 多语句脚本执行（正确处理字符串内分号、`--`/`#`/`/* */` 注释、`DELIMITER $$` 存储过程体）
- ✅ 多结果集分 tab 展示
- ✅ 查询取消：MySQL `KILL QUERY`、PostgreSQL `CancelToken`、SQL Server `KILL`、SQLite `InterruptHandle`、MongoDB `killOp`、Redis `CLIENT UNBLOCK`、Snowflake `SYSTEM$CANCEL_ALL_QUERIES`、Oracle `ALTER SYSTEM CANCEL SQL`
- ✅ **调试器**：PostgreSQL / GaussDB 接 `pldbgapi` 真服务端断点（单步进入 / 跳过 / 继续 / 停止，调用栈 / 变量 / 源码）；MySQL / SQL Server 提供模拟调试；Oracle / 达梦 未接 `DBMS_DEBUG`
- ✅ 多标签页（查询 / 数据 / DDL / ER 各自独立）

### 结果网格
- ✅ 虚拟滚动（`@tanstack/react-virtual`），万级行 60fps
- ✅ 类型着色：NULL 灰斜体、数字右对齐蓝、BLOB 紫色显示长度
- ✅ 流式分页推送（后端游标 → `Channel` → 前端原地追加，避免 O(n²) 复制）
- ✅ 结果上限保护（默认 20 万行，超出标记截断）

### 数据浏览与编辑
- ✅ 双击表打开数据视图，分页（50~1000 行/页）+ 总数
- ✅ 点击表头排序（按方言正确引用标识符）
- ✅ WHERE 过滤条件输入
- ✅ **单元格双击编辑** → 生成 `UPDATE` 并执行（依赖主键，无主键时明确拒绝）
- ✅ 右键行删除、新增行弹窗
- ✅ **Redis 专用编辑器**：数据页「编辑键」按类型编辑 String / Hash / List / Set / ZSet，Stream 只读；保存保留 TTL
- ✅ **MongoDB 查询构建器**：Find / Aggregate / Count 可视化生成原生数据库命令
- ✅ **Redis 查询编辑器**：100+ 命令补全、命令模板、历史记录、结果网格
- ✅ 实时显示生成的 SQL

### 表设计器
- ✅ 新建表 / 修改表：字段（名/类型/非空/主键/自增/默认值/注释）、索引
- ✅ **预览 SQL → 确认后执行**（不直接改库）
- ✅ 方言级 ALTER 生成：MySQL `MODIFY COLUMN`、PG 逐条 `ALTER COLUMN`、SQLite 仅支持 ADD/DROP/RENAME 并给出提示

### 对象树
- ✅ 库 → 表/视图 → 列（主键 🔑 标记、类型、行数）
- ✅ 懒加载 + 缓存
- ✅ 右键菜单：打开数据 / 设计表 / 查看 DDL / 生成 SELECT / 复制表名 / 清空表 / 删除表
- ✅ 右键库名查看 ER 图

### 数据传输
- ✅ 源 → 目标跨库传输（可跨连接），支持表或自定义 SQL 作为源
- ✅ 列映射（按同名自动匹配，可手动改/跳过）
- ✅ 三种写入模式：追加 / 清空后追加 / 忽略主键冲突（方言各自实现）
- ✅ 流式读取 + 批量 INSERT（默认 500 行/批），进度实时回传，可取消
- ✅ 源数据样例预览

### 结构同步
- ✅ 比较两个库（可跨连接）的表结构：表 / 列 / 索引 / 外键
- ✅ 差异可视化：新建 / 修改 / 删除 / 一致，可展开看每列变更
- ✅ **只生成脚本不执行**，脚本按依赖排序（建表 → 改表 → 加外键 → 删表）
- ✅ 执行前二次确认（危险操作红色按钮 + 备份提示）
- ✅ 跨库类型差异告警；`drop_extra_tables` 默认关闭

### 执行计划
- ✅ MySQL `EXPLAIN FORMAT=JSON` / PG `EXPLAIN (FORMAT JSON)` / SQLite `EXPLAIN QUERY PLAN` 统一解析
- ✅ 层级树 + 成本条 + 行数，全表扫描 / filesort / 临时表自动告警
- ✅ 原始输出可展开查看

### 交互细节（对标桌面软件习惯）
- ✅ **所有对话框**：`Esc` 关闭、自动聚焦首个输入框、`Tab` 焦点陷阱、关闭后焦点还原
- ✅ **数据网格单元格选择**：点击定位光标、`Shift` 扩选、方向键 / `Home` / `End` / `PageUp` 导航、`Ctrl+C` 复制选区、`Enter`/`F2` 编辑、行号点击选中整行
- ✅ **标签栏**：中键关闭、右键菜单（关闭 / 其他 / 右侧 / 全部）、`Ctrl+Tab` 切换、`Ctrl+1..9` 跳转、拖拽排序、双击空白新建、`Ctrl+Shift+T` 重开
- ✅ **菜单栏**：`Alt+F/V/T/H` 助记符（显示为 `文件(F)`）
- ✅ **对象树**：全部展开 / 折叠
- ✅ **状态栏**：实时显示选中行数
- ✅ **加载反馈**：查询 / 数据页顶部进度条
- ✅ **网格缩放**：`Ctrl+滚轮` 调字号，`Ctrl+0` 重置，按标签持久化
- ✅ **快捷键参考**：`F1` 或 帮助 → 键盘快捷键
- ✅ **专注模式**：`F11` 隐藏侧栏 / 信息窗格 / 标签栏 / 状态栏，只留工作区（右上角悬浮按钮退出）
- ✅ **工具 → 选项**：`Ctrl+,` 打开，左侧分类树 + 右侧面板，常规 / 编辑器 / 数据网格 / 外观四类，支持「应用 / 确定 / 取消 / 恢复默认值」
- ✅ **Ribbon 式工具栏分组**：按钮在上、组名在下（执行 / 结果 / 编辑 · 记录 / 输出 / 视图），分组间竖线分隔
- ✅ **标签页按连接颜色着色**：色点 + 激活态顶部强调线跟随连接颜色
- ✅ **状态栏补全**：上次操作耗时（`ms`）+ 客户端编码（连接字符集）
- ✅ **同连接标签聚合**：新标签插在同连接最后一个标签后面，切库不用在标签栏里来回找
- ✅ **标签拖出成新窗口**：把查询标签拖到标签栏外即开新窗口，SQL 一起带过去
- ✅ **连接 URI 共享**：`dbstudio://connect?kind=mysql&host=…`，文件菜单可复制 / 从剪贴板导入，**永不包含密码**
- ✅ **对话框分组框**：连接对话框按「常规 / 服务器 / 显示」分组（Navicat Group Box 风格）
- ✅ **记住上次选项**：导出格式、备份选项等跨会话记忆，路径与密码不记
- ✅ **对象树显示存储引擎**：MySQL `InnoDB` / PG `heap` / SQLite `sqlite`，注释进悬停提示

### 用户与权限
- ✅ 用户列表（MySQL `mysql.user` / PG `pg_roles`），标记 SUPER / NOLOGIN
- ✅ 新建用户、删除、改密码
- ✅ 查看 `SHOW GRANTS` 原文，按作用域授权 / 回收
- ✅ 用户名、作用域、权限关键字全部白名单校验，杜绝注入

### 数据同步（行级）
- ✅ 按主键比对两张表，算出 新增 / 更新 / 删除 / 未变
- ✅ 差异样例：`id=2 sales: 888.00 → 980.00`
- ✅ 支持跨连接、跨库、跨表
- ✅ **删除默认关闭**，避免误删目标端数据
- ✅ DECIMAL 按原文比较，`100.00 ≠ 100`

### 报表 / 图表
- ✅ 柱状图 / 折线图 / 面积图 / 饼图，纯 SVG 无图表库
- ✅ X 轴 / Y 轴 / 聚合方式（求和 / 平均 / 计数 / 最小 / 最大）可切换
- ✅ 导出 SVG，可贴进文档
- ✅ 23 个前端单测覆盖数据整形与刻度算法

### 可视化查询生成器
- ✅ 勾选表 → 勾选列 → 配连接 → 加条件 / 排序 / LIMIT
- ✅ 实时 SQL 预览，一键开成查询标签
- ✅ 自动推断外键连接（`orders.user_id → users.id`）
- ✅ 28 个前端单测覆盖 SQL 生成

### 插件 · 自定义数据源
- ✅ 用外部命令接入任意 CLI 数据库（ClickHouse / DuckDB / Redis / MongoDB …）
- ✅ 命令模板 `{sql}` 占位符，或 SQL 走 stdin
- ✅ 输出支持 JSON（含 NDJSON）与 CSV，自动推断列类型
- ✅ 命令不经过 shell，引号内空格安全；超时可配
- ✅ 内置 ClickHouse / DuckDB / SQLite CLI / Redis 模板

### 导入向导
- ✅ CSV（引号 / 字段内换行 / `""` 转义 / CRLF / 自定义分隔符）、JSON 数组、**Excel（xlsx / xls / ods）**
- ✅ Excel 多工作表选择，日期序列号自动转可读时间
- ✅ 列映射：源列 → 目标列，可跳过列，同名自动匹配
- ✅ 前 50 行预览 + 总行数
- ✅ 空串视为 NULL、导入前清空表、分批多值 INSERT、进度条
- ✅ 按目标列类型决定是否加引号（数值列不加引号，DECIMAL 保留精度）

### 编辑器增强（续）
- ✅ **查找 / 替换**：Ctrl+F，CodeMirror 原生搜索面板
- ✅ **SQL 格式化**：Ctrl+Shift+F，自研格式化器（15 个单元测试，幂等、不丢字符）

### 数据网格增强
- ✅ **列显示 / 隐藏**：列头右键菜单，带类型提示
- ✅ **列宽持久化**：按 `库.表` 存 localStorage，切标签不丢
- ✅ **单元格查看器**：双击查看完整文本 / JSON，可切换自动换行
- ✅ 复制（TSV / INSERT / CSV）只复制可见列

### 对象树
- ✅ 分组：表 / 视图 / 函数 / 存储过程 / 触发器 / 事件 / 序列 / 索引
- ✅ 非表对象双击查看定义（`SHOW CREATE FUNCTION/PROCEDURE/TRIGGER`、`pg_get_functiondef`、`sqlite_master`）
- ✅ 按类型删除（`DROP FUNCTION/PROCEDURE/TRIGGER/...`）

### 服务器监控
- ✅ 进程列表（MySQL `PROCESSLIST` / PG `pg_stat_activity`），可终止会话
- ✅ 状态指标（`SHOW GLOBAL STATUS` / `pg_stat_database`）
- ✅ 配置变量（`SHOW GLOBAL VARIABLES` / `pg_settings`）
- ✅ 每 3 秒自动刷新、关键字过滤
- ✅ 会话 ID 先做数字校验再拼 SQL，杜绝注入

### 命令监控
- ✅ 实时记录用户主动执行的 SQL：时间 / 连接 / 耗时 / 行数 / 影响行数 / 成功失败
- ✅ 内存环形缓冲 500 条，不落盘；长期历史仍走查询历史
- ✅ 每秒自动刷新、按 SQL / 连接 / 错误过滤
- ✅ 一键复制 SQL、在新查询标签中重跑
- ✅ 不记录内部元数据查询，避免监控被刷屏

### 连接管理
- ✅ 连接分组（可折叠，按名称排序，未分组排最后）
- ✅ 连接颜色标记（8 色预设，侧边栏圆点显示）

### 数据字典导出
- ✅ **5 步向导**：选库 → 选对象（可排序）→ 选模板 → 布局设置 → 预览导出
- ✅ 模板：标准 / 精简 / 详细；布局开关：目录 / 视图 / 索引 / 外键 / 行数
- ✅ HTML（自带样式、目录、可打印）与 Markdown 两种格式
- ✅ 内容：表注释、列（类型 / 可空 / 默认值 / 键 / 说明）、索引、外键
- ✅ HTML 输出做转义，注释里的 `<script>` 不会被执行

### 备份 / 还原
- ✅ **原生协议实现**，不依赖 `mysqldump` / `pg_dump`，三平台行为一致
- ✅ 备份：表结构 + 数据 → 标准 SQL 文件，可选 gzip，按表勾选
- ✅ 还原：流式切分语句（正确处理 `DELIMITER`、字符串内分号），出错可继续
- ✅ BLOB 以完整十六进制导出（不是 48 字节预览）

### 计划任务
- ✅ 自研 5 段 cron 解析（`*` / `n` / `a-b` / `*/n` / `a,b`），带单元测试
- ✅ 后台调度器每 20 秒扫描，独立建连执行，不依赖 UI 是否打开
- ✅ 动作：定时备份（支持 `{name}` `{date}` `{time}` 占位符）、定时执行 SQL
- ✅ 立即执行 / 启用停用 / 上次运行状态与消息

### 编辑器增强
- ✅ **SQL 自动补全接 schema**：表名、列名、关键字补全（按当前库一次性快照）
- ✅ **主题切换**：深色 / 浅色 / 跟随系统，编辑器同步切换
- ✅ **多窗口**：文件 → 新建窗口

### 数据模型器
- ✅ 5 种模型：概念 / 逻辑 / 物理（关系型 / 维度 / 数据仓库）
- ✅ 逆向工程：从数据库生成模型，自动推断外键关系
- ✅ 自动布局：按外键依赖拓扑分层
- ✅ **模型比较**：表 / 列 / 关系 diff，带新增 / 删除 / 修改 / 一致标记
- ✅ **模型转换**：概念 / 逻辑 / 物理互相转换，缺失类型自动补默认类型
- ✅ **正向工程**：导出 MySQL / PostgreSQL / SQLite 的 CREATE TABLE / ALTER TABLE 脚本

### BI 工作区
- ✅ 仪表板 + 12 列栅格 + 4 套配色
- ✅ **22 种图表**：柱状 / 堆叠柱 / 条形 / 折线 / 面积 / 饼图 / 环形 / 散点 / 雷达 / 漏斗 / 仪表盘 / 表格 / 指标卡 / 文本 / 瀑布 / 飓风 / 组合 / 热图 / 树状 / 数据透视表 / 图片 / 形状
- ✅ 图表数据源 SQL、聚合、筛选、排序、范围、值操作
- ✅ 自动排布、卡片缩放、刷新策略

### AI 助手
- ✅ **三类后端**：OpenAI 兼容（含 DeepSeek / Moonshot / 智谱 / 通义 / SiliconFlow）、Anthropic、Ollama（本地）
- ✅ **API Key 存系统密钥库**，元数据库里只有标记，和连接密码同一套机制
- ✅ 快捷动作：解释 SQL / 优化 / 修复报错 / 加注释 / 重排格式，自动带上当前 SQL + 报错 + 库结构
- ✅ 回复里的 SQL 一键写回编辑器；显示模型、耗时、token 用量
- ✅ **只发表名和列名，不发表里的数据**；提示词按方言定制，避免 MySQL 语法用在 PG 上
- ✅ 端到端测试：进程内起假 HTTP 服务，验证 OpenAI / Anthropic / Ollama 三条链路 + 错误体透传

### 代理（SOCKS5 / HTTP CONNECT）
- ✅ 连接对话框「高级」页可配代理，走**本地端口转发**（`127.0.0.1:<临时端口>` → 代理 → 目标库），驱动层零改动
- ✅ SOCKS5（RFC 1928，含用户名密码 RFC 1929）/ HTTP CONNECT（RFC 7231，含 Basic 认证）
- ✅ 代理密码同样进系统密钥库；与 SSH 隧道互斥（同时启用直接报错，不给"看起来连上了"的假象）
- ⚠️ **有意不实现 Navicat 的 PHP 脚本隧道**：那等于在 Web 服务器上开一个执行任意 SQL 的公开接口，脚本地址泄露即整库沦陷。标准代理能穿过只放行 HTTP 出口的网络，且不需要在服务器上部署任何东西

### 命令列界面（CLI）
- ✅ **同一个可执行文件**：`main.rs` 先判断是不是 CLI 调用，是就直接跑完退出，不启动窗口
- ✅ **复用同一套连接**：读 GUI 建的元数据库 + 系统密钥库，CLI 里能用的连接就是 GUI 里配好的
- ✅ 6 个命令：`query` / `exec` / `list-connections` / `list-databases` / `list-tables` / `help`
- ✅ 4 种输出：对齐表格（CJK 宽度正确）/ CSV（RFC 4180）/ TSV / JSON（保留数字类型）
- ✅ `--file` 读 SQL 文件、`--out` 写文件、`--max-rows` 限行、`--db` 覆盖默认库
- ✅ 未知选项直接报错（`--formt` 这种拼写错误不会被静默吞掉）
- ✅ Windows release 版是 `windows_subsystem = "windows"`，CLI 模式自动 `AttachConsole` 挂回父进程控制台

```bash
dbstudio list-connections
dbstudio query --conn 本地MySQL --sql "SELECT * FROM users LIMIT 10"
dbstudio query --conn 本地MySQL --db shop --sql "SELECT 1" --format json
dbstudio exec  --conn 本地MySQL --file migrate.sql
dbstudio list-tables --conn 演示SQLite --db main
```

### 追踪日志
- ✅ 按天滚动日志文件（应用数据目录），同时输出到 stderr
- ✅ 帮助 → 追踪日志：查看最后 2000 行、刷新、复制、打开日志目录
- ✅ 工具 → 选项 → 文件位置：日志目录与追踪日志入口

### 其他
- ✅ **ER 图**：外键依赖拓扑分层 + 贝塞尔连线，双击节点打开数据
- ✅ **DDL 查看**（MySQL `SHOW CREATE TABLE`，PG 按元数据重建，SQLite `sqlite_master`）
- ✅ **导出**：CSV / JSON / SQL INSERT / Markdown（系统保存对话框）
- ✅ **查询历史**：落 SQLite，可搜索、点击回填到新标签页
- ✅ 统一错误提示与状态栏

## UI（对标 Navicat 17）

| 元素 | 实现 |
|---|---|
| 菜单栏 | 文件 / 查看 / 工具 / 帮助（含图标、快捷键提示） |
| 标题栏 | 产品名 + **面包屑**（连接 / 库 / 表）+ 连接状态徽标 |
| 全局工具栏 | 连接 / 查询 / 对象 / 迁移 / 工具 / 视图 六组，图标在上文字在下 |
| 侧边栏 | **连接 / 收藏 tab** + 连接搜索 + 对象树 + **类型筛选 chips** + 表数量 |
| 标签栏 | 多标签，图标区分查询/数据/DDL/ER，**未保存脏标记**，hover 显示关闭 |
| 工具栏 | 图标+文字按钮，不换行；分组分隔线 |
| 结果网格 | 表头两行（列名 / 类型）、行高 26px、交替行色、**列宽按内容自适应 + 可拖拽调整**（双击复位） |
| 状态栏 | 连接名 · 版本 · 库/表 · 操作结果 · 行数 · 标签数（分段图标） |
| 配色 | 设计 token 驱动；深色 Darcula + 浅色主题，默认跟随系统 |
| 快捷键 | Ctrl+T 新建查询 / Ctrl+N 新建连接 / Ctrl+W 关标签 / Ctrl+Enter 执行 / F5 刷新 |
| 列头筛选行 | 每列一个输入框，支持 `abc`（模糊）/ `>100` / `<=9` / `!=x` / `NULL` / `!NULL` |
| 记录导航条 | 底部 `\|◀ ◀ [页码] / 总页 ▶ ▶\|` + 记录区间 + 主键提示 |
| 多选与复制 | 单击选中 / Shift 范围选 / Ctrl 加选 / Ctrl+A 全选；右键复制为 TSV / INSERT / CSV |
| 分隔条 | 侧边栏宽度、编辑器与结果区高度均可拖拽调整 |
| 图标系统 | 自研 16×16 SVG 图标集（`Icon.tsx`），无 emoji 依赖 |
| 只读保护 | 系统库（information_schema / performance_schema / mysql / sys）自动只读；无主键表禁止编辑；值未变化不发 UPDATE |

> UI 设计 token、组件约定与验收清单见 [docs/UI-GUIDELINES.md](docs/UI-GUIDELINES.md)。

## 目录结构

```
dbstudio/
├── src/                          # 前端（React + TS）
│   ├── components/
│   │   ├── Sidebar.tsx           # 连接列表 + 对象树 + 右键菜单
│   │   ├── TabBar.tsx            # 多标签
│   │   ├── QueryView.tsx         # 编辑器 + 结果
│   │   ├── DataView.tsx          # 数据浏览/编辑/分页/过滤
│   │   ├── DdlView.tsx / ErView.tsx
│   │   ├── TableDesigner.tsx     # 表设计器（预览 SQL）
│   │   ├── ExportDialog.tsx / HistoryPanel.tsx
│   │   ├── ResultGrid.tsx        # 虚拟滚动网格（可编辑）
│   │   └── SqlEditor.tsx         # CodeMirror 6
│   ├── lib/{api,types}.ts        # invoke 封装 + 类型
│   └── store/app.ts              # zustand（tab / 会话 / 数据）
└── src-tauri/                    # 后端（Rust）
    ├── src/
    │   ├── driver/
    │   │   ├── mod.rs            # Driver / Connection / PageSink 抽象
    │   │   ├── dialect.rs        # 方言层：DDL/DML/分页/字面量生成
    │   │   ├── mysql.rs          # mysql_async
    │   │   ├── postgres.rs       # tokio-postgres（含 NUMERIC 二进制解码）
    │   │   ├── sqlite.rs         # rusqlite（spawn_blocking 桥接）
    │   │   └── sql_split.rs      # SQL 切分器
    │   ├── session.rs / store.rs / crypto.rs / export.rs
    │   └── commands.rs           # 143 个 Tauri 命令
    ├── tests/                    # 集成测试（真实 MySQL / PostgreSQL / SQL Server / Redis / MongoDB / Oracle / Snowflake / 达梦 / SQLite）
    └── examples/seed.rs          # 预置示例连接
```

## 跨平台支持

| 平台 | 状态 | 凭据存储 | TLS |
|---|---|---|---|
| Windows 10/11 | ✅ 已验证 | Credential Manager | rustls（纯 Rust） |
| macOS 12+ | ✅ 代码就绪，CI 已配置，待真机验收 | Keychain | rustls |
| Linux (X11/Wayland) | ✅ 代码就绪，CI 已配置，待真机验收 | Secret Service（GNOME Keyring / KWallet） | rustls |

**跨平台设计要点**

- **TLS 全用 rustls**：不依赖系统 OpenSSL，三平台行为一致
- **凭据存系统密钥库**：SQLite 里只存 `keyring:v1` 标记，密文在 OS 密钥库，元数据库被拷走也拿不到密码
- **无原生弹窗**：`confirm()`/`alert()` 全部替换为自研对话框（Linux WebKitGTK 上原生弹窗行为不一致）
- **剪贴板走插件**：`tauri-plugin-clipboard-manager`（Linux 上 `navigator.clipboard` 不可靠）
- **字体平台无关**：`--font-ui` / `--font-mono` 变量，自动适配 PingFang / Segoe UI / Noto Sans CJK
- **滚动条**：macOS 交还系统 overlay 滚动条，其他平台自定义
- **窗口状态持久化 + 单实例**：`tauri-plugin-window-state` / `single-instance`

## 稳定性

崩溃防护分三层：

| 层 | 机制 |
|---|---|
| 编译期 | `tsc --noEmit` + ESLint `react-hooks/rules-of-hooks`（hook 写在条件返回之后会直接报错） |
| 测试期 | `dialogs.smoke.test.tsx` 把 14 个对话框逐个从「关闭」切到「打开」再切回，反复 3 次，任何 hook 数量变化都会失败 |
| 运行期 | `ErrorBoundary` 分三层包裹（应用 / 侧栏 / 每个标签页 / 每个对话框），单个组件崩溃只影响自己那块，不会白屏 |

另外：
- 关闭窗口时若有未保存的 SQL 会先确认，不会静默丢内容
- `unhandledrejection` 兜底打到控制台

```bash
npm run check   # tsc + eslint + vitest 一条命令跑完
```

### 自动化回归覆盖

| 层 | 内容 | 数量 |
|---|---|---|
| 前端 | 纯函数、组件、store、IPC 契约、对话框 / 视图冒烟 | **1757** |
| Rust 单元 | SQL 切分、方言、格式化、导入、字典、权限、同步、插件、cron、Proptest | **484** |
| Rust 集成 | 真实库端到端、SSL、SSH、备份、传输、取消、调试、默认值往返 | **118** |

> 真实库测试在服务不可达时自动跳过；设置 `DBSTUDIO_REQUIRE_LIVE=1` 后，关键测试连不上会直接失败。

**关键回归测试**（都是真实踩过的坑）：
- `dialogs.smoke.test.tsx` — hook 顺序违规导致白屏
- `views.smoke.test.tsx` — 视图渲染崩溃、行号列 Ctrl 多选、分页边界
- `app.regression.test.ts` — 数据加载竞态、`setColumnFilter(null)` 清不掉
- `ipc.contract.test.ts` — 前后端字段名漂移
- `default_roundtrip_live.rs` — 字符串默认值往返（`DEFAULT hello` 语法错误）
- `filter_live.rs` — `ESCAPE` 方言差异、`%` 通配符注入

## 参与贡献

| 文档 | 内容 |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发环境、代码约定、提交规范 |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | 行为准则 |
| [SECURITY.md](SECURITY.md) | 漏洞报告流程与安全边界说明 |
| [CHANGELOG.md](CHANGELOG.md) | 版本更新日志 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 路线图 |
| [docs/NAVICAT-GAP.md](docs/NAVICAT-GAP.md) | 与 Navicat 17 的功能差距清单 |
| [docs/NAVICAT-17-CHECKLIST.md](docs/NAVICAT-17-CHECKLIST.md) | 基于官方 371 页手册的 24 章逐项对标清单 |

## 开发

### 通用

```bash
npm install
npm run tauri dev      # 开发（热更新）
npm run tauri build    # 生产构建
cd src-tauri && cargo test   # 484 个单测 + 118 个集成测试
cargo run --example seed     # 预置「本地 MySQL」+「演示 SQLite」连接
cd ..

# 可选：启动真实库测试环境
docker compose -f docker-compose.test.yml up -d
DBSTUDIO_REQUIRE_LIVE=1 cargo test --manifest-path src-tauri/Cargo.toml --tests
```

### 平台依赖

| 平台 | 额外依赖 |
|---|---|
| Windows | MSVC Build Tools + WebView2 Runtime（**用 `npm run dev:win` 启动**，见 [CONTRIBUTING](CONTRIBUTING.md#各平台额外依赖)） |
| macOS | `xcode-select --install` |
| Linux | `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf` |

## 架构约定

1. **驱动可插拔**：新增数据源 = 实现 `Driver` + `Connection` + `Dialect`，在 `driver_for()` 注册。业务层零数据库特定代码。
2. **SQL 生成只走 Dialect**：DDL、行编辑、分页、字面量转义全部由方言层产出。
3. **结果流式**：后端游标逐页 `Channel::send`，前端原地追加 + `version` 触发重渲染。
4. **凭据不明文落盘**：`crypto::seal/open` 统一走系统密钥库（Windows DPAPI 仅用于旧数据迁移）。
5. **危险操作先预览**：表设计器强制「预览 SQL → 确认 → 执行」。

## 测试覆盖

| 测试 | 内容 |
|---|---|
| `npm run check` | TypeScript + ESLint + Vitest，1757 个前端测试 |
| `cargo test --lib` | 484 个 Rust 单元测试，含 Proptest 解析器模糊测试 |
| `cargo test --tests` | 118 个集成测试，覆盖真实库、SSL、SSH、备份、传输、取消、调试 |
| `ipc.contract.test.ts` | 前后端命令 / 参数名自动对账，防止字段漂移 |
| `proptest-regressions/` | 保存模糊测试发现过的失败输入，回归时自动重跑 |

真实库测试默认在服务不可达时跳过；CI / 本地可用 `DBSTUDIO_REQUIRE_LIVE=1` 强制失败。
完整审计记录见 [docs/FULL-REVIEW.md](docs/FULL-REVIEW.md)。

## 作者

**Damao** —— 项目发起人与主要维护者。

- 邮箱：damao2250@gmail.com
- GitHub：[@Damao2250](https://github.com/Damao2250)
- 问题反馈 / 功能建议：提 Issue
- 代码贡献：见 [CONTRIBUTING.md](CONTRIBUTING.md)

## 路线图

见 [docs/ROADMAP.md](docs/ROADMAP.md)。近期：

- [x] **Phase A 跨平台地基**：rustls TLS / 系统密钥库 / 自研对话框 / 剪贴板插件 / 窗口状态 / 单实例 / 三平台 CI
- [x] **Phase B 差异化功能**：~~SSH 隧道~~ ✅ → ~~数据传输~~ ✅ → ~~结构同步~~ ✅
- [x] **Phase C 生产力**：~~执行计划~~ ✅ / ~~自动补全~~ ✅ / ~~多窗口+主题~~ ✅ / ~~备份还原~~ ✅ / ~~计划任务~~ ✅
- [x] **Phase D 扩展**：~~Redis~~ ✅ / ~~MongoDB~~ ✅ / ~~Oracle~~ ✅ / ~~Snowflake~~ ✅ / ~~达梦~~ ✅ / ~~插件系统~~ ✅
