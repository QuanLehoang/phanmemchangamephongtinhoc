use anyhow::{Context, ensure};
use sac_core::{AuthSession, AuthUser, Registration, UserRole};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};
use std::time::{SystemTime, UNIX_EPOCH};

const ITERATIONS: u32 = 600_000;
const SESSION_SECONDS: i64 = 12 * 60 * 60;
const REMEMBERED_SESSION_SECONDS: i64 = 30 * 24 * 60 * 60;

pub async fn register(pool: &SqlitePool, input: Registration) -> anyhow::Result<AuthSession> {
    let username = input.username.trim().to_owned();
    ensure!(valid_username(&username), "Tên tài khoản phải dài 3–32 ký tự, chỉ dùng chữ, số, dấu chấm, gạch dưới hoặc gạch ngang");
    ensure!(input.password.len() >= 12 && input.password.len() <= 128, "Mật khẩu tài khoản mới phải dài từ 12 đến 128 ký tự");

    let password = input.password;
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&password))
        .await.context("password hashing task failed")??;
    let id = uuid::Uuid::new_v4().to_string();
    let mut tx = pool.begin().await?;
    sqlx::query("INSERT INTO users (id,username,password_hash,role) VALUES (?,?,?,'teacher')")
        .bind(&id).bind(&username).bind(password_hash).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO activity_log (actor,action,subject) VALUES (?,'user_registered',?)")
        .bind(&username).bind(&username).execute(&mut *tx).await?;
    tx.commit().await?;
    let user = AuthUser { id, username, role: UserRole::Teacher };
    create_session(pool, user, false).await
}

pub async fn authenticate(pool: &SqlitePool, username: &str, password: &str, remember: bool) -> anyhow::Result<Option<AuthSession>> {
    let row = sqlx::query("SELECT id,username,password_hash,role FROM users WHERE username=? COLLATE NOCASE")
        .bind(username.trim()).fetch_optional(pool).await?;
    let Some(row) = row else {
        // Perform the same password work for unknown usernames to reduce account enumeration by timing.
        let password = password.to_owned();
        let _ = tokio::task::spawn_blocking(move || verify_password(&password,
            "pbkdf2-sha256$600000$ff4f943f7d724ed57c72bf2e77805aab$bac3eaa8ba0eac350159fed6ab574731cc0904349724235c9ad427b9e43b69b8"))
            .await;
        return Ok(None);
    };
    let id: String = row.try_get("id")?;
    let username: String = row.try_get("username")?;
    let stored_hash: String = row.try_get("password_hash")?;
    let role: String = row.try_get("role")?;
    let password = password.to_owned();
    let valid = tokio::task::spawn_blocking(move || verify_password(&password, &stored_hash))
        .await.context("password verification task failed")?;
    if !valid { return Ok(None); }
    let role = parse_role(&role).context("invalid user role in database")?;
    create_session(pool, AuthUser { id, username, role }, remember).await.map(Some)
}

pub async fn validate_session(pool: &SqlitePool, token: &str) -> anyhow::Result<Option<AuthUser>> {
    if token.len() != 64 || !token.bytes().all(|c| c.is_ascii_hexdigit()) { return Ok(None); }
    let digest = token_digest(token);
    let row = sqlx::query("SELECT u.id,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? LIMIT 1")
        .bind(digest).bind(unix_time()).fetch_optional(pool).await?;
    row.map(|r| {
        let role: String = r.try_get("role")?;
        Ok(AuthUser { id:r.try_get("id")?, username:r.try_get("username")?, role:parse_role(&role).context("invalid user role in database")? })
    }).transpose()
}

pub async fn revoke_session(pool: &SqlitePool, token: &str) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM sessions WHERE token_hash=?").bind(token_digest(token)).execute(pool).await?;
    Ok(())
}

async fn create_session(pool: &SqlitePool, user: AuthUser, remember: bool) -> anyhow::Result<AuthSession> {
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let expires_at = unix_time() + if remember { REMEMBERED_SESSION_SECONDS } else { SESSION_SECONDS };
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at<=?").bind(unix_time()).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)")
        .bind(token_digest(&token)).bind(&user.id).bind(expires_at).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(AuthSession { token, user })
}

fn parse_role(value: &str) -> Option<UserRole> {
    match value { "admin" => Some(UserRole::Admin), "teacher" => Some(UserRole::Teacher), _ => None }
}

fn valid_username(value: &str) -> bool {
    (3..=32).contains(&value.len()) && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

fn hash_password(password: &str) -> anyhow::Result<String> {
    let salt = uuid::Uuid::new_v4().simple().to_string();
    let salt_bytes = decode_hex(&salt)?;
    let derived = pbkdf2_sha256(password.as_bytes(), &salt_bytes, ITERATIONS);
    Ok(format!("pbkdf2-sha256${ITERATIONS}${salt}${}", encode_hex(&derived)))
}

fn verify_password(password: &str, encoded: &str) -> bool {
    let mut parts = encoded.split('$');
    if parts.next() != Some("pbkdf2-sha256") { return false; }
    let Some(iterations) = parts.next().and_then(|v| v.parse::<u32>().ok()) else { return false; };
    if !(100_000..=1_000_000).contains(&iterations) { return false; }
    let (Some(salt), Some(expected), None) = (parts.next(), parts.next(), parts.next()) else { return false; };
    let (Ok(salt), Ok(expected)) = (decode_hex(salt), decode_hex(expected)) else { return false; };
    if expected.len() != 32 { return false; }
    let actual = pbkdf2_sha256(password.as_bytes(), &salt, iterations);
    actual.iter().zip(expected).fold(0_u8, |diff, (a, b)| diff | (*a ^ b)) == 0
}

fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut first_block = Vec::with_capacity(salt.len() + 4);
    first_block.extend_from_slice(salt);
    first_block.extend_from_slice(&[0, 0, 0, 1]);
    let mut u = hmac_sha256(password, &first_block);
    let mut result = u;
    for _ in 1..iterations {
        u = hmac_sha256(password, &u);
        for (out, byte) in result.iter_mut().zip(u) { *out ^= byte; }
    }
    result
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut key_block = [0_u8; 64];
    if key.len() > 64 {
        let digest = Sha256::digest(key);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else { key_block[..key.len()].copy_from_slice(key); }
    let mut inner_pad = [0x36_u8; 64];
    let mut outer_pad = [0x5c_u8; 64];
    for i in 0..64 { inner_pad[i] ^= key_block[i]; outer_pad[i] ^= key_block[i]; }
    let mut inner = Sha256::new();
    inner.update(inner_pad);
    inner.update(message);
    let inner_hash = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(outer_pad);
    outer.update(inner_hash);
    outer.finalize().into()
}

fn token_digest(token: &str) -> String { encode_hex(&Sha256::digest(token.as_bytes())) }
fn encode_hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }
fn decode_hex(value: &str) -> anyhow::Result<Vec<u8>> {
    ensure!(value.len() % 2 == 0, "invalid hex length");
    value.as_bytes().chunks_exact(2).map(|pair| {
        let high = (pair[0] as char).to_digit(16).context("invalid hex")?;
        let low = (pair[1] as char).to_digit(16).context("invalid hex")?;
        Ok(((high << 4) | low) as u8)
    }).collect()
}

fn unix_time() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64 }
