# 安全策略

## 报告漏洞

**请不要通过公开 Issue 报告安全问题。**

请通过以下任一方式私下联系维护者：

1. GitHub 的 [Private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)（推荐）
2. 邮件：damao2250@gmail.com

请在报告中包含：

- 受影响的版本（`帮助 → 关于` 里的版本号与后端构建时间）
- 复现步骤
- 影响范围（能读到什么 / 能改什么）
- 如果方便，附上最小复现

**我们会在 7 天内确认收到，30 天内给出修复或缓解方案。**

维护者：Damao · [@Damao2250](https://github.com/Damao2250)

## 支持范围

只对**最新发布版本**提供安全更新。

## 设计上的安全边界

理解这些边界有助于判断某个行为是不是漏洞：

### 凭据存储

- 连接密码、SSH 密钥口令、代理密码、AI API Key **全部存系统密钥库**
  （Windows Credential Manager / macOS Keychain / Linux Secret Service）
- 元数据库（SQLite）里只存 `keyring:v1` 标记，**不存密文**
- 因此：**元数据库被拷走 ≠ 密码泄露**，但**当前用户会话被攻破 = 全部泄露**
  （这是所有使用系统密钥库的应用的共同边界）

### 网络

- 生产环境启用 CSP：`default-src 'self'`，仅放行本地资源与 Tauri IPC
- TLS 全走 rustls（纯 Rust），不依赖系统 OpenSSL
- SSH 隧道与代理都只监听 `127.0.0.1` 的随机端口
- **不校验证书链的默认行为**：`ssl_mode=prefer` / `require` 不校验 CA，
  这是对齐 PostgreSQL `sslmode` 语义。需要防中间人请用 `verify-ca` / `verify-full`

### SQL 注入

- 所有 DDL / DML / 分页 / 字面量转义统一走 `Dialect` 层，业务代码不拼 SQL
- 用户 / 角色 / 权限、会话 ID 等拼接点全部走白名单校验
- **但**：SQL 编辑器本身就是要执行任意 SQL 的，这是功能不是漏洞

### 插件 · 自定义数据源

- 插件通过**外部命令**执行，命令不经过 shell（无 `sh -c`），参数按数组传递
- 但插件命令本身由用户配置，**用户配置什么就执行什么** —— 这是设计意图
- 不要从不可信来源导入插件配置

### 文件写入

- `save_text_file` / 导出 / 备份会写入用户指定路径
- 路径来自系统保存对话框或用户手输，**不做沙箱限制**（桌面应用语义）

## 不在范围内的报告

- 需要本机已具备管理员权限才能利用的问题
- 需要用户主动导入恶意插件配置 / 恶意 SQL 文件的问题
- 依赖库本身的漏洞（请直接报给上游，我们会跟进升级）
- 社会工程学

## 依赖安全

```bash
# Rust
cargo audit

# 前端
npm audit
```

CI 的 Security 工作流会在每次 push / PR 跑 `cargo audit`、`npm audit` 与 gitleaks；发布前也建议本地再跑一次。

当前 `cargo audit` / `npm audit` 均为 0 漏洞；为修复上游通告而临时 vendored 的依赖见 `vendor/README.md`。
