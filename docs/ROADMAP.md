# DB Studio 路线图

> 当前版本：**v0.3.0**  
> 数据源：**11 种**（MySQL / MariaDB / PostgreSQL / SQLite / SQL Server / Redis / MongoDB / GaussDB / Oracle / Snowflake / 达梦 DM）  
> 测试：**1757 前端 + 484 Rust 单元 + 118 集成**

## 已完成

### 跨平台地基

- [x] Tauri 2 + React 19 + TypeScript
- [x] rustls TLS（不依赖系统 OpenSSL）
- [x] 系统密钥库：Windows Credential Manager / macOS Keychain / Linux Secret Service
- [x] 自研对话框 / Toast / 剪贴板插件
- [x] 窗口状态持久化 + 单实例
- [x] Windows / macOS / Ubuntu CI + 原生构建

### 核心数据库能力

- [x] 11 种数据源驱动
- [x] SSH 隧道 / SOCKS5 / HTTP CONNECT 代理
- [x] SSL 五档模式 + 自定义 CA / 双向 TLS
- [x] 对象树 / 数据浏览 / 单元格编辑 / 表设计器
- [x] 查询编辑器 / 多结果集 / 取消 / 超时
- [x] 执行计划可视化
- [x] 数据传输 / 数据同步 / 结构同步
- [x] 备份还原（逻辑 SQL / SQL Server `.bak` / Oracle 数据泵 / MongoDump）
- [x] 计划任务（自研 5 段 cron）
- [x] 用户 / 角色 / 权限管理
- [x] 数据字典 / 模型 / BI / 数据生成 / 数据分析
- [x] Redis Pub/Sub / Redis 专用编辑器
- [x] MongoDB 查询构建器 / JSON / 字段树
- [x] PostgreSQL `pldbgapi` 真服务端调试
- [x] 命令监控 / 追踪日志 / 库内查找 / 收藏夹

## 下一步

### P0：正确性与数据安全

- [ ] 达梦查询取消
- [ ] `DBSTUDIO_REQUIRE_LIVE=1` 覆盖所有真实库测试
- [ ] CI 增加 Docker Compose 真实库任务
- [ ] 深度 `cargo-fuzz`：SQL 切分、PG 参数、Redis / Mongo 解析、CSV 导入
- [ ] 性能预算：100 万行流式读取、1 万张表、500 列宽表

### P1：调试器能力矩阵

- [ ] Oracle / 达梦 `DBMS_DEBUG` 可行性验证
- [ ] MySQL / SQL Server 明确标注“不支持真断点”，保留模拟调试
- [ ] 调试会话资源回收 / 超时 / 权限错误提示继续加固

### P2：三平台与发布

- [ ] Windows / macOS / Linux 真机验收（见 `docs/PLATFORM-ACCEPTANCE.md`）
- [ ] Windows / Linux `tauri-driver` 端到端
- [ ] 发布签名：Windows / macOS notarization / Linux GPG
- [ ] `cargo deny` 许可证与依赖策略
- [ ] 自动更新（`tauri-plugin-updater`）

## 明确不做

- Navicat Cloud / On-Prem Server / 协同合作
- PHP 脚本式 HTTP 隧道（安全反模式）
- 复制 Navicat 图标 / 位图 / 专有文案
- 绕过试用期 / 破解
