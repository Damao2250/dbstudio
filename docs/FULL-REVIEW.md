# 全量功能审查报告

> 审查范围：前端 58 个测试文件、Rust 驱动 / 命令层 / 存储层、24 章对标清单。
>
> 审查方式：静态代码审查 + 全量测试 + 关键路径手工核对。
>
> 审查时间：v0.3.0

---

## 一、验证结果

| 检查项 | 结果 |
|---|---|
| `npm run check` | 1757 个前端测试通过 |
| `cargo test --lib` | 484 个 Rust 单元测试通过 |
| `cargo test --tests --no-run` | 118 个集成测试全部可编译 |
| `cargo test --tests` | 118 个集成测试通过（不可用服务自动跳过；`DBSTUDIO_REQUIRE_LIVE=1` 时不允许跳过） |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo fmt --check` | 通过 |
| `npm run build` | 通过 |
| GitHub Actions CI | Windows / macOS / Ubuntu 测试 + 原生构建（已配置，待首次运行） |

---

## 二、本轮审查发现并修复的问题

### 驱动正确性

1. **Snowflake 认证失败被吞掉**
   - 原实现只捕获 `SnowflakeApi` 初始化错误，首次查询失败时仍返回 “Snowflake” 版本号。
   - 现在 `SELECT CURRENT_VERSION()` 失败会直接返回认证 / 查询错误。

2. **Snowflake 表名带 Schema 时 SQL 生成错误**
   - `SnowflakeDialect::qualify` 原来只处理 `db.table`，对象树返回的是 `schema.table`。
   - 现在会正确生成 `"DB"."SCHEMA"."TABLE"`，覆盖数据编辑、DDL、删除、重命名等路径。

3. **Snowflake 删除 / DDL 对象时 Schema 处理错误**
   - `drop_object`、`object_ddl` 现在会拆分 `schema.table`，不再生成 `"DB"."SCHEMA.TABLE"`。

4. **Oracle / 达梦表空间删除错误加 Schema 前缀**
   - 表空间不是 Schema 对象，原先生成 `"SCHEMA"."TABLESPACE"`。
   - 现在表空间、Oracle 回收站对象只使用对象名。

5. **MySQL 表空间删除语法**
   - MySQL 不支持 `DROP TABLESPACE IF EXISTS`。
   - 默认删除逻辑对表空间不再追加 `IF EXISTS`。

6. **Oracle `drop_object` 吞掉所有异常**
   - 原 PL/SQL 块 `EXCEPTION WHEN OTHERS THEN NULL` 会把“表空间非空”等错误也吞掉。
   - 现在只忽略对象不存在类错误（ORA-00942 / ORA-04043 / ORA-02289），其余错误向上抛出。

7. **PostgreSQL 扩展 / 类型 / 表空间 DDL 缺失**
   - 新增扩展、枚举类型、表空间 DDL 生成。

8. **Oracle / 达梦包 / 类型 / 表空间 DDL 缺失**
   - `object_ddl` 现在覆盖 `PACKAGE` / `TYPE` / `TABLESPACE`。

### 连接与超时

9. **Oracle / 达梦 / Snowflake 查询与连接超时**
   - 三个驱动都增加了连接超时与查询超时，避免网络异常时界面永久卡住。
   - Snowflake 的 `BEGIN` / `COMMIT` / `ROLLBACK` 也走同一超时。

10. **Snowflake 不支持 SSH / 代理却允许配置**
    - 连接对话框对 Snowflake 禁用 SSH / 代理，并在保存 / 测试时清空。
    - 后端 `connection_test` / `session_open` 也会剥离 Snowflake 的 SSH / 代理配置，避免旧配置破坏连接。

11. **Snowflake 事务开始失败仍报告“在事务中”**
    - `BEGIN` 失败现在直接返回错误，不再虚报事务状态。

### 数据与对象

12. **MongoDB 导入错误行号固定为 0**
    - JSON Lines 解析错误现在报告真实行号。

13. **MongoDump 包含 system 集合**
    - 导出时过滤 `system.*`，避免还原系统集合失败。

14. **对象树新增类型缺少删除 / DDL 支持**
    - 表空间、包、类型、扩展、回收站已补齐删除与 DDL 路径。

### 前端交互

15. **Oracle / Snowflake / 达梦 SQL 高亮错误**
    - 原来落到 MySQL 方言，现在使用 StandardSQL。

16. **用户授权作用域默认值不适合新数据源**
    - MySQL：`*.*`
    - PostgreSQL：`DATABASE db`
    - SQL Server：`SERVER`
    - Oracle / 达梦：`SCHEMA.TABLE`
    - Snowflake：`DATABASE DB`
    - 下拉候选也按数据源切换。

17. **备份对话框关闭后数据泵状态残留**
    - 重新打开备份对话框时会重置数据泵弹窗状态。

18. **连接类型切到 Snowflake 时 SSH / 代理状态残留**
    - 切换类型时自动清空，避免 UI 显示已启用但实际被忽略。

### 后台任务与资源清理

19. **计划任务绕过 SSH / 代理**
    - 原 `run_task` 直接 `driver.connect`，带 SSH / 代理的连接会失败。
    - 现在通过 `SessionManager` 打开临时会话，复用隧道 / 代理，任务结束统一关闭。

20. **备份 / 数据传输取消不彻底**
    - 取消时只停止消费端，源端查询仍可能继续跑。
    - 现在取消会调用驱动的 `cancel(query_id)`，尽快终止源端查询。

21. **插件命令超时后子进程残留**
    - 外部命令超时后子进程可能继续运行。
    - 现在设置 `kill_on_drop(true)`，超时即终止。

22. **清除 SSH / 代理配置后密钥库残留**
    - 编辑连接并关闭 SSH / 代理时，旧密钥仍留在系统密钥库。
    - 现在保存时会同步清理对应条目。

23. **SQLite / Snowflake 仍可能继承旧 SSH / 代理配置**
    - 后端 `SessionManager` 与连接测试都会剥离这两类连接的隧道配置。
    - 前端连接对话框也禁用对应开关并给出说明。

### 第三轮补充（连接与解析边界）

24. **MySQL 连接超时 API 不存在导致编译失败**
    - `mysql_async` 的 `OptsBuilder` 没有 `tcp_connect_timeout`。
    - 改为在 `test` / `connect` 外层用 `tokio::time::timeout` 包住 `pool.get_conn()`
      和版本查询，超时返回明确错误。

25. **MongoDB 集合名带点时解析错误**
    - `db.logs.2026.find({})` 原来把集合名截成 `logs`。
    - 现在从方法名前的最后一个点拆分，支持带点的集合名。

26. **MongoDB / Redis 单引号标识符可能 panic**
    - 传入单个反引号或双引号时，`unquote_ident` 会走到 `t[1..0]`。
    - 现在要求长度至少 2 才去引号，并补了回归测试。

27. **MongoDB `updateOne` 参数里的字符串包含 `}` / `,` 时解析失败**
    - `parse_two_docs` 现在跳过字符串与转义字符，只在顶层逗号处拆分。

28. **MongoDB 连接 / ping 缺少超时**
    - `ClientOptions::parse`、`buildInfo`、`ping` 都加了连接超时上限。

29. **PostgreSQL 版本查询缺少超时**
    - 连接成功后读取 `version()` 也受连接超时约束，避免握手后卡死。

30. **SQL Server 版本查询缺少超时**
    - `SELECT @@VERSION` 现在受连接超时约束。

31. **集成测试未跟上 `Routine.schema` 字段**
    - `batch3_live.rs` 的 `Routine` 初始化补上 `schema`，保证 `--all-targets` 可编译。

### 第四轮：生产级硬化

32. **SQL Server 查询没有超时，取消是空实现**
    - `execute` / `query_rows` / `exec` / 事务步骤统一加 300 秒查询超时。
    - 连接时记录 `@@SPID`；取消时用独立连接执行 `KILL <spid>`。
    - 注意：SQL Server 的 `KILL` 会终止整个会话，不只是当前语句。
    - 新增 `sqlserver_cancel_long_query` 集成测试。

33. **MySQL 查询没有超时**
    - `execute` / `query_rows` / `exec` / 事务步骤统一加 300 秒查询超时。
    - 取消仍走 `KILL QUERY`，只终止当前语句。
    - 新增 `mysql_cancel_long_query` 集成测试。

34. **MongoDB 查询没有超时**
    - `execute` / `query_rows` / `exec` 统一加 300 秒查询超时，避免长聚合无限挂起。

35. **SQLite 不能取消，也没有查询超时**
    - 使用 `rusqlite::InterruptHandle` 实现真正的跨线程中断。
    - `execute` / `query_rows` / `exec` / 事务步骤加 300 秒超时，超时后自动中断。
    - 新增 `sqlite_cancel_interrupts_long_query` 集成测试。

36. **Redis 事务步骤结果不准确**
    - 原实现把 `MULTI` 后的 `QUEUED` 当成成功；运行时错误要到 `EXEC` 才暴露。
    - 现在先入队，再解析 `EXEC` 返回数组，把每条命令的真实结果 / `ServerError` 回填到对应步骤。
    - 新增 `redis_transaction_reports_exec_runtime_error` 集成测试。

37. **`package.json` 描述仍只列 4 种数据源**
    - 已同步为当前 11 种数据源。

38. **直接调用驱动时 rustls CryptoProvider 未安装**
    - 集成测试直接调用 `MySqlDriver` 时，TLS 路径会 panic：
      `Could not automatically determine the process-level CryptoProvider`。
    - 现在 `driver_for` 以及 MySQL / SQL Server / Redis / MongoDB / Snowflake /
      Oracle / DM 的驱动入口都会兜底安装 ring provider。
    - `ssl_live` 的 6 个测试全部通过。

### 第五轮：Redis 专用数据编辑器

39. **Redis 数据页只能看不能改**
    - 数据页新增「编辑键」入口。
    - String / Hash / List / Set / ZSet 支持类型化编辑；Stream 只读。
    - 保存时保留原 TTL；List / Set / ZSet 通过重建内容实现增删改。
    - 读取 / 保存复用 `query_execute`，与查询编辑器共享取消、超时、历史和命令监控。
    - 新增 `redis.test.ts` 与 `RedisEditorDialog.test.tsx`。

### 第六轮：MongoDB 可视化查询构建器

40. **MongoDB 只能手写命令 / 聚合管道**
    - 新增「MongoDB 查询构建器」菜单入口。
    - Find 模式支持 filter / projection / sort / limit / skip。
    - Aggregate 模式支持快速添加 `$match` / `$project` / `$group` / `$sort` /
      `$limit` / `$skip` / `$unwind` / `$lookup` 阶段，并支持上下移动 / 删除。
    - Count 模式支持 filter。
    - 生成 MongoDB 原生数据库命令，直接打开到查询编辑器执行。
    - 新增 `MongoQueryBuilderDialog.test.tsx`；`mongodb_live` 验证 find / aggregate / count 原生命令。

### 第七轮：Redis 查询编辑器增强

41. **Redis 查询编辑器缺少命令补全和模板**
    - 新增 100+ Redis 命令补全（GET / SET / HSET / ZADD / XRANGE / INFO 等）。
    - 查询工具栏新增「命令模板」下拉，快速插入常用命令。
    - 继续复用现有历史记录、结果网格、取消 / 超时和命令监控。
    - 新增 `redisCommands.test.ts` 与 QueryView Redis 模板测试。

### 第八轮：连接兼容性设置

42. **老版本 MySQL / PostgreSQL 语法不兼容**
    - 连接对话框「高级」新增「SQL 兼容性 → 使用旧版语法」。
    - MySQL 5.7：`ALTER TABLE ... RENAME COLUMN` 改为 `CHANGE COLUMN`。
    - PostgreSQL 9.x：`GENERATED BY DEFAULT AS IDENTITY` 改为 `SERIAL / BIGSERIAL / SMALLSERIAL`。
    - 兼容开关按连接保存，导出 / 导入连接配置时保留。
    - 新增 `legacy_dialect_tests` 与 ConnectionDialog 保存测试。

### 第九轮：三平台 CI

43. **macOS / Linux 缺少自动验证**
    - 新增 `.github/workflows/ci.yml`。
    - 矩阵：Windows / macOS / Ubuntu。
    - 每个平台执行前端检查、Rust fmt / clippy / 单元测试、集成测试编译、前端构建。
    - 额外执行 `tauri build --no-bundle`，验证三平台原生编译。
    - 说明：CI 只能验证编译与自动化测试，原生菜单 / 标题栏 / 滚动条 / HiDPI 仍需真机验收。

### 第十轮：PostgreSQL 真服务端调试

44. **调试器只有参数化调用 + 事务回滚，不是真断点**
    - 新增 `debug_pg_start` / `debug_pg_step` / `debug_pg_stop`：PostgreSQL / GaussDB 走 `pldbgapi`。
    - 流程：`pldbg_create_listener` → `pldbg_set_global_breakpoint` →
      目标连接执行函数 → `pldbg_wait_for_target` →
      `pldbg_get_stack` / `pldbg_get_variables` / `pldbg_get_source`。
    - 调试器对话框新增「服务端调试」按钮，展示调用栈、变量、源码，并支持
      「单步进入 / 单步跳过 / 继续 / 停止」。
    - 会话保存在 `AppState.pg_debugs`，关闭对话框会自动 `pldbg_abort_target`，
      不会把目标函数留在断点上。
    - 单步 / 读取状态都有超时；未安装 `pldbgapi` / 未配置 `plugin_debugger`
      时返回明确错误，不冒充支持。
    - 新增 `pgdebug_live.rs` 验证非 PostgreSQL 连接不会误报支持。
    - 限制：MySQL / SQL Server / Oracle / 达梦 仍使用原有参数化调用 + 事务回滚模拟。

### 第十一轮：MongoDB 查询取消

45. **MongoDB 取消是空实现，长查询只能等 5 分钟超时**
    - `execute` 把 `query_id` 作为 `comment` 注入 `find` / `aggregate` /
      `countDocuments` / 原生数据库命令。
    - `cancel` 通过 `admin.currentOp` 找到 `command.comment == query_id` 的
      `opid`，再执行 `killOp`。
    - 新增 `mongodb_cancel_long_query` 集成测试（MongoDB 不可达时跳过）。
    - 限制：需要 `currentOp` / `killOp` 权限；无权限时返回明确错误。

### 第十二轮：无懈可击审计（发现并修复）

46. **PostgreSQL 参数解析把多词类型 / 默认值切坏**
    - `parse_pg_args` 原来按逗号和空格硬切：`character varying(20)` 只取到
      `character`，`timestamp without time zone` 只取到 `timestamp`，
      `DEFAULT 'a,b'` / `ARRAY[1,2]` 会被逗号切断。
    - 现在按顶层逗号切分，跳过单引号 / 双引号 / 括号 / 方括号；支持
      `IN / OUT / INOUT / VARIADIC`、带引号参数名、无名参数、`DEFAULT`。
    - 新增 6 个单元测试覆盖这些情况。

47. **调试默认值在部分方言里是非法字面量**
    - 原来 `date / time / timestamp / uuid / json / array` 给 `''`，
      `boolean` 给 `0`，`bit` 给 `0`，在 PostgreSQL / SQL Server / Oracle
      上会直接报类型错误。
    - 现在按类型给 `NULL / false / B'0' / '0' / 0`，并按方言调整：
      SQL Server 布尔用 `0`，Oracle / 达梦布尔用 `NULL`，Snowflake 位类型用 `NULL`。
    - PostgreSQL 的裸 `NULL` 会补 `::type`，避免重载函数无法推断类型。

48. **SQL Server 存储过程用了 `CALL`**
    - T-SQL 没有 `CALL`，原先生成的 `CALL [dbo].[p](...)` 必然失败。
    - 现在存储过程生成 `EXEC [dbo].[p] @a = 1, @b = 2`；
      表值函数生成 `SELECT * FROM [dbo].[fn](...)`，标量函数仍是 `SELECT [dbo].[fn](...)`。

49. **MySQL OUT / INOUT 参数传了字面量**
    - MySQL 要求 OUT / INOUT 传用户变量；原来传 `0` 会报错。
    - 现在生成 `CALL proc(1, @out)`；INOUT 的初始值仍需用户自己 `SET @var`（已记录）。

50. **PostgreSQL 服务端调试没有回滚目标函数**
    - 原来目标函数在独立连接上直接执行，继续到结束会真的写库。
    - 现在目标连接先 `BEGIN`，函数结束 / 被 abort 后 `ROLLBACK`；
      函数内部显式 `COMMIT` 的写入仍无法撤销，UI 已明确提示。

51. **PostgreSQL 服务端调试忽略断点设置失败 / 重载函数选错**
    - `pldbg_set_global_breakpoint` 返回 `false` 时原来继续等待，最后只能超时。
    - 现在检查返回值并给出明确错误。
    - 函数 OID 现在按参数个数 + 参数类型匹配，避免同名重载调试到另一个函数。

52. **PostgreSQL 查询没有超时**
    - 原来只有连接 / 版本查询超时，长查询会无限挂起。
    - 现在 `execute / query_rows / exec / 事务步骤 / BEGIN / COMMIT` 都有
      300 秒超时，超时后调用 `CancelToken` 取消服务端查询。

53. **Redis 编辑器保存不是原子操作**
    - List / Set / ZSet 的 `DEL + 重建`、Hash 的 `HDEL + HSET` 中途失败会丢数据。
    - 现在保存脚本用 `MULTI / EXEC` 包起来。
    - Hash 字段改名时会把旧字段加入删除列表，不再残留旧字段。

54. **Redis `execute` 出错可能把连接留在 MULTI 状态**
    - 如果 `MULTI` 后某条命令解析 / 执行失败，原实现直接返回，连接会停在
      MULTI 状态，后续命令被静默入队。
    - 现在出错和脚本结束时都会 `DISCARD`。

55. **导入没有取消入口**
    - `import_run` 创建了取消标志，但前端拿不到 job id，也没有取消按钮。
    - 现在任务 id 固定为 `import:<session_id>`，新增 `import_cancel` 命令和
      「取消」按钮；`backup_cancel` 只取消 `backup:` / `restore:` 任务，
      不会误伤导入 / 行级同步。

56. **Redis / MongoDB 调试错误提示写成 SQLite**
    - 现在按数据源分别提示「Redis 没有存储过程」「MongoDB 没有存储过程」。

### 第十三轮：按生产级方案落地

57. **真实库测试基建**
    - 新增 `docker-compose.test.yml`：PostgreSQL + pldebugger、MySQL、SQL Server、Redis、MongoDB。
    - 新增 `docker/postgres-pldebugger` 镜像与 `CREATE EXTENSION pldbgapi` 初始化脚本。
    - `pgdebug_live.rs` 支持 `DBSTUDIO_REQUIRE_LIVE=1`：CI 中连不上直接失败，不再静默跳过。

58. **PostgreSQL 流式读取**
    - `execute` 改为 `prepare` + `query_raw` + `RowStream` 按页推送。
    - 达到 `max_rows` 时取消服务端查询，避免一次性把大结果集读进内存。
    - 无法 `prepare` 的语句退回 `execute`。

59. **SQL Server OUT / INOUT 参数**
    - `sys.parameters` 查询补齐 `varchar/nvarchar/decimal` 等完整类型。
    - 生成 `DECLARE @b int; SET @b = 2; EXEC ... @b = @b OUTPUT; SELECT @b;`。

60. **PostgreSQL pldbgapi 真实用例**
    - 新增真实断点测试：创建函数 → 运行到断点 → 读取栈 / 变量 / 源码 → continue → 断言写入被回滚。
    - 本机没有 pldbgapi 时跳过；`DBSTUDIO_REQUIRE_LIVE=1` 时失败。

### 第十四轮：继续按方案落地

61. **MySQL INOUT / OUT 参数真实执行**
    - 生成 `SET @b = 2; CALL ...(1, @b, @c); SELECT @b; SELECT @c;`。
    - 新增 `mysql_debug_inout_and_out_params` 真实 MySQL 测试：创建带 INOUT / OUT 的过程，
      执行后断言表里确实写入了数据。
    - 本机 MySQL 可用，该测试已实际通过。

62. **PostgreSQL 取消与流式读取真实测试**
    - 新增 `pg_cancel_long_query`：`SELECT pg_sleep(30)` 后取消，断言 5 秒内结束。
    - 新增 `pg_streams_large_result`：`generate_series(1, 100000)` 流式读取，断言 10 万行。
    - 本机没有 PostgreSQL 时跳过；`DBSTUDIO_REQUIRE_LIVE=1` 时失败。

63. **驱动能力矩阵**
    - 新增 `DebugLevel / CancelLevel / DriverCapabilities`。
    - 每个数据源声明真实能力：真断点 / 模拟 / 不支持，取消级别，是否流式，是否事务。
    - 新增 `driver_capabilities` 命令与前端 `driverCapabilities()` API。
    - 新增单元测试 `capabilities_match_reality`。

### 第十五轮：能力矩阵 UI 与 Redis 取消

64. **UI 按能力矩阵显示调试级别**
    - 调试器对话框读取 `driver_capabilities`。
    - PostgreSQL / GaussDB 显示「服务端调试」。
    - MySQL / SQL Server 显示「模拟调试」。
    - 不支持调试的数据源禁用执行按钮并显示「不支持调试」。
    - 新增 MySQL 模拟调试 UI 测试。

65. **Redis 取消阻塞命令**
    - 连接时记录 `CLIENT ID`。
    - `cancel` 用独立连接执行 `CLIENT UNBLOCK <id>`，不抢正在阻塞命令的锁。
    - 新增 `redis_cancel_unblocks_blpop` 真实测试（Redis 不可达时跳过）。
    - 限制：`CLIENT UNBLOCK` 只对阻塞命令有效；纯 CPU 长命令仍依赖 30 秒响应超时。

66. **查询工具栏按能力禁用取消**
    - `QueryView` 读取 `driver_capabilities`。
    - `cancel === none` 的数据源（Oracle / 达梦 / Snowflake）禁用取消按钮，
      并提示“长查询依赖超时”，不再让用户点了没反应。

67. **Snowflake 查询取消**
    - 连接时记录 `CURRENT_SESSION()`。
    - `cancel` 用独立连接执行 `SYSTEM$CANCEL_ALL_QUERIES(<session_id>)`。
    - 需要 `OPERATE` 权限；没有权限时返回明确错误。
    - 本机没有 Snowflake 账号，未做真实取消测试；能力矩阵标记为 `serverkill`。

68. **Oracle 查询取消**
    - 连接时读取 `SYS_CONTEXT('USERENV','SID')` 与 `serial#`。
    - `cancel` 用独立连接执行 `ALTER SYSTEM CANCEL SQL 'sid, serial#'`，只取消当前 SQL，不杀会话。
    - 需要 `v$session` 查询权限与 `ALTER SYSTEM` 权限；没有权限时返回明确错误。
    - 本机没有 Oracle，未做真实取消测试；能力矩阵标记为 `serverkill`。

