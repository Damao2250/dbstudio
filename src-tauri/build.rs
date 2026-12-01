fn main() {
    // 把编译时间注入二进制。
    //
    // 为什么需要：Windows 上 cargo 链接失败时，`tauri dev` 会继续用上一次
    // 成功编译的旧二进制，前端热更新了、后端还是旧的，表现为
    // 「Command xxx not found」。有了这个时间戳，在「关于」里一眼就能看出
    // 自己跑的是不是旧版本。
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    println!("cargo:rustc-env=DBSTUDIO_BUILD_TS={ts}");
    // 源码变了要重新生成时间戳
    println!("cargo:rerun-if-changed=src");
    tauri_build::build()
}
