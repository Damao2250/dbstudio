# 生产级“无懈可击”方案与进度

> 目标不是承诺零缺陷，而是做到：**能力有矩阵、失败有回滚、长任务可取消、关键路径有真实库测试、三平台可构建可验收、未知输入不崩溃。**

## 一、已完成

### 1. 真实库测试基建

- 新增 `docker-compose.test.yml`：
  - PostgreSQL + `pldebugger`（`docker/postgres-pldebugger`）
  - MySQL 8.4
  - SQL Server 2022
  - Redis 7
  - MongoDB 7
- 新增 `DBSTUDIO_REQUIRE_LIVE=1` 约定：
  - 本地不设置：连不上跳过
  - CI 设置：连不上直接失败
- `pgdebug_live.rs` 已支持该约定，并包含真实 pldbgapi 用例：
  - 创建 PL/pgSQL 函数
  - 运行到第一个断点
  - 读取调用栈 / 变量 / 源码
  - `continue` 后断言目标写入被回滚

> 本机没有 PostgreSQL / pldbgapi 时该用例会打印“跳过”；设置 `DBSTUDIO_REQUIRE_LIVE=1` 后会直接失败，不再静默通过。

### 2. PostgreSQL 流式读取

`PostgresConnection::execute` 改为：

- `prepare` 获取列信息
- `query_raw` + `RowStream` 按页推送
- 达到 `max_rows` 时取消服务端查询
- 超时 / 取消仍然生效
- 无法 `prepare` 的语句（`VACUUM` / `COPY` / `BEGIN` 等）退回 `execute`

### 3. SQL Server OUT / INOUT 参数

- `sys.parameters` 查询补齐 `varchar/nvarchar/decimal` 等完整类型
- 存储过程生成：
  ```sql
  DECLARE @b int;
  SET @b = 2;
  EXEC [dbo].[p] @a = 1, @b = @b OUTPUT;
  SELECT @b AS [b];
  ```
- 新增单元测试

### 4. 调试器与数据安全修复

- PostgreSQL 参数解析支持多词类型 / 默认值 / OUT / INOUT / VARIADIC / 引号参数名
- 调试默认值按方言生成
- SQL Server 存储过程改用 `EXEC`，表值函数用 `SELECT * FROM`
- MySQL OUT / INOUT 改用 `@变量`
- PostgreSQL 服务端调试目标函数在事务中执行并回滚
- PostgreSQL 查询补 300 秒超时与取消
- Redis 编辑器保存改为 `MULTI / EXEC`，Hash 字段改名删除旧字段
- Redis `execute` 出错会 `DISCARD`
- 导入新增取消入口
- 备份取消不再误伤导入 / 行级同步

## 二、下一步

### P0：关闭剩余正确性缺口

- [x] MySQL INOUT 自动生成 `SET @var = value; CALL ...; SELECT @var;`（真实 MySQL 测试通过）
- [x] Snowflake 取消：`SYSTEM$CANCEL_ALL_QUERIES`（需 OPERATE 权限；未做真实账号测试）
- [x] Oracle 取消：记录 `SID,SERIAL#`，`ALTER SYSTEM CANCEL SQL`（需权限；未做真实账号测试）
- [ ] 达梦取消：记录 `SESS_ID`，`SP_CLOSE_SESSION`
- [x] Redis 取消：`CLIENT ID` + `CLIENT UNBLOCK`（阻塞命令；CPU 长命令仍靠超时）
- [x] PostgreSQL 取消长查询 / 10 万行流式读取真实测试
- [ ] 其余取消能力配真实长查询测试

### P1：调试器能力矩阵

- [x] `DriverCapabilities`：`DebugLevel / CancelLevel / streaming / transactions`（后端 + API）
- [x] UI 按能力显示“真断点 / 模拟 / 不支持”
- [ ] Oracle / 达梦 `DBMS_DEBUG` 可行性验证
- [ ] MySQL / SQL Server / Snowflake 明确标注“不支持真断点”，不再包装成调试器

### P2：三平台与质量

- [ ] Linux / Windows `tauri-driver` 端到端
- [x] macOS / Windows / Linux 真机验收清单（`docs/PLATFORM-ACCEPTANCE.md`；真机勾选待做）
- [x] `proptest`：SQL 切分、PG 参数、Redis 命令、Mongo 解析、CSV 导入（已发现 3 个 panic 并修复）
- [ ] `cargo-fuzz` 深度模糊（待补）
- [x] `cargo audit` / `npm audit` / `gitleaks`（CI 工作流；`cargo deny` 待补）
- [ ] `criterion` 性能预算：100 万行、1 万张表、500 列宽表

## 三、验收命令

```bash
npm run check
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --lib
DBSTUDIO_REQUIRE_LIVE=1 cargo test --tests
npm run build
cargo audit
cargo deny check
npm audit --audit-level=high
```

全部通过，才叫“可验证的生产级”。
