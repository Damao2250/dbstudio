# Navicat 17 对标清单（基于官方用户手册）

> 来源：`C:\Program Files\PremiumSoft\Navicat Premium 17\navicat.pdf`（371 页，24 章）。
>
> 本清单只做**功能与交互对标**，不复制 Navicat 的代码、图标、位图或专有文案。
>
> 图例：✅ 已对齐　🟡 部分对齐　❌ 缺失　⛔ 明确不做

---

## 一、总体完成度

| 维度 | 状态 | 说明 |
|---|---|---|
| 日常数据库管理（连接 → 数据 → 结构 → 迁移） | ✅ ~94% | MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Redis / MongoDB / GaussDB 主流程完整 |
| 专业功能（建模 / BI / 数据生成 / 剖析 / AI / 调试） | 🟡 ~75% | PostgreSQL 已接 pldbgapi 真服务端断点（单步 / 继续 / 停止）；MySQL / SQL Server / Oracle / 达梦 仍为参数化调用 + 事务回滚模拟 |
| 界面 | 🟡 ~85% | 已完成一轮 UI 系统化重构，仍需三平台真机验收 |
| 数据源 | ✅ | 11 / 11 种 |

---

## 二、24 章逐章对照

| 章 | 标题 | 状态 | 当前情况 / 差距 |
|---|---|---|---|
| 1 | 简介 | ✅ | 关于、需求、安装、许可协议不涉及产品功能 |
| 2 | 用户界面 | 🟡 | 主窗口、导航窗格、对象窗格、信息窗格齐全；三平台真机验收待做 |
| 3 | 协同合作 | ⛔ | Navicat Cloud / On-Prem / 推送同步 / 项目 / 成员：需要服务端，明确不做 |
| 4 | 连接 | 🟡 | 11 种数据源（含 SQL Server / Redis / MongoDB / GaussDB / Oracle / Snowflake / 达梦）、SSL 五档、SSH、SOCKS5/HTTP CONNECT、URI、配置文件导入导出、Redis 哨兵、旧版语法兼容已对齐；缺 HTTP 隧道（明确不做） |
| 5 | 服务器对象 | ✅ | MySQL / PG / SQLite / SQL Server / Redis / MongoDB / GaussDB / Oracle / Snowflake / 达梦 对象树、DDL、维护对象；表空间 / 包 / 类型 / 扩展 / 回收站已覆盖 |
| 6 | 数据编辑器 | 🟡 | RDBMS（含 SQL Server / GaussDB）网格 / 表单 / 筛选 / 排序 / 编辑齐全；Redis 键可按类型浏览；MongoDB 文档支持网格 / JSON / 可折叠字段树；缺 Redis 专用数据编辑器 |
| 7 | 数据分析 | ✅ | 空值率、唯一值、分布直方图、质量评分 |
| 8 | 查询 | 🟡 | RDBMS（含 SQL Server / GaussDB 执行计划）编辑器、查询创建工具、参数、解释、代码段、AI 已对齐；Redis 支持逐行命令查询；MongoDB 支持 find / aggregate / 数据库命令；缺可视化查询 / 聚合创建工具 |
| 9 | AI 助手 | ✅ | OpenAI 兼容 / Anthropic / Ollama、快捷动作、错误重试 |
| 10 | 模型 | ✅ | 5 种模型、逆向工程、自动布局、模型比较、模型转换、正向工程（导出 SQL）、模型内建视图 / 函数 / 集合、模型内数据字典 |
| 11 | 调试器 | 🟡 | PostgreSQL / GaussDB 已接 `pldbgapi` 真服务端调试（单步进入 / 跳过 / 继续 / 停止，调用栈 / 变量 / 源码，需安装 pldebugger）；MySQL / SQL Server 为模拟调试；Oracle / 达梦未接 `DBMS_DEBUG` |
| 12 | Pub/Sub | ✅ | Redis 订阅 / 退订 / 发布 / 实时消息列表，独立连接不占用查询会话 |
| 13 | 聚合管道 | 🟡 | 支持 `db.<集合>.aggregate([...])` 与原生命令；缺可视化管道编辑器 |
| 14 | 数据迁移工具 | ✅ | 导入 / 导出 / 传输 / 数据同步 / 结构同步 / 运行 SQL 文件；MongoDB JSON 导入 / 导出 |
| 15 | 数据生成 | ✅ | 44 种生成器，确定性种子 |
| 16 | 数据字典 | ✅ | 5 步向导（选库 → 选对象 → 选模板 → 布局 → 预览导出）+ HTML / Markdown + 模板 + 目录 / 索引 / 外键 / 行数开关 |
| 17 | BI | ✅ | 工作区、仪表板、22 种卡片（含瀑布 / 飓风 / 组合 / 热图 / 树状 / 透视表 / 图片 / 形状）、日期格式、图例 / 网格开关、多页面、HTML 导出、打印、交互控件（文本 / 数字 / 日期 / 下拉，SQL `:name` 占位符） |
| 18 | 自动运行 | ✅ | 自研 5 段 cron，后台调度，备份 / SQL 任务 |
| 19 | 备份和还原 | ✅ | MySQL / PostgreSQL / SQLite / MariaDB / SQL Server / GaussDB / Oracle / Snowflake / 达梦 逻辑 SQL 备份还原；SQL Server 原生 `.bak`；Oracle 数据泵（DBMS_DATAPUMP）；Redis 命令脚本；MongoDB 结构脚本 + MongoDump / MongoRestore BSON 归档 |
| 20 | 服务器安全性 | ✅ | MySQL / MariaDB / PostgreSQL / GaussDB / SQL Server / Redis ACL / MongoDB / Oracle / Snowflake / 达梦 用户、角色、授权 |
| 21 | 其他高级工具 | ✅ | 服务器监控、模式分析、命令监控、虚拟组、连接颜色、库内查找、命令列、专注模式、URI、收藏夹、深色主题、搜索筛选 |
| 22 | 配置 | ✅ | 常规 / 编辑器 / 数据网格 / 外观 / 标签页 / 代码补全 / 记录 / 连接性 / 环境 / 高级 / 文件位置；AI 配置在 AI 对话框内 |
| 23 | 快捷键 | ✅ | 已核对并补齐 Ctrl+Q / Ctrl+R / Ctrl+Shift+W / Ctrl+Shift+S / Ctrl+I；修复 Ctrl+Shift+F 与库内查找冲突 |
| 24 | 追踪日志 | ✅ | 按天滚动日志文件 + 查看器 + 打开目录 + 复制 |

