# Vendored crates

这里只放为了**安全修复**或**上游编译 bug** 而临时补丁的两个 crate。升级上游后应删除对应目录和 `src-tauri/Cargo.toml` 里的 `[patch.crates-io]`。

## snowflake-api 0.14.0

- 上游问题：关闭 `cert-auth` feature 时，`session.rs` 仍引用被 `#[cfg]` 移除的 `cert_request_body()`，导致无法编译。
- 本地补丁：把该分支改成真正的 `#[cfg(feature = "cert-auth")]` / `#[cfg(not(...))]`，并给 `CertRequestData` 加 cfg。
- 影响：只使用密码认证，不启用证书/JWT 认证；因此不再引入 `rsa 0.9`（RUSTSEC-2023-0071）。

## quick-xml 0.41.0（版本号标为 0.38.4）

- 上游问题：`object_store 0.12.5` 依赖 `quick-xml ^0.38`，而 0.38.4 有
  RUSTSEC-2026-0194 / RUSTSEC-2026-0195 两个 DoS 通告。
- 本地补丁：放入 0.41.0 源码，仅把 `Cargo.toml` 版本改为 `0.38.4` 以满足
  `object_store` 的 semver 约束；API 兼容，`cargo check` / 测试通过。
- 影响：仅 Snowflake 的 `object_store` 路径使用；升级 `snowflake-api` /
  `object_store` 后应移除。
