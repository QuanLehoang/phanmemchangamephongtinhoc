use anyhow::Context;
use sac_core::{Activity, Computer, ComputerInput, ComputerStatus, DashboardSummary, Room, RoomInput};
use sqlx::{sqlite::{SqliteConnectOptions, SqlitePoolOptions}, Row, SqlitePool};
use sha2::{Digest, Sha256};
use std::{str::FromStr, time::Duration};

pub mod auth;
pub mod endpoints;

pub async fn connect(database_url: &str) -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::from_str(database_url)?.create_if_missing(true).foreign_keys(true);
    let pool = SqlitePoolOptions::new().max_connections(5).acquire_timeout(Duration::from_secs(5)).connect_with(options).await?;
    sqlx::migrate!("../../migrations").run(&pool).await.context("database migrations failed")?;
    endpoints::seed_default_game_blocklist(&pool).await?;
    Ok(pool)
}

pub async fn list_computers(pool: &SqlitePool) -> anyhow::Result<Vec<Computer>> {
    let rows = sqlx::query("SELECT id, hostname, ip_address, windows_user, operating_system, cpu, memory_gb, disk_gb, room, status, last_seen, last_inventory_at, policy_status FROM computers ORDER BY hostname")
        .fetch_all(pool).await?;
    rows.into_iter().map(|r| Ok(Computer {
        id:r.try_get("id")?, hostname:r.try_get("hostname")?, ip_address:r.try_get("ip_address")?, windows_user:r.try_get("windows_user")?,
        operating_system:r.try_get("operating_system")?, cpu:r.try_get("cpu")?, memory_gb:r.try_get("memory_gb")?, disk_gb:r.try_get("disk_gb")?,
        room:r.try_get("room")?, status:if r.try_get::<String,_>("status")? == "online" {ComputerStatus::Online} else {ComputerStatus::Offline},
        last_seen:r.try_get::<Option<String>,_>("last_seen")?.and_then(|v|parse_timestamp(&v)),
        last_inventory_at:r.try_get::<Option<String>,_>("last_inventory_at")?.and_then(|v|parse_timestamp(&v)),
        policy_status:r.try_get("policy_status")?,
    })).collect()
}

pub async fn add_computer(pool: &SqlitePool, input: ComputerInput) -> anyhow::Result<Computer> {
    let hostname=input.hostname.trim().to_owned();
    anyhow::ensure!(!hostname.is_empty() && hostname.len() <= 128, "hostname must be 1–128 characters");
    let room=input.room.as_deref().map(str::trim).filter(|v|!v.is_empty());
    if let Some(name)=room {
        let exists=sqlx::query("SELECT 1 FROM rooms WHERE name = ? COLLATE NOCASE").bind(name).fetch_optional(pool).await?.is_some();
        anyhow::ensure!(exists,"Phòng máy không tồn tại");
    }
    let id=uuid::Uuid::new_v4().to_string();
    let mut tx=pool.begin().await?;
    sqlx::query("INSERT INTO computers (id, hostname, ip_address, windows_user, operating_system, cpu, memory_gb, disk_gb, room, status, policy_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'offline', 'not_assigned')")
        .bind(&id).bind(&hostname).bind(input.ip_address).bind(input.windows_user).bind(input.operating_system).bind(input.cpu).bind(input.memory_gb).bind(input.disk_gb).bind(room).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO activity_log (action, subject) VALUES ('computer_added', ?)").bind(&hostname).execute(&mut *tx).await?;
    tx.commit().await?;
    get_computer(pool, &id).await
}

pub async fn get_computer(pool:&SqlitePool, id:&str)->anyhow::Result<Computer>{
    list_computers(pool).await?.into_iter().find(|c|c.id==id).context("computer not found")
}

pub async fn list_rooms(pool:&SqlitePool)->anyhow::Result<Vec<Room>>{
    let rows=sqlx::query("SELECT r.id,r.name,count(c.id) AS computer_count FROM rooms r LEFT JOIN computers c ON c.room=r.name COLLATE NOCASE GROUP BY r.id,r.name ORDER BY r.name COLLATE NOCASE").fetch_all(pool).await?;
    rows.into_iter().map(|r|Ok(Room{id:r.try_get("id")?,name:r.try_get("name")?,computer_count:r.try_get("computer_count")?,join_code:None})).collect()
}

