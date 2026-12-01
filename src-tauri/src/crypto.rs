//! 凭据加密（跨平台）。
//!
//! 优先使用**系统密钥库**，三平台统一走 `keyring`：
//! - Windows → Credential Manager
//! - macOS   → Keychain
//! - Linux   → Secret Service（GNOME Keyring / KWallet，纯 Rust zbus 实现）
//!
//! 数据库里只存一个标记（`keyring:v1`），密文本身在系统密钥库里，
//! 这样即使元数据库（SQLite）被拷走也拿不到密码。
//!
//! 兼容旧版 `dpapi:v1:<base64>` 密文（Windows DPAPI），读到后下次保存会自动迁移。

use base64::Engine as _;

use crate::error::{AppError, Result};

/// 密钥库中的服务名（三平台一致）
const SERVICE: &str = "com.dbstudio.app";
/// 标记：密文在系统密钥库中
const KEYRING_MARKER: &str = "keyring:v1";
/// 旧版 DPAPI 密文前缀
const DPAPI_PREFIX: &str = "dpapi:v1:";

/// 加密（实际是写入系统密钥库），返回存进 SQLite 的标记串
pub fn seal(id: &str, plain: &str) -> Result<String> {
    if plain.is_empty() {
        return Ok(String::new());
    }
    let entry = keyring::Entry::new(SERVICE, id)
        .map_err(|e| AppError::Crypto(format!("系统密钥库不可用：{e}")))?;
    entry
        .set_password(plain)
        .map_err(|e| AppError::Crypto(format!("写入系统密钥库失败：{e}")))?;
    Ok(KEYRING_MARKER.to_string())
}

/// 解密（从系统密钥库读取）
pub fn open(id: &str, stored: &str) -> Result<String> {
    if stored.is_empty() {
        return Ok(String::new());
    }

    if stored == KEYRING_MARKER {
        let entry = keyring::Entry::new(SERVICE, id)
            .map_err(|e| AppError::Crypto(format!("系统密钥库不可用：{e}")))?;
        return entry
            .get_password()
            .map_err(|e| AppError::Crypto(format!("读取系统密钥库失败：{e}")));
    }

    // 旧版 DPAPI 密文（仅 Windows 可解）
    if let Some(b64) = stored.strip_prefix(DPAPI_PREFIX) {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| AppError::Crypto(format!("base64 解码失败：{e}")))?;
        let plain = platform_open(&raw)?;
        return String::from_utf8(plain)
            .map_err(|e| AppError::Crypto(format!("utf8 解码失败：{e}")));
    }

    // 未知格式：按明文处理（极早期版本）
    Ok(stored.to_string())
}

/// 删除连接时清理密钥库条目
pub fn forget(id: &str) {
    if let Ok(entry) = keyring::Entry::new(SERVICE, id) {
        let _ = entry.delete_credential();
    }
}

// ---------------------------------------------------------------- 旧版 DPAPI 兼容

#[cfg(windows)]
fn platform_open(data: &[u8]) -> Result<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptUnprotectData,
    };

    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok = CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 {
            return Err(AppError::Crypto(format!(
                "CryptUnprotectData 失败：{}",
                std::io::Error::last_os_error()
            )));
        }
        let out = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as *mut core::ffi::c_void);
        Ok(out)
    }
}

#[cfg(not(windows))]
fn platform_open(_data: &[u8]) -> Result<Vec<u8>> {
    Err(AppError::Crypto(
        "该密文由 Windows DPAPI 生成，无法在当前平台解密，请重新输入密码".into(),
    ))
}