69. **修复 MySQL 进程列表测试的 flaky**
    - `mysql_kill_own_session` 在 `KILL` 后立刻查进程列表，MySQL 有短暂延迟，偶发失败。
    - 改为 5 秒内轮询等待 victim 消失，不再依赖固定时序。

70. **Oracle 取消**
    - 记录 `SID / SERIAL#`，用独立连接执行 `ALTER SYSTEM CANCEL SQL`。
    - 需要 `v$session` 与 `ALTER SYSTEM` 权限；没有权限时明确报错。
    - 本机没有 Oracle，未做真实取消测试。

71. **安全扫描与三平台验收清单**
    - 新增 `.github/workflows/security.yml`：RustSec audit、npm audit、gitleaks。
    - 新增 `docs/PLATFORM-ACCEPTANCE.md`：Windows / macOS / Linux 真机验收项。
    - CI 仍只能验证编译与自动化测试，原生菜单 / 标题栏 / 滚动条 / HiDPI 需真机勾选。

72. **Proptest 模糊测试发现 3 个真实 panic**
    - 新增 `proptest` 依赖，覆盖：
      - `sql_split::split`
      - `parse_pg_args` / `build_call_sql`
      - Redis `parse_command` / `translate_query`
      - MongoDB `parse_db_call` / `parse_two_docs`
      - CSV `parse_csv`
    - 发现并修复：
      1. `find_top_level_keyword` 在 UTF-8 多字节字符中间切片 panic。
      2. Redis `strip_prefix_ci` 在 UTF-8 多字节字符中间切片 panic。
      3. MongoDB `strip_prefix_ci` 同样 panic。
    - 失败输入已保存在 `src-tauri/proptest-regressions/`，后续回归会重跑。