pub async fn add_room(pool:&SqlitePool,input:RoomInput)->anyhow::Result<Room>{
    let name=input.name.trim().to_owned();
    anyhow::ensure!(!name.is_empty()&&name.chars().count()<=80,"Tên phòng phải có từ 1 đến 80 ký tự");
    let id=uuid::Uuid::new_v4().to_string();
    let mut tx=pool.begin().await?;
    let (join_code,join_hash)=loop {
        let code=format!("{:010}",uuid::Uuid::new_v4().as_u128()%10_000_000_000u128);
        let hash=hash_room_code(&code);
        if sqlx::query_scalar::<_,i64>("SELECT count(*) FROM rooms WHERE join_code_hash=?").bind(&hash).fetch_one(&mut *tx).await?==0 {break (code,hash)}
    };
    sqlx::query("INSERT INTO rooms (id,name,join_code_hash) VALUES (?,?,?)").bind(&id).bind(&name).bind(join_hash).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO activity_log (action,subject) VALUES ('room_added',?)").bind(&name).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Room{id,name,computer_count:0,join_code:Some(join_code)})
}

pub async fn rotate_room_code(pool:&SqlitePool,id:&str)->anyhow::Result<Option<String>>{
    let mut tx=pool.begin().await?;
    let exists=sqlx::query_scalar::<_,String>("SELECT name FROM rooms WHERE id=?").bind(id).fetch_optional(&mut *tx).await?;
    let Some(name)=exists else { tx.rollback().await?; return Ok(None) };
    let (code,hash)=loop {
        let code=format!("{:010}",uuid::Uuid::new_v4().as_u128()%10_000_000_000u128);
        let hash=hash_room_code(&code);
        if sqlx::query_scalar::<_,i64>("SELECT count(*) FROM rooms WHERE join_code_hash=? AND id<>?").bind(&hash).bind(id).fetch_one(&mut *tx).await?==0 {break (code,hash)}
    };
    sqlx::query("UPDATE rooms SET join_code_hash=? WHERE id=?").bind(hash).bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO activity_log(action,subject) VALUES('room_join_code_rotated',?)").bind(name).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Some(code))
}

pub async fn room_code_exists(pool:&SqlitePool,code:&str)->anyhow::Result<bool>{
    if code.len()!=10 || !code.bytes().all(|b|b.is_ascii_digit()){return Ok(false)}
    Ok(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM rooms WHERE join_code_hash=?").bind(hash_room_code(code)).fetch_one(pool).await?>0)
}

fn hash_room_code(code:&str)->String{hex::encode(Sha256::digest(code.as_bytes()))}

pub async fn delete_room(pool:&SqlitePool,id:&str)->anyhow::Result<bool>{
    let mut tx=pool.begin().await?;
    let room=sqlx::query("SELECT name FROM rooms WHERE id=?").bind(id).fetch_optional(&mut *tx).await?;
    if let Some(row)=room{
        let name:String=row.try_get("name")?;
        sqlx::query("UPDATE computers SET room=NULL WHERE room=? COLLATE NOCASE").bind(&name).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM rooms WHERE id=?").bind(id).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO activity_log (action,subject) VALUES ('room_removed',?)").bind(&name).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(true)
    }else{tx.rollback().await?;Ok(false)}
}

pub async fn update_computer_room(pool:&SqlitePool,id:&str,room:Option<&str>)->anyhow::Result<Computer>{
    let mut tx=pool.begin().await?;
    let room=room.map(str::trim).filter(|v|!v.is_empty());
    if let Some(name)=room{
        let exists=sqlx::query("SELECT 1 FROM rooms WHERE name=? COLLATE NOCASE").bind(name).fetch_optional(&mut *tx).await?.is_some();
        anyhow::ensure!(exists,"Phòng máy không tồn tại");
    }
    let row=sqlx::query("SELECT hostname FROM computers WHERE id=?").bind(id).fetch_optional(&mut *tx).await?.context("computer not found")?;
    let hostname:String=row.try_get("hostname")?;
    sqlx::query("UPDATE computers SET room=? WHERE id=?").bind(room).bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO activity_log (action,subject) VALUES ('computer_room_updated',?)").bind(&hostname).execute(&mut *tx).await?;
    tx.commit().await?;
    let computer=get_computer(pool,id).await?;
    Ok(computer)
}

