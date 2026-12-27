//! Shared connection setup for the Windows Agent (`sac-agent`) and Screen Client
//! (`sac-screen-client`). Both read `{ "api_base", "token" }` from a JSON config
//! written by the installer, and both accept the same backend address rules.

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use std::{env, fs, path::PathBuf};

#[derive(Deserialize)]
struct ConfigFile {
    api_base: String,
    token: String,
}

pub struct RuntimeConfig {
    /// Backend origin without a trailing slash. `SAC_API_BASE` overrides the JSON file
    /// so an installed agent can be pointed at another shared backend (for example a
    /// Cloudflare Workers URL) for interop testing without editing the protected config.
    pub api_base: String,
    pub token: String,
    pub config_path: PathBuf,
}

pub fn load_runtime_config(config_path: PathBuf, invalid_token_message: &str) -> Result<RuntimeConfig> {
    let file: ConfigFile = serde_json::from_slice(
        &fs::read(&config_path).with_context(|| format!("Không đọc được cấu hình: {}", config_path.display()))?,
    )?;
    if file.token.len() < 32 {
        bail!("{invalid_token_message}");
    }
    let api_base = api_base_from_env().unwrap_or_else(|| file.api_base.trim_end_matches('/').to_string());
    if !api_base_allowed(&api_base) {
        bail!("API phải dùng HTTPS (ví dụ Cloudflare Workers) hoặc máy chủ IPv4 riêng trong mạng LAN trường");
    }
    Ok(RuntimeConfig { api_base, token: file.token, config_path })
}

fn api_base_from_env() -> Option<String> {
    env::var("SAC_API_BASE").ok().map(|value| value.trim().trim_end_matches('/').to_string()).filter(|value| !value.is_empty())
}

/// HTTPS is required on the Internet; plain HTTP is only accepted for loopback or private LAN IPv4 addresses.
pub fn api_base_allowed(value: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else { return false };
    if url.scheme() == "https" { return true }
    if url.scheme() != "http" { return false }
    let Some(host) = url.host_str() else { return false };
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_private() || ip.is_loopback())
}