---

## 三、P0 差距（影响“能不能完全替代”）

| # | 功能 | 章节 | 状态 | 说明 | 工作量 |
|---|---|---|---|---|---|
| 1 | ~~**SQL Server 驱动**~~ | 4/5/6/8/19/20 | ✅ | 已实现：tiberius 驱动、方言、对象树、DDL、执行计划、逻辑备份还原、用户 / 角色、集成测试 | — |
| 2 | ~~**Oracle 驱动**~~ | 4/5/6/8/19/20 | ✅ | 已实现：纯 Rust `oracle-rs`（无需 Instant Client）、方言、对象树、列 / 索引 / 外键 / DDL、执行计划、逻辑备份、数据泵、用户 / 角色 / 授权、集成测试 | — |
| 3 | ~~**MongoDB 驱动**~~ | 4/5/6/8/12/13/14/19/20 | ✅ | 驱动 / 集合树 / 文档浏览 / JSON / 字段树 / find / aggregate / 数据库命令 / 结构脚本 / JSON 导入导出 / MongoDump / MongoRestore 已完成 | — |
| 4 | ~~**Redis 驱动**~~ | 4/5/6/8/12/19/20 | ✅ | 驱动 / 键树 / 命令查询 / Pub/Sub / ACL 用户 / 哨兵 / 逻辑备份已完成 | — |
| 5 | ~~**模型比较 / 转换 / 正向工程**~~ | 10 | ✅ | 已实现：模型 diff、概念/逻辑/物理转换、导出 SQL | — |
| 6 | ~~**BI 图表补齐**~~ | 17 | ✅ | 已补齐瀑布 / 飓风 / 组合 / 热图 / 树状 / 透视表 / 图片 / 形状 / 日期格式 / 图例 / 打印 / 多页面 / HTML 导出 / 交互控件 | — |
| 7 | ~~**备份还原补齐**~~ | 19 | ✅ | Oracle 数据泵已完成 | — |
| 8 | ~~**服务器安全性补齐**~~ | 20 | ✅ | Oracle / Snowflake 用户与角色已完成 | — |
| 9 | ~~**配置项补齐**~~ | 22 | ✅ | 标签页、代码补全、记录、自动恢复、连接性、环境、高级已补齐 | — |
| 10 | ~~**追踪日志**~~ | 24 | ✅ | 日志文件 + 查看器 + 打开目录 + 复制 | — |

---

## 四、P1 差距（影响专业度）

