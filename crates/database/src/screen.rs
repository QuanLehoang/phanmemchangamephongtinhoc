use anyhow::{Context, bail};
use chrono::{Duration, Utc};
use sac_core::{ScreenControlCommand, ScreenSession};
use sqlx::{Row, SqlitePool};
use sha2::{Digest, Sha256};

pub async fn authenticate_screen_client(pool:&SqlitePool,token:&str)->anyhow::Result<Option<(String,String)>>{
    let hash=format!("{:x}",Sha256::digest(token.as_bytes()));
    let row=sqlx::query("SELECT c.id,c.hostname FROM screen_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=?")
        .bind(hash).fetch_optional(pool).await?;
    row.map(|r|Ok((r.try_get("id")?,r.try_get("hostname")?))).transpose()
}

pub async fn authenticate_student_client(pool:&SqlitePool,token:&str)->anyhow::Result<Option<(String,String)>>{
    let hash=format!("{:x}",Sha256::digest(token.as_bytes()));
    let row=sqlx::query("SELECT c.id,c.hostname FROM student_device_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=?")
        .bind(hash).fetch_optional(pool).await?;
    row.map(|r|Ok((r.try_get("id")?,r.try_get("hostname")?))).transpose()
}

pub async fn create_session(pool: &SqlitePool, computer_id: &str, teacher_id: &str, mode: &str) -> anyhow::Result<ScreenSession> {
    anyhow::ensure!(matches!(mode, "view" | "control"), "Chế độ chia sẻ không hợp lệ");
    let id = uuid::Uuid::new_v4().to_string();
    let created = Utc::now();
    let expires = created + Duration::minutes(30);
    let expires_at = expires.to_rfc3339();
    let mut tx = pool.begin().await?;
    let exists = sqlx::query_scalar::<_, String>("SELECT id FROM computers WHERE id=?")
        .bind(computer_id).fetch_optional(&mut *tx).await?.context("computer not found")?;
    let occupied = sqlx::query_scalar::<_,i64>("SELECT count(*) FROM screen_sessions WHERE computer_id=? AND teacher_id<>? AND status IN ('pending','active') AND expires_at>?")
        .bind(computer_id).bind(teacher_id).bind(created.to_rfc3339()).fetch_one(&mut *tx).await?;
    anyhow::ensure!(occupied==0,"Máy đang có phiên chia sẻ do giáo viên khác tạo");
    let teacher = sqlx::query_scalar::<_, String>("SELECT username FROM users WHERE id=?")
        .bind(teacher_id).fetch_one(&mut *tx).await?;
    // One live teacher session per endpoint; expired sessions are closed before replacement.
    sqlx::query("UPDATE screen_sessions SET status='ended',ended_at=? WHERE computer_id=? AND status IN ('pending','active')")
        .bind(created.to_rfc3339()).bind(&exists).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM screen_commands WHERE session_id IN (SELECT id FROM screen_sessions WHERE status='ended' OR expires_at<=?)")
        .bind(created.to_rfc3339()).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO screen_sessions(id,computer_id,teacher_id,mode,status,created_at,expires_at) VALUES(?,?,?,?,'pending',?,?)")
        .bind(&id).bind(computer_id).bind(teacher_id).bind(mode).bind(created.to_rfc3339()).bind(&expires_at).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO activity_log(actor,action,subject) VALUES(?,'screen_session_requested',?)")
        .bind(teacher).bind(computer_id).execute(&mut *tx).await?;
    tx.commit().await?;
    get_session(pool, &id).await
}

pub async fn list_sessions(pool: &SqlitePool, teacher_id: &str) -> anyhow::Result<Vec<ScreenSession>> {
    let rows = sqlx::query("SELECT s.id,s.computer_id,c.hostname,c.room,u.username AS teacher,s.mode,s.status,s.created_at,s.expires_at FROM screen_sessions s JOIN computers c ON c.id=s.computer_id JOIN users u ON u.id=s.teacher_id WHERE s.teacher_id=? AND s.status IN ('pending','active') AND s.expires_at>? ORDER BY s.created_at DESC")
        .bind(teacher_id).bind(Utc::now().to_rfc3339()).fetch_all(pool).await?;
    rows.into_iter().map(row_to_session).collect()
}

pub async fn agent_sessions(pool: &SqlitePool, computer_id: &str) -> anyhow::Result<Vec<ScreenSession>> {
    let rows = sqlx::query("SELECT s.id,s.computer_id,c.hostname,c.room,u.username AS teacher,s.mode,s.status,s.created_at,s.expires_at FROM screen_sessions s JOIN computers c ON c.id=s.computer_id JOIN users u ON u.id=s.teacher_id WHERE s.computer_id=? AND s.status IN ('pending','active') AND s.expires_at>? ORDER BY s.created_at DESC")
        .bind(computer_id).bind(Utc::now().to_rfc3339()).fetch_all(pool).await?;
    rows.into_iter().map(row_to_session).collect()
}

pub async fn decide_session(pool: &SqlitePool, computer_id: &str, session_id: &str, accepted: bool) -> anyhow::Result<()> {
    let status = if accepted { "active" } else { "denied" };
    let now = Utc::now().to_rfc3339();
    let result = sqlx::query("UPDATE screen_sessions SET status=?,ended_at=CASE WHEN ?='denied' THEN ? ELSE ended_at END WHERE id=? AND computer_id=? AND status='pending' AND expires_at>?")
        .bind(status).bind(status).bind(&now).bind(session_id).bind(computer_id).bind(&now).execute(pool).await?;
    anyhow::ensure!(result.rows_affected() == 1, "Yêu cầu chia sẻ đã hết hạn hoặc được xử lý");
    Ok(())
}