pub async fn delete_computer(pool:&SqlitePool, id:&str)->anyhow::Result<bool>{
    let mut tx=pool.begin().await?;
    let row=sqlx::query("SELECT hostname FROM computers WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    if let Some(row)=row {
        let hostname:String=row.try_get("hostname")?;
        sqlx::query("DELETE FROM computers WHERE id = ?").bind(id).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO activity_log (action, subject) VALUES ('computer_removed', ?)").bind(hostname).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(true)
    } else { tx.rollback().await?;Ok(false) }
}

pub async fn dashboard(pool:&SqlitePool)->anyhow::Result<DashboardSummary>{
    let stale = sqlx::query("SELECT id,hostname FROM computers WHERE status='online' AND julianday(last_seen) < julianday('now','-2 minutes')").fetch_all(pool).await?;
    if !stale.is_empty() {
        let mut tx = pool.begin().await?;
        for row in stale {
            let id: String = row.try_get("id")?; let hostname: String = row.try_get("hostname")?;
            sqlx::query("UPDATE computers SET status='offline' WHERE id=? AND status='online'").bind(&id).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO device_events(computer_id,event_type,severity,summary) VALUES(?,'agent_disconnected','warning','Agent mất kết nối quá 2 phút')").bind(&id).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO activity_log(action,subject) VALUES('agent_disconnected',?)").bind(hostname).execute(&mut *tx).await?;
        }
        tx.commit().await?;
    }
    let c=sqlx::query("SELECT count(*) total, coalesce(sum(status='online'),0) online FROM computers").fetch_one(pool).await?;
    let apps=sqlx::query("SELECT count(DISTINCT name COLLATE NOCASE) total FROM computer_applications WHERE is_installed=1").fetch_one(pool).await?;
    let downloads=sqlx::query("SELECT coalesce((SELECT count(*) FROM download_requests WHERE status='pending'),0)+coalesce((SELECT count(*) FROM application_requests WHERE status='pending'),0) pending, coalesce((SELECT count(*) FROM download_requests WHERE scan_status='threat' AND status='pending'),0) threats").fetch_one(pool).await?;
    let events=sqlx::query("SELECT count(*) total FROM device_events WHERE severity IN ('warning','critical') AND acknowledged_at IS NULL").fetch_one(pool).await?;
    let violations=sqlx::query("SELECT count(*) total FROM computers WHERE policy_status='violation'").fetch_one(pool).await?;
    let rows=sqlx::query("SELECT id, action, subject, created_at FROM activity_log ORDER BY id DESC LIMIT 8").fetch_all(pool).await?;
    let recent_activity=rows.into_iter().map(|r| {let created:String=r.try_get("created_at")?;Ok(Activity{id:r.try_get("id")?,action:r.try_get("action")?,subject:r.try_get("subject")?,created_at:parse_timestamp(&created).unwrap_or_else(chrono::Utc::now)})}).collect::<anyhow::Result<Vec<_>>>()?;
    let total:i64=c.try_get("total")?; let online:i64=c.try_get("online")?;
    Ok(DashboardSummary{total_computers:total,online_computers:online,offline_computers:total-online,
        detected_apps:apps.try_get("total")?,pending_apps:downloads.try_get("pending")?,security_alerts:downloads.try_get::<i64,_>("threats")?+events.try_get::<i64,_>("total")?,policy_violations:violations.try_get("total")?,recent_activity})
}

fn parse_timestamp(value: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(value).ok().map(|v| v.with_timezone(&chrono::Utc))
        .or_else(|| chrono::NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S").ok().map(|v| v.and_utc()))
}

pub mod screen;