| # | 功能 | 章节 | 说明 |
|---|---|---|---|
| 1 | ~~连接兼容性设置~~ | 4 | ✅ 连接高级页可启用旧版语法：MySQL 5.7 `CHANGE COLUMN`、PostgreSQL 9.x `SERIAL` |
| 2 | ~~哨兵 / 哨兵 SSL~~ | 4 | ✅ 支持 `sentinel://h1:26379,h2:26379/master` |
| 3 | HTTP 隧道 | 4 | ⛔ 明确不做：等价于在 Web 服务器上开放任意 SQL 执行接口 |
| 4 | ~~表空间 / 包 / 类型 / 扩展 / 回收站~~ | 5 | ✅ Oracle / 达梦 表空间 / 包 / 类型 / 回收站、PG 扩展 / 类型 / 表空间、MySQL 表空间已补 |
| 5 | ~~MongoDB 树视图 / JSON 视图~~ | 6 | ✅ 已实现 JSON + 可折叠字段树 |
| 6 | ~~Redis 数据编辑器~~ | 6 | ✅ 已实现 String / Hash / List / Set / ZSet 编辑，Stream 只读；保存保留 TTL |
| 7 | ~~MongoDB 查询 / 聚合创建工具~~ | 8/13 | ✅ 已实现 Find / Aggregate / Count 可视化构建器，生成原生数据库命令 |
| 8 | ~~Redis 查询编辑器~~ | 8 | ✅ 已支持逐行命令、命令补全、命令模板、历史记录、结果网格 |
| 9 | ~~真正的行级调试器（PostgreSQL）~~ | 11 | ✅ 已接 `pldbgapi`：`pldbg_create_listener` / `pldbg_set_global_breakpoint` / `pldbg_wait_for_target` / `pldbg_step_into` / `pldbg_step_over` / `pldbg_continue` / `pldbg_get_stack` / `pldbg_get_variables` / `pldbg_get_source` / `pldbg_abort_target`；未安装扩展时诚实降级。MySQL / SQL Server 仍缺服务端调试协议 |
| 10 | ~~MongoImport / MongoExport~~ | 14 | ✅ 已支持 JSON 数组 / JSON Lines 导入导出 |
| 11 | ~~快捷键逐项核对~~ | 23 | ✅ 已补齐并修复 Ctrl+Shift+F 冲突 |
| 12 | 三平台 UI 真机验收 | 2 | macOS 原生菜单、标题栏、滚动条、高 DPI（需真机） |

---

## 五、明确不做

| 功能 | 理由 |
|---|---|
| Navicat Cloud / On-Prem Server / 协同合作 | 需要长期维护的服务端与账号体系，超出桌面客户端范围 |
| PHP 脚本式 HTTP 隧道 | 安全反模式：脚本地址泄露即整库沦陷 |
| 复制 Navicat 图标 / 位图 / 专有文案 | 版权与商标风险 |
| 绕过试用期 / 破解 | 违法 |

---

## 六、本轮已开始（按清单干活）

| 项 | 状态 | 落地内容 |
|---|---|---|
| 命令监控（第 21 章） | ✅ | 后端内存环形缓冲 500 条；记录 query / exec / file；前端实时表格、过滤、复制、重跑、清空 |
| 数据字典向导（第 16 章） | ✅ | 5 步向导；对象选择 / 排序；标准 / 精简 / 详细模板；目录 / 视图 / 索引 / 外键 / 行数开关；HTML / Markdown 预览与导出 |
| 模型比较 / 转换 / 正向工程（第 10 章） | ✅ | 模型 diff（表 / 列 / 关系）、概念/逻辑/物理转换、导出 MySQL/PG/SQLite SQL |
| BI 图表补齐（第 17 章） | ✅ | 新增瀑布图、飓风图、组合图、热图、树状图、数据透视表 |
| 追踪日志（第 24 章） | ✅ | 按天滚动日志文件、查看器、打开目录、复制；选项里新增「文件位置」 |

---

## 七、下一批建议

1. ~~**SQL Server 驱动**~~ ✅ 已完成（第 4/5/6/8/19/20 章）
2. ~~**Redis 驱动 / Pub/Sub**~~ ✅ 已完成（第 4/5/6/8/12/19 章）
3. ~~**MongoDB 驱动 / 聚合管道**~~ ✅ 已完成（第 4/5/6/8/13/19 章）
4. ~~**配置项补齐**~~ ✅ 已完成（第 22 章）
5. ~~**快捷键核对**~~ ✅ 已完成（第 23 章）
6. ~~**备份还原补齐**~~ ✅
7. ~~**服务器安全性补齐**~~ ✅
8. ~~**达梦驱动**~~ ✅

> 每个新数据源都必须配真实数据库集成测试（参照 `src-tauri/tests/*_live.rs`：连不上自动跳过，不阻塞 CI）。
