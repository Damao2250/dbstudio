# 贡献指南

感谢参与 DB Studio！本项目采用 **MIT 协议**开源。

**维护者：Damao** · damao2250@gmail.com · [@Damao2250](https://github.com/Damao2250)

## 开发环境

### 通用

- Node.js ≥ 20
- Rust ≥ 1.85（stable）
- 前端：`npm install`

### 各平台额外依赖

**Windows**
- Visual Studio Build Tools（MSVC 工具链）
- WebView2 Runtime（Win10 需单独安装，Win11 自带）

> ⚠️ **Windows 上不要直接 `cargo build` / `npm run tauri dev`**
>
> Git Bash / MSYS2 的 PATH 里有 `/usr/bin/link.exe`（coreutils 的 `link`），
> 它会挡住 MSVC 的 `link.exe`，cargo 在链接阶段报：
>
> ```
> link: missing operand after '\377\376'
> ```
>
> 更坑的是：**cargo 失败后 `tauri dev` 会继续用上一次成功编译的旧二进制**，
> 前端热更新了、后端却还是旧的，表现为「界面有按钮，点了报
> `Command xxx not found`」。这个坑排查起来非常费时间。
>
> 用仓库自带的脚本，它会自动 `vcvars64.bat` 再执行命令：
>
> ```bat
> npm run dev:win      :: 开发模式
> npm run build:win    :: 生产构建
> npm run check:win    :: 全量检查
> scripts\_msvc.bat cargo test --lib   :: 任意 cargo 命令
> ```

**macOS**
- Xcode Command Line Tools：`xcode-select --install`

**Linux（Debian/Ubuntu）**
```bash
sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf
```

> Linux 上密码存储走 Secret Service（GNOME Keyring / KWallet）。
> 若桌面环境没有密钥环守护进程，保存连接密码会提示"系统密钥库不可用"。

## 常用命令

```bash
npm run tauri dev        # 开发模式（热更新）
npm run tauri build      # 生产构建
npx tsc --noEmit         # 前端类型检查
cd src-tauri && cargo test   # Rust 测试

# Windows 用这些（自动初始化 MSVC 环境，见上文说明）
npm run dev:win
npm run build:win
npm run check:win
```

## 代码结构约定

1. **驱动可插拔**：新增数据源 = 实现 `Driver` + `Connection` + `Dialect` 三个 trait，
   在 `driver_for()` 注册。业务层不允许出现数据库特定代码。
2. **SQL 生成只走 `Dialect`**：DDL、行编辑、分页、字面量转义全部由方言层产出，
   禁止在 commands / 前端拼 SQL。
3. **结果流式**：后端游标逐页 `Channel::send`，前端原地追加 + `version` 触发重渲染。
4. **凭据不明文落盘**：统一走 `crypto::seal/open`（系统密钥库）。
5. **危险操作先预览**：表设计器、结构同步必须"预览 SQL → 确认 → 执行"。
6. **跨平台**：
   - 禁止使用 `window.confirm` / `window.alert`，用 `lib/ui.ts` 的 `confirmDialog` / `toast`
   - 禁止直接使用 `navigator.clipboard`，用 `lib/clipboard.ts` 的 `copyText`
   - 路径用 `dirs` crate，不要硬编码 `C:\` 或 `~`
   - 字体用 CSS 变量 `--font-ui` / `--font-mono`
   - 平台特定代码用 `#[cfg(target_os = "...")]` 隔离，并保证其他平台可编译

## 提交前检查

CI 会在 Windows / macOS / Linux 三平台跑：

- `npm run check`（tsc + eslint + vitest）
- `cargo fmt --check`
- `cargo clippy --all-targets -- -D warnings`
- `cargo test --lib`
- `cargo test --tests`
- `npm run build`
- `tauri build --no-bundle`

本地至少跑一遍 `npm run check`、`cargo test --lib`、`cargo test --tests`。

真实库测试默认在服务不可达时跳过；设置 `DBSTUDIO_REQUIRE_LIVE=1` 可强制失败。

## 测试

- 单元测试放在对应模块的 `#[cfg(test)] mod tests`
- 集成测试放 `src-tauri/tests/`，连不上数据库时自动跳过（不阻塞 CI）
- 新增方言逻辑请补 `Dialect` 的 golden test（输入 SchemaModel，断言输出 SQL）

### 真实库测试

```bash
docker compose -f docker-compose.test.yml up -d
DBSTUDIO_REQUIRE_LIVE=1 cargo test --manifest-path src-tauri/Cargo.toml --tests
```

默认端口 / 账号：

| 数据源 | 地址 | 账号 |
|---|---|---|
| MySQL | `127.0.0.1:3306` | `root / root`，库 `damao-test` |
| PostgreSQL | `127.0.0.1:55432` | `dbstudio / dbstudio`，库 `dbstudio` |
| SQL Server | `127.0.0.1:51433` | `sa / Dbstudio!2026` |
| Redis | `127.0.0.1:56379` | 无密码 |
| MongoDB | `127.0.0.1:57017` | 无密码 |

其他数据源用 `DBSTUDIO_*_HOST / PORT / USER / PASSWORD / DB` 覆盖。
不设置 `DBSTUDIO_REQUIRE_LIVE` 时，连不上会跳过；设置后关键测试会直接失败。

## 提交信息

采用 Conventional Commits：

```
feat(driver): 支持 PostgreSQL SSL
fix(grid): 修复列宽拖拽后不持久
docs: 补充 Linux 构建说明
```