73. **事务开不起来时不再“裸执行”**
    - 调试器默认要求回滚；如果 `START TRANSACTION / BEGIN / MULTI` 失败，
      MySQL / SQL Server / PostgreSQL / SQLite / Redis 现在直接返回错误，
      不再把过程体直接执行到真实库。
    - 只有用户显式取消“结束后回滚”时才允许无事务执行。

74. **Proptest 扩展到参数替换**
    - `params::scan` / `params::substitute` 增加任意输入不 panic 测试。
    - 未发现新 panic。

---

## 三、仍然存在的已知限制

这些不是“漏掉”，而是明确记录的限制：

| 项 | 说明 |
|---|---|
| 查询取消 | MySQL / PostgreSQL / SQL Server / SQLite / MongoDB / Redis（阻塞命令）/ Snowflake / Oracle 已实现；达梦仍依赖查询超时 |
| MongoDB 查询构建器 | 已支持 Find / Aggregate / Count 可视化构建器；更复杂的拖拽式字段级编辑待补 |
| 真正的行级调试器 | PostgreSQL / GaussDB 已接 `pldbgapi`（单步进入 / 跳过 / 继续 / 停止）；MySQL / SQL Server 仍是模拟调试；Oracle / 达梦 未接 `DBMS_DEBUG` |
| 三平台真机验收 | Windows 已实际构建；macOS / Linux 原生菜单、标题栏、滚动条、HiDPI 需真机验证 |
| Snowflake SSH / 代理 | Snowflake 走 HTTPS API，暂不支持本地端口转发 |
| Oracle 数据泵 | 依赖服务端 `DIRECTORY` 对象与权限 |
| 达梦 DDL | `DBMS_METADATA.GET_DDL` 不可用时返回空，需数据库支持该包 |

---

## 四、结论

- 11 个数据源全部有驱动、对象树、查询、DDL、备份 / 用户权限路径。
- 24 章对标中，核心数据库管理、迁移、模型、BI、备份、安全已闭环。
- 剩余项集中在 MySQL / SQL Server / Oracle / 达梦 的服务端调试协议、三平台真机验收、部分驱动的立即取消和少数服务端环境依赖功能。
- 当前测试、静态检查、构建全部通过（前端 1757、Rust 单元 484、118 个集成测试通过）。