pub async fn end_session(pool: &SqlitePool, teacher_id: &str, session_id: &str) -> anyhow::Result<bool> {
    let result = sqlx::query("UPDATE screen_sessions SET status='ended',ended_at=? WHERE id=? AND teacher_id=? AND status IN ('pending','active')")
        .bind(Utc::now().to_rfc3339()).bind(session_id).bind(teacher_id).execute(pool).await?;
    if result.rows_affected()==1 { sqlx::query("DELETE FROM screen_commands WHERE session_id=?").bind(session_id).execute(pool).await?; }
    Ok(result.rows_affected() == 1)
}

pub async fn agent_can_stream(pool: &SqlitePool, computer_id: &str, session_id: &str) -> anyhow::Result<bool> {
    Ok(sqlx::query_scalar::<_, i64>("SELECT count(*) FROM screen_sessions WHERE id=? AND computer_id=? AND status='active' AND expires_at>?")
        .bind(session_id).bind(computer_id).bind(Utc::now().to_rfc3339()).fetch_one(pool).await? > 0)
}

pub async fn add_control_command(pool: &SqlitePool, teacher_id: &str, session_id: &str, command: ScreenControlCommand) -> anyhow::Result<String> {
    validate_command(&command)?;
    let active = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM screen_sessions WHERE id=? AND teacher_id=? AND mode='control' AND status='active' AND expires_at>?")
        .bind(session_id).bind(teacher_id).bind(Utc::now().to_rfc3339()).fetch_one(pool).await? > 0;
    anyhow::ensure!(active, "Phiên điều khiển chưa được học sinh cấp quyền");
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO screen_commands(id,session_id,command_json) VALUES(?,?,?)")
        .bind(&id).bind(session_id).bind(serde_json::to_string(&command)?).execute(pool).await?;
    Ok(id)
}

pub async fn take_control_commands(pool: &SqlitePool, computer_id: &str, session_id: &str) -> anyhow::Result<Vec<(String, ScreenControlCommand)>> {
    let mut tx = pool.begin().await?;
    let active = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM screen_sessions WHERE id=? AND computer_id=? AND mode='control' AND status='active' AND expires_at>?")
        .bind(session_id).bind(computer_id).bind(Utc::now().to_rfc3339()).fetch_one(&mut *tx).await? > 0;
    if !active { bail!("Phiên điều khiển không còn hiệu lực"); }
    let rows = sqlx::query("SELECT id,command_json FROM screen_commands WHERE session_id=? AND delivered_at IS NULL ORDER BY created_at LIMIT 50")
        .bind(session_id).fetch_all(&mut *tx).await?;
    let mut commands = Vec::with_capacity(rows.len());
    for row in rows {
        let id: String = row.try_get("id")?;
        let command: ScreenControlCommand = serde_json::from_str(&row.try_get::<String,_>("command_json")?)?;
        commands.push((id, command));
    }
    if !commands.is_empty() {
        let now = Utc::now().to_rfc3339();
        for (id, _) in &commands {
            sqlx::query("UPDATE screen_commands SET delivered_at=? WHERE id=? AND delivered_at IS NULL").bind(&now).bind(id).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok(commands)
}

pub async fn get_session(pool: &SqlitePool, id: &str) -> anyhow::Result<ScreenSession> {
    let row = sqlx::query("SELECT s.id,s.computer_id,c.hostname,c.room,u.username AS teacher,s.mode,s.status,s.created_at,s.expires_at FROM screen_sessions s JOIN computers c ON c.id=s.computer_id JOIN users u ON u.id=s.teacher_id WHERE s.id=?")
        .bind(id).fetch_one(pool).await?;
    row_to_session(row)
}

pub async fn teacher_owns_active_session(pool: &SqlitePool, teacher_id: &str, computer_id: &str) -> anyhow::Result<Option<(String,String)>> {
    let row = sqlx::query("SELECT id,mode FROM screen_sessions WHERE teacher_id=? AND computer_id=? AND status='active' AND expires_at>? ORDER BY created_at DESC LIMIT 1")
        .bind(teacher_id).bind(computer_id).bind(Utc::now().to_rfc3339()).fetch_optional(pool).await?;
    row.map(|r| Ok((r.try_get("id")?, r.try_get("mode")?))).transpose()
}

fn row_to_session(row: sqlx::sqlite::SqliteRow) -> anyhow::Result<ScreenSession> {
    Ok(ScreenSession {
        id: row.try_get("id")?, computer_id: row.try_get("computer_id")?, hostname: row.try_get("hostname")?,
        room: row.try_get("room")?, teacher: row.try_get("teacher")?, mode: row.try_get("mode")?, status: row.try_get("status")?,
        created_at: row.try_get("created_at")?, expires_at: row.try_get("expires_at")?,
    })
}

fn validate_command(command: &ScreenControlCommand) -> anyhow::Result<()> {
    match command.kind.as_str() {
        "move" => anyhow::ensure!(command.x.is_some_and(|v|v<=10000) && command.y.is_some_and(|v|v<=10000), "Tọa độ điều khiển không hợp lệ"),
        "click" => anyhow::ensure!(matches!(command.button.as_deref(),Some("left"|"right")), "Nút chuột không hợp lệ"),
        "key" => anyhow::ensure!(command.key.as_deref().is_some_and(|v|matches!(v,"ENTER"|"ESC"|"TAB"|"SPACE"|"UP"|"DOWN"|"LEFT"|"RIGHT"|"BACKSPACE"|"CTRL"|"ALT"|"SHIFT")), "Phím điều khiển không được hỗ trợ"),
        "scroll" => anyhow::ensure!(command.delta.is_some_and(|v|v.abs()<=1200), "Lệnh cuộn không hợp lệ"),
        _ => bail!("Loại lệnh điều khiển không hợp lệ"),
    }
    Ok(())
}
