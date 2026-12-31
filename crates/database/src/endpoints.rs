use anyhow::{Context, bail};
use chrono::{DateTime, NaiveDateTime, Utc};
use sac_core::{
    AgentApplicationPolicy, AgentDecision, AgentDownloadReport, AgentEventInput, AgentHeartbeat,
    AgentInstalledApplication, ApplicationPolicy, ApplicationPolicyInput, ApplicationRequest,
    ApplicationRequestInput, DetectedGame, DeviceEnrollment, DeviceEnrollmentInput, DeviceEvent, DownloadRequest, InstalledApplication, UserRole,
};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqliteConnection, SqlitePool};

pub async fn issue_token(pool: &SqlitePool, computer_id: &str, actor_id: &str) -> anyhow::Result<(String,String)> {
    let mut tx = pool.begin().await?;
    let exists = sqlx::query("SELECT 1 FROM computers WHERE id=?").bind(computer_id).fetch_optional(&mut *tx).await?.is_some();
    anyhow::ensure!(exists, "computer not found");
    let tokens = replace_installation_tokens(&mut tx, computer_id).await?;
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'agent_token_issued',hostname FROM users,computers WHERE users.id=? AND computers.id=?")
        .bind(actor_id).bind(computer_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((tokens.agent_token, tokens.screen_token))
}

async fn replace_installation_tokens(connection: &mut SqliteConnection, computer_id: &str) -> anyhow::Result<sac_core::AgentProvisioningTokens> {
    let agent_token = new_device_token();
    let screen_token = new_device_token();
    sqlx::query("INSERT INTO agent_tokens(computer_id,token_hash) VALUES(?,?) ON CONFLICT(computer_id) DO UPDATE SET token_hash=excluded.token_hash, created_at=datetime('now')")
        .bind(computer_id).bind(token_hash(&agent_token)).execute(&mut *connection).await?;
    sqlx::query("INSERT INTO screen_tokens(computer_id,token_hash) VALUES(?,?) ON CONFLICT(computer_id) DO UPDATE SET token_hash=excluded.token_hash, created_at=datetime('now')")
        .bind(computer_id).bind(token_hash(&screen_token)).execute(&mut *connection).await?;
    Ok(sac_core::AgentProvisioningTokens { agent_token, screen_token })
}

pub async fn issue_student_token(pool:&SqlitePool,computer_id:&str,actor_id:&str)->anyhow::Result<String>{
    let mut tx = pool.begin().await?;
    let hostname=sqlx::query_scalar::<_,String>("SELECT hostname FROM computers WHERE id=?").bind(computer_id).fetch_optional(&mut *tx).await?.context("computer not found")?;
    let token = replace_device_code(&mut tx, computer_id).await?;
    sqlx::query("INSERT INTO activity_log(actor,action,subject) VALUES((SELECT username FROM users WHERE id=?),'student_token_issued',?)")
        .bind(actor_id).bind(hostname).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(token)
}

fn new_device_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

async fn replace_device_code(connection: &mut SqliteConnection, computer_id: &str) -> anyhow::Result<String> {
    let code = new_device_token();
    sqlx::query("INSERT INTO student_device_tokens(computer_id,token_hash) VALUES(?,?) ON CONFLICT(computer_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=datetime('now')")
        .bind(computer_id).bind(token_hash(&code)).execute(connection).await?;
    Ok(code)
}

pub async fn provision_device(pool: &SqlitePool, code: &str, hostname: &str, actor_id: &str) -> anyhow::Result<Option<sac_core::AgentProvisioningTokens>> {
    let code = code.trim();
    if code.len() != 64 || !code.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(None);
    }
    let mut tx = pool.begin().await?;
    let computer_id = sqlx::query_scalar::<_, String>(
        "SELECT c.id FROM student_device_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=? AND c.hostname=? COLLATE NOCASE",
    )
        .bind(token_hash(code)).bind(hostname.trim()).fetch_optional(&mut *tx).await?;
    let Some(computer_id) = computer_id else { return Ok(None) };
    let tokens = replace_installation_tokens(&mut tx, &computer_id).await?;
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'agent_token_issued',hostname FROM users,computers WHERE users.id=? AND computers.id=?")
        .bind(actor_id).bind(&computer_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Some(tokens))
}

pub async fn enroll_device(pool: &SqlitePool, input: DeviceEnrollmentInput) -> anyhow::Result<DeviceEnrollment> {
    let mut tx = pool.begin().await?;
    let enrollment = enroll_device_with_code(&mut tx, input).await?;
    let tokens = replace_installation_tokens(&mut tx, &enrollment.computer_id).await?;
    tx.commit().await?;
    Ok(DeviceEnrollment {
        computer_id: enrollment.computer_id,
        hostname: enrollment.hostname,
        room: enrollment.room,
        agent_token: tokens.agent_token,
        screen_token: tokens.screen_token,
        student_token: enrollment.device_code,
    })
}

pub async fn enroll_with_code(pool: &SqlitePool, input: DeviceEnrollmentInput) -> anyhow::Result<sac_core::DeviceCodeEnrollment> {
    let mut tx = pool.begin().await?;
    let enrollment = enroll_device_with_code(&mut tx, input).await?;
    tx.commit().await?;
    Ok(enrollment)
}

async fn enroll_device_with_code(connection: &mut SqliteConnection, input: DeviceEnrollmentInput) -> anyhow::Result<sac_core::DeviceCodeEnrollment> {
    let code=input.room_code.trim();
    anyhow::ensure!(code.len()==10&&code.bytes().all(|b|b.is_ascii_digit()),"Mã phòng phải gồm 10 chữ số");
    let hostname=input.hostname.trim().to_owned();
    anyhow::ensure!(!hostname.is_empty()&&hostname.chars().count()<=128,"Tên máy phải dài từ 1 đến 128 ký tự");
    let code_hash=token_hash(code);
    let room=sqlx::query("SELECT name FROM rooms WHERE join_code_hash=?").bind(code_hash).fetch_optional(&mut *connection).await?.context("Mã phòng không hợp lệ hoặc đã được đổi")?;
    let room_name:String=room.try_get("name")?;
    let existing=sqlx::query("SELECT id,room FROM computers WHERE hostname=? COLLATE NOCASE").bind(&hostname).fetch_optional(&mut *connection).await?;
    let computer_id=if let Some(row)=existing {
        let current_room:Option<String>=row.try_get("room")?;
        anyhow::ensure!(current_room.as_deref().is_none_or(|value|value.eq_ignore_ascii_case(&room_name)),"Tên máy này đã được đăng ký trong phòng khác");
        let id:String=row.try_get("id")?;
        sqlx::query("UPDATE computers SET room=? WHERE id=?").bind(&room_name).bind(&id).execute(&mut *connection).await?;
        id
    } else {
        let id=uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO computers(id,hostname,room,status,policy_status) VALUES(?,?,?,'offline','not_assigned')").bind(&id).bind(&hostname).bind(&room_name).execute(&mut *connection).await?;
        id
    };
    let device_code = replace_device_code(connection, &computer_id).await?;
    sqlx::query("INSERT INTO activity_log(action,subject) VALUES('device_enrolled',?)").bind(&hostname).execute(connection).await?;
    Ok(sac_core::DeviceCodeEnrollment { computer_id, hostname, room: room_name, device_code })
}

pub async fn authenticate_agent(pool: &SqlitePool, token: &str) -> anyhow::Result<Option<(String, String)>> {
    let hash = token_hash(token);
    let row = sqlx::query("SELECT c.id,c.hostname FROM agent_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=?")
        .bind(hash).fetch_optional(pool).await?;
    row.map(|r| Ok((r.try_get("id")?, r.try_get("hostname")?))).transpose()
}

pub async fn heartbeat(pool: &SqlitePool, computer_id: &str, input: AgentHeartbeat) -> anyhow::Result<()> {
    let old = sqlx::query("SELECT hostname,ip_address,windows_user,operating_system,cpu,memory_gb,disk_gb,status FROM computers WHERE id=?")
        .bind(computer_id).fetch_optional(pool).await?.context("computer not found")?;
    let old_hostname: String = old.try_get("hostname")?;
    let was_online = old.try_get::<String,_>("status")? == "online";
    anyhow::ensure!(input.hostname.trim().eq_ignore_ascii_case(&old_hostname), "agent hostname does not match enrolled computer");
    let mut changes = Vec::new();
    macro_rules! changed { ($field:literal, $new:expr) => { if let Some(value) = $new.as_ref() { if old.try_get::<Option<String>,_>($field)?.as_ref() != Some(value) { changes.push($field); } } }; }
    changed!("ip_address", input.ip_address);
    changed!("windows_user", input.windows_user);
    changed!("operating_system", input.operating_system);
    changed!("cpu", input.cpu);
    if input.memory_gb.is_some() && old.try_get::<Option<f64>,_>("memory_gb")? != input.memory_gb { changes.push("memory_gb"); }
    if input.disk_gb.is_some() && old.try_get::<Option<f64>,_>("disk_gb")? != input.disk_gb { changes.push("disk_gb"); }
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE computers SET ip_address=coalesce(?,ip_address),windows_user=coalesce(?,windows_user),operating_system=coalesce(?,operating_system),cpu=coalesce(?,cpu),memory_gb=coalesce(?,memory_gb),disk_gb=coalesce(?,disk_gb),status='online',last_seen=? WHERE id=?")
        .bind(input.ip_address).bind(input.windows_user).bind(input.operating_system).bind(input.cpu).bind(input.memory_gb).bind(input.disk_gb)
        .bind(Utc::now().to_rfc3339()).bind(computer_id).execute(&mut *tx).await?;
    if !changes.is_empty() {
        let detail = format!("Thay đổi thông tin máy: {}", changes.join(", "));
        sqlx::query("INSERT INTO device_events(computer_id,event_type,severity,summary,details) VALUES(?,'inventory_changed','info',?,?)")
            .bind(computer_id).bind(&detail).bind(serde_json::to_string(&changes)?).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO activity_log(action,subject) VALUES('inventory_changed',?)").bind(&old_hostname).execute(&mut *tx).await?;
    }
    if !was_online {
        sqlx::query("INSERT INTO device_events(computer_id,event_type,severity,summary) VALUES(?,'agent_reconnected','info','Agent đã kết nối lại')").bind(computer_id).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO activity_log(action,subject) VALUES('agent_reconnected',?)").bind(&old_hostname).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn record_download(pool: &SqlitePool, computer_id: &str, report: AgentDownloadReport) -> anyhow::Result<()> {
    anyhow::ensure!(!report.id.is_empty() && report.id.len() <= 80, "invalid request id");
    anyhow::ensure!(!report.file_name.trim().is_empty() && report.file_name.len() <= 255, "invalid file name");
    anyhow::ensure!(matches!(std::path::Path::new(&report.file_name).extension().and_then(|v|v.to_str()).unwrap_or("").to_ascii_lowercase().as_str(), "exe"|"msi"), "only EXE and MSI files can be submitted");
    anyhow::ensure!(report.size_bytes >= 0 && report.size_bytes <= 20_000_000_000, "invalid file size");
    anyhow::ensure!(report.sha256.len() == 64 && report.sha256.bytes().all(|b| b.is_ascii_hexdigit()), "invalid SHA-256");
    anyhow::ensure!(matches!(report.scan_status.as_str(), "clean"|"threat"|"unavailable"|"error"), "invalid scan status");
    anyhow::ensure!(report.original_path.len() <= 2048 && report.quarantine_path.len() <= 2048, "file path too long");
    // Khớp game theo 5 lớp bằng chứng (hash → chữ ký → đường dẫn → tiến trình → tên).
    // Chỉ bằng chứng mạnh hoặc file cài đặt mới tự động từ chối; khớp tên file thực thi
    // alone giữ pending + cảnh báo (tránh báo nhầm khi đang chơi game).
    let evidence=sac_core::match_game_evidence(&sac_core::GameEvidence{
        file_name:Some(&report.file_name),
        file_path:Some(&report.original_path),
        sha256:Some(&report.sha256),
        ..Default::default()
    });
    let auto_reject=evidence.as_ref().map(|m|sac_core::should_auto_block(m.strength)).unwrap_or(false);
    let blocked_game=if auto_reject{evidence.as_ref().map(|m|&m.game)}else{None};
    let weak_match=if !auto_reject{evidence.as_ref()}else{None};
    let auto_reason=blocked_game.map(|game|format!("Tự động từ chối theo danh sách game: {}.",game.name));
    let warn_reason=weak_match.map(|m|format!("Cảnh báo: tên file khớp game {}, chờ quản trị viên duyệt.",m.game.name));
    let scan_detail=match (&report.scan_detail,&auto_reason,&warn_reason) {
        (Some(detail),Some(reason),_)=>Some(format!("{detail} {reason}")),
        (None,Some(reason),_)=>Some(reason.clone()),
        (Some(detail),None,Some(warn))=>Some(format!("{detail} {warn}")),
        (None,None,Some(warn))=>Some(warn.clone()),
        (detail,None,None)=>detail.clone(),
    };
    let status=if auto_reject{"rejected"}else{"pending"};
    let reviewed_at=if auto_reject{Some(Utc::now().to_rfc3339())}else{None};
    let mut tx = pool.begin().await?;
    let inserted = sqlx::query("INSERT OR IGNORE INTO download_requests(id,computer_id,file_name,original_path,quarantine_path,size_bytes,sha256,detected_at,scan_status,scan_detail,status,reviewed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&report.id).bind(computer_id).bind(&report.file_name).bind(&report.original_path).bind(&report.quarantine_path)
        .bind(report.size_bytes).bind(report.sha256.to_ascii_lowercase()).bind(report.detected_at.to_rfc3339()).bind(&report.scan_status).bind(&scan_detail).bind(status).bind(&reviewed_at).execute(&mut *tx).await?;
    if inserted.rows_affected() > 0 {
        sqlx::query("INSERT INTO activity_log(action,subject) VALUES('download_quarantined',?)").bind(&report.file_name).execute(&mut *tx).await?;
        if let Some(game)=blocked_game {
            sqlx::query("INSERT INTO activity_log(action,subject) VALUES('game_download_auto_rejected',?)").bind(&report.file_name).execute(&mut *tx).await?;
            sqlx::query("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'game_file_auto_blocked','warning',?,?,?)")
                .bind(computer_id).bind(format!("Đã tự động chặn file game {}",game.name)).bind(format!("{} · SHA-256 {}",report.file_name,report.sha256)).bind(format!("game-file:{}",report.sha256.to_ascii_lowercase())).execute(&mut *tx).await?;
        } else if let Some(m)=weak_match {
            sqlx::query("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'game_file_suspected','info',?,?,?)")
                .bind(computer_id).bind(format!("Tên file nghi game {}, chờ duyệt",m.game.name)).bind(format!("{} · chỉ khớp tên file, không tự động xóa",report.file_name)).bind(format!("game-suspect:{}",report.sha256.to_ascii_lowercase())).execute(&mut *tx).await?;
        }
        if report.scan_status == "threat" {
            sqlx::query("INSERT INTO device_events(computer_id,event_type,severity,summary,details) VALUES(?,'malware_detected','critical',?,?)")
                .bind(computer_id).bind(format!("Phát hiện mã độc trong file {}", report.file_name)).bind(&report.scan_detail).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

pub async fn seed_default_game_blocklist(pool:&SqlitePool)->anyhow::Result<()> {
    let mut tx=pool.begin().await?;
    let seeded=sqlx::query("SELECT 1 FROM application_control_seeds WHERE id='game-blocklist-v1'").fetch_optional(&mut *tx).await?.is_some();
    if !seeded {
        if let Some(admin_id)=sqlx::query_scalar::<_,String>("SELECT id FROM users WHERE role='admin' ORDER BY CASE WHEN id='bootstrap-admin' THEN 0 ELSE 1 END LIMIT 1").fetch_optional(&mut *tx).await? {
            for game in &sac_core::game_blocklist().games {
                for (index,app_name) in game.applications.iter().enumerate() {
                    let id=format!("builtin-game-{}-{index:02}",game.id);
                    let policy_name=format!("Chặn game mặc định: {app_name}");
                    let reason=format!("Danh mục game THCSKL mặc định ({})",game.name);
                    sqlx::query("INSERT OR IGNORE INTO application_policies(id,name,app_name,app_version,publisher,sha256,effect,mode,scope_type,scope_value,enabled,reason,created_by) VALUES(?,?,?,NULL,NULL,NULL,'block','block','school',NULL,1,?,?)")
                        .bind(id).bind(policy_name).bind(app_name).bind(reason).bind(&admin_id).execute(&mut *tx).await?;
                }
            }
            sqlx::query("INSERT OR IGNORE INTO application_control_seeds(id) VALUES('game-blocklist-v1')").execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    auto_reject_pending_game_downloads(pool).await?;
    Ok(())
}

async fn auto_reject_pending_game_downloads(pool:&SqlitePool)->anyhow::Result<()> {
    let rows=sqlx::query("SELECT id,computer_id,file_name,sha256,scan_detail FROM download_requests WHERE status='pending'").fetch_all(pool).await?;
    for row in rows {
        let id:String=row.try_get("id")?;
        let computer_id:String=row.try_get("computer_id")?;
        let file_name:String=row.try_get("file_name")?;
        let hash:String=row.try_get("sha256")?;
        let Some(game)=sac_core::match_game_evidence(&sac_core::GameEvidence{file_name:Some(&file_name),sha256:Some(&hash),..Default::default()})
            .filter(|m|sac_core::should_auto_block(m.strength)).map(|m|m.game) else { continue };
        let reason=format!("Tự động từ chối theo danh sách game: {}.",game.name);
        let update=sqlx::query("UPDATE download_requests SET status='rejected',reviewed_at=?,scan_detail=CASE WHEN scan_detail IS NULL OR trim(scan_detail)='' THEN ? ELSE scan_detail || ' ' || ? END WHERE id=? AND status='pending'")
            .bind(Utc::now().to_rfc3339()).bind(&reason).bind(&reason).bind(&id).execute(pool).await?;
        if update.rows_affected()>0 {
            sqlx::query("INSERT INTO activity_log(action,subject) VALUES('game_download_auto_rejected',?)").bind(&file_name).execute(pool).await?;
            sqlx::query("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'game_file_auto_blocked','warning',?,?,?)")
                .bind(&computer_id).bind(format!("Đã tự động chặn file game {}",game.name)).bind(format!("{} · SHA-256 {}",file_name,hash)).bind(format!("game-file:{}",hash.to_ascii_lowercase())).execute(pool).await?;
        }
    }
    Ok(())
}

pub async fn record_event(pool: &SqlitePool, computer_id: &str, event: AgentEventInput) -> anyhow::Result<()> {
    anyhow::ensure!(event.summary.trim().len() > 0 && event.summary.len() <= 500, "invalid event summary");
    anyhow::ensure!(matches!(event.severity.as_str(), "info"|"warning"|"critical"), "invalid event severity");
    anyhow::ensure!(event.event_type.len() <= 80, "invalid event type");
    anyhow::ensure!(event.details.as_ref().map_or(true, |details| details.len() <= 32_000), "invalid event details");
    if let Some(key) = event.dedupe_key.as_deref() {
        anyhow::ensure!(key.len() <= 255, "invalid event deduplication key");
    }
    let inserted=sqlx::query("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,?,?,?,?,?)")
        .bind(computer_id).bind(&event.event_type).bind(&event.severity).bind(&event.summary).bind(event.details).bind(event.dedupe_key).execute(pool).await?;
    if inserted.rows_affected()>0 { sqlx::query("INSERT INTO activity_log(action,subject,result) VALUES('device_event',?,'success')").bind(&event.summary).execute(pool).await?; }
    Ok(())
}

pub async fn pending_decisions(pool: &SqlitePool, computer_id: &str) -> anyhow::Result<Vec<AgentDecision>> {
    let rows = sqlx::query("SELECT id,status,quarantine_path,original_path,sha256 FROM download_requests WHERE computer_id=? AND status<>'pending' AND decision_applied_at IS NULL ORDER BY detected_at")
        .bind(computer_id).fetch_all(pool).await?;
    rows.into_iter().map(|r| Ok(AgentDecision { id:r.try_get("id")?, decision:r.try_get("status")?, quarantine_path:r.try_get("quarantine_path")?, original_path:r.try_get("original_path")?, sha256:r.try_get("sha256")? })).collect()
}

pub async fn acknowledge_decision(pool: &SqlitePool, computer_id: &str, id: &str, applied: bool) -> anyhow::Result<bool> {
    if !applied { return Ok(false); }
    let result = sqlx::query("UPDATE download_requests SET decision_applied_at=datetime('now') WHERE id=? AND computer_id=? AND status<>'pending' AND decision_applied_at IS NULL")
        .bind(id).bind(computer_id).execute(pool).await?;
    Ok(result.rows_affected() == 1)
}

pub async fn list_downloads(pool: &SqlitePool) -> anyhow::Result<Vec<DownloadRequest>> {
    let rows = sqlx::query("SELECT d.*,c.hostname,u.username reviewer FROM download_requests d JOIN computers c ON c.id=d.computer_id LEFT JOIN users u ON u.id=d.reviewed_by ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END,d.detected_at DESC LIMIT 300")
        .fetch_all(pool).await?;
    rows.into_iter().map(|r| Ok(DownloadRequest {
        id:r.try_get("id")?, computer_id:r.try_get("computer_id")?, hostname:r.try_get("hostname")?, file_name:r.try_get("file_name")?,
        original_path:r.try_get("original_path")?, size_bytes:r.try_get("size_bytes")?, sha256:r.try_get("sha256")?,
        detected_at:parse_date(r.try_get("detected_at")?).unwrap_or_else(Utc::now), scan_status:r.try_get("scan_status")?, scan_detail:r.try_get("scan_detail")?,
        status:r.try_get("status")?, reviewed_by:r.try_get("reviewer")?, reviewed_at:r.try_get::<Option<String>,_>("reviewed_at")?.and_then(parse_date),
    })).collect()
}

pub async fn decide_download(pool: &SqlitePool, request_id: &str, decision: &str, actor_id: &str) -> anyhow::Result<()> {
    anyhow::ensure!(matches!(decision, "approved"|"rejected"), "decision must be approved or rejected");
    let mut tx = pool.begin().await?;
    let row = sqlx::query("SELECT d.file_name,d.scan_status,d.status,d.sha256,d.computer_id,c.room FROM download_requests d JOIN computers c ON c.id=d.computer_id WHERE d.id=?").bind(request_id).fetch_optional(&mut *tx).await?.context("download request not found")?;
    let status: String = row.try_get("status")?;
    anyhow::ensure!(status == "pending", "Yêu cầu này đã được xử lý");
    let file_name:String=row.try_get("file_name")?;
    if decision=="approved" {
        // Chỉ chặn duyệt khi có bằng chứng mạnh; file chỉ trùng tên thực thi vẫn cho admin duyệt nếu báo nhầm.
        let hash_for_match:String=row.try_get("sha256")?;
        let m=sac_core::match_game_evidence(&sac_core::GameEvidence{file_name:Some(&file_name),sha256:Some(&hash_for_match),..Default::default()});
        anyhow::ensure!(!m.map(|m|sac_core::should_auto_block(m.strength)).unwrap_or(false),"Tệp này thuộc danh sách game chặn mặc định và không thể được cho phép");
    }
    let scan: String = row.try_get("scan_status")?;
    if decision == "approved" && scan != "clean" { bail!("Chỉ được cho phép file sau khi quét xác nhận sạch"); }
    if decision == "approved" {
        let hash:String=row.try_get("sha256")?; let computer_id:String=row.try_get("computer_id")?; let room:Option<String>=row.try_get("room")?;
        let blocked=sqlx::query("SELECT 1 FROM application_policies WHERE enabled=1 AND effect='block' AND mode='block' AND sha256=? COLLATE NOCASE AND ((scope_type='school') OR (scope_type='computer' AND scope_value=?) OR (scope_type='room' AND scope_value=?)) LIMIT 1")
            .bind(&hash).bind(&computer_id).bind(&room).fetch_optional(&mut *tx).await?.is_some();
        anyhow::ensure!(!blocked,"Tệp khớp chính sách chặn SHA-256 nên không thể cho phép");
    }
    let result = sqlx::query("UPDATE download_requests SET status=?,reviewed_by=?,reviewed_at=? WHERE id=? AND status='pending'")
        .bind(decision).bind(actor_id).bind(Utc::now().to_rfc3339()).bind(request_id).execute(&mut *tx).await?;
    anyhow::ensure!(result.rows_affected() == 1, "Yêu cầu đã được xử lý bởi người khác");
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,?,? FROM users WHERE id=?")
        .bind(if decision=="approved" {"download_approved"} else {"download_rejected"}).bind(file_name).bind(actor_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list_events(pool: &SqlitePool) -> anyhow::Result<Vec<DeviceEvent>> {
    let rows = sqlx::query("SELECT e.*,c.hostname,u.username acknowledged_user FROM device_events e JOIN computers c ON c.id=e.computer_id LEFT JOIN users u ON u.id=e.acknowledged_by ORDER BY e.id DESC LIMIT 500").fetch_all(pool).await?;
    rows.into_iter().map(|r| Ok(DeviceEvent {
        id:r.try_get("id")?, computer_id:r.try_get("computer_id")?, hostname:r.try_get("hostname")?, event_type:r.try_get("event_type")?,
        severity:r.try_get("severity")?, summary:r.try_get("summary")?, details:r.try_get("details")?, created_at:parse_date(r.try_get("created_at")?).unwrap_or_else(Utc::now),
        acknowledged_by:r.try_get("acknowledged_user")?, acknowledged_at:r.try_get::<Option<String>,_>("acknowledged_at")?.and_then(parse_date),
    })).collect()
}

pub async fn list_student_game_alerts(pool: &SqlitePool, computer_id: &str) -> anyhow::Result<Vec<DeviceEvent>> {
    let rows = sqlx::query("SELECT e.*,c.hostname FROM device_events e JOIN computers c ON c.id=e.computer_id WHERE e.computer_id=? AND e.event_type IN ('game_file_auto_blocked','installed_game_detected') ORDER BY e.id DESC LIMIT 200")
        .bind(computer_id).fetch_all(pool).await?;
    rows.into_iter().map(|r| Ok(DeviceEvent {
        id:r.try_get("id")?, computer_id:r.try_get("computer_id")?, hostname:r.try_get("hostname")?, event_type:r.try_get("event_type")?,
        severity:r.try_get("severity")?, summary:r.try_get("summary")?, details:r.try_get("details")?, created_at:parse_date(r.try_get("created_at")?).unwrap_or_else(Utc::now),
        acknowledged_by:None, acknowledged_at:None,
    })).collect()
}

pub async fn acknowledge_event(pool: &SqlitePool, event_id: i64, actor_id: &str) -> anyhow::Result<bool> {
    let result = sqlx::query("UPDATE device_events SET acknowledged_by=?,acknowledged_at=? WHERE id=? AND acknowledged_at IS NULL")
        .bind(actor_id).bind(Utc::now().to_rfc3339()).bind(event_id).execute(pool).await?;
    if result.rows_affected()>0 { sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'security_alert_acknowledged',CAST(? AS TEXT) FROM users WHERE id=?").bind(event_id).bind(actor_id).execute(pool).await?; }
    Ok(result.rows_affected() == 1)
}

pub async fn list_applications(pool: &SqlitePool) -> anyhow::Result<Vec<InstalledApplication>> {
    let rows = sqlx::query("SELECT a.*,c.hostname,c.room FROM computer_applications a JOIN computers c ON c.id=a.computer_id WHERE a.is_installed=1 ORDER BY a.name COLLATE NOCASE,c.hostname LIMIT 10000")
        .fetch_all(pool).await?;
    rows.into_iter().map(|r| Ok(InstalledApplication {
        computer_id:r.try_get("computer_id")?, hostname:r.try_get("hostname")?, room:r.try_get("room")?,
        name:r.try_get("name")?, version:optional_text(r.try_get("version")?), publisher:optional_text(r.try_get("publisher")?),
        installed:r.try_get::<i64,_>("is_installed")? != 0,
        first_seen:parse_date(r.try_get("first_seen")?).unwrap_or_else(Utc::now),
        last_seen:parse_date(r.try_get("last_seen")?).unwrap_or_else(Utc::now),
    })).collect()
}

pub async fn list_detected_games(pool: &SqlitePool) -> anyhow::Result<Vec<DetectedGame>> {
    let rows = sqlx::query("SELECT a.computer_id,c.hostname,c.room,a.name,a.version,a.publisher,a.first_seen,a.last_seen FROM computer_applications a JOIN computers c ON c.id=a.computer_id WHERE a.is_installed=1 ORDER BY a.name COLLATE NOCASE,c.hostname LIMIT 10000")
        .fetch_all(pool).await?;
    let mut games = Vec::new();
    for row in rows {
        let name:String = row.try_get("name")?;
        let publisher:Option<String> = row.try_get("publisher")?;
        let Some((game_id,game_name)) = sac_core::classify_installed_game(&name,publisher.as_deref()) else { continue };
        games.push(DetectedGame {
            computer_id:row.try_get("computer_id")?, hostname:row.try_get("hostname")?, room:row.try_get("room")?,
            game_id, game_name, installed_name:name, version:optional_text(row.try_get("version")?), publisher:publisher.filter(|value|!value.trim().is_empty()),
            first_seen:parse_date(row.try_get("first_seen")?).unwrap_or_else(Utc::now),
            last_seen:parse_date(row.try_get("last_seen")?).unwrap_or_else(Utc::now),
        });
    }
    Ok(games)
}

pub async fn sync_applications(pool: &SqlitePool, computer_id: &str, apps: Vec<AgentInstalledApplication>) -> anyhow::Result<()> {
    anyhow::ensure!(apps.len() <= 3000, "application snapshot exceeds 3000 entries");
    let mut tx = pool.begin().await?;
    let old = sqlx::query("SELECT name,version,publisher FROM computer_applications WHERE computer_id=? AND is_installed=1")
        .bind(computer_id).fetch_all(&mut *tx).await?;
    let old_count = old.len();
    let mut unique = std::collections::HashSet::new();
    let mut clean = Vec::new();
    for app in apps {
        let name=app.name.trim().to_owned();
        anyhow::ensure!(!name.is_empty() && name.chars().count() <= 255, "invalid application name");
        let version=app.version.unwrap_or_default().trim().chars().take(128).collect::<String>();
        let publisher=app.publisher.unwrap_or_default().trim().chars().take(255).collect::<String>();
        let key=format!("{}\0{}\0{}",name.to_lowercase(),version.to_lowercase(),publisher.to_lowercase());
        if unique.insert(key) { clean.push((name,version,publisher)); }
    }
    let now=Utc::now().to_rfc3339();
    sqlx::query("UPDATE computers SET last_inventory_at=? WHERE id=?")
        .bind(&now).bind(computer_id).execute(&mut *tx).await?;
    sqlx::query("UPDATE computer_applications SET is_installed=0 WHERE computer_id=? AND is_installed=1").bind(computer_id).execute(&mut *tx).await?;
    for (name,version,publisher) in &clean {
        sqlx::query("INSERT INTO computer_applications(id,computer_id,name,version,publisher,is_installed,first_seen,last_seen) VALUES(?,?,?,?,?,1,?,?) ON CONFLICT(computer_id,name,version,publisher) DO UPDATE SET is_installed=1,last_seen=excluded.last_seen")
            .bind(uuid::Uuid::new_v4().to_string()).bind(computer_id).bind(name).bind(version).bind(publisher).bind(&now).bind(&now).execute(&mut *tx).await?;
        if let Some((game_id,game_name))=sac_core::classify_installed_game(name,Some(publisher)) {
            let app_hash=format!("{:x}",Sha256::digest(name.to_ascii_lowercase().as_bytes()));
            let details=serde_json::json!({"installed_name":name,"version":version,"publisher":publisher,"catalog_id":&game_id,"category":&game_name}).to_string();
            sqlx::query("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'installed_game_detected','warning',?,?,?)")
                .bind(computer_id).bind(format!("Phát hiện game/launcher đã cài: {name}" )).bind(details).bind(format!("installed-game:{game_id}:{app_hash}")).execute(&mut *tx).await?;
        }
    }
    let policies=sqlx::query("SELECT p.app_name,p.app_version,p.publisher,p.effect,p.mode,p.scope_type,p.scope_value FROM application_policies p JOIN computers c ON c.id=? WHERE p.enabled=1 AND ((p.scope_type='school') OR (p.scope_type='computer' AND p.scope_value=c.id) OR (p.scope_type='room' AND p.scope_value=c.room))")
        .bind(computer_id).fetch_all(&mut *tx).await?;
    let strict_scope=policies.iter().filter_map(|rule| {
        let effect=rule.try_get::<String,_>("effect").ok()?; let mode=rule.try_get::<String,_>("mode").ok()?;
        if effect!="allow"||mode!="block" {return None}
        if rule.try_get::<Option<String>,_>("app_name").ok()?.is_none()&&rule.try_get::<Option<String>,_>("publisher").ok()?.is_none(){return None}
        let scope_type=rule.try_get::<String,_>("scope_type").ok()?; let scope_value=rule.try_get::<Option<String>,_>("scope_value").ok()?;
        Some((scope_rank(&scope_type),scope_type,scope_value))
    }).max_by_key(|(rank,_,_)|*rank);
    let mut violation=false;
    'apps: for (name,version,publisher) in &clean {
        let mut explicitly_blocked=false; let mut allowlisted=false;
        for rule in &policies {
            if !policy_matches(rule,name,version,publisher)? {continue}
            let effect:String=rule.try_get("effect")?;
            if effect=="block" {explicitly_blocked=true;break}
            if effect=="allow" && strict_scope.as_ref().is_some_and(|(_,scope_type,scope_value)|
                rule.try_get::<String,_>("scope_type").ok().as_ref()==Some(scope_type)
                    && rule.try_get::<Option<String>,_>("scope_value").ok().as_ref()==Some(scope_value)) {allowlisted=true;}
        }
        if explicitly_blocked||strict_scope.is_some()&&!allowlisted {violation=true;break 'apps;}
    }
    sqlx::query("UPDATE computers SET policy_status=CASE WHEN ? THEN 'violation' WHEN EXISTS (SELECT 1 FROM application_policies p WHERE p.enabled=1 AND (p.app_name IS NOT NULL OR p.publisher IS NOT NULL) AND ((p.scope_type='school') OR (p.scope_type='computer' AND p.scope_value=computers.id) OR (p.scope_type='room' AND p.scope_value=computers.room))) THEN 'compliant' ELSE 'not_assigned' END WHERE id=?")
        .bind(violation as i64).bind(computer_id).execute(&mut *tx).await?;
    if clean.len()!=old_count {
        let hostname:String=sqlx::query("SELECT hostname FROM computers WHERE id=?").bind(computer_id).fetch_one(&mut *tx).await?.try_get("hostname")?;
        sqlx::query("INSERT INTO device_events(computer_id,event_type,severity,summary,dedupe_key) VALUES(?,'software_inventory_changed','info','Danh sách phần mềm đã cài đặt được đồng bộ',?)")
            .bind(computer_id).bind(format!("inventory:{computer_id}:{now}")).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO activity_log(action,subject) VALUES('software_inventory_synced',?)").bind(hostname).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn list_application_requests(pool: &SqlitePool, user_id: &str, role: &UserRole) -> anyhow::Result<Vec<ApplicationRequest>> {
    let _=(user_id,role);
    let rows=sqlx::query("SELECT r.*,s.username submitter,reviewer.username reviewer FROM application_requests r JOIN users s ON s.id=r.submitted_by LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.submitted_at DESC LIMIT 500").fetch_all(pool).await?;
    rows.into_iter().map(map_application_request).collect()
}

pub async fn create_application_request(pool:&SqlitePool, input:ApplicationRequestInput, actor_id:&str)->anyhow::Result<ApplicationRequest>{
    let name=input.name.trim().to_owned(); let reason=input.reason.trim().to_owned();
    anyhow::ensure!(!name.is_empty()&&name.chars().count()<=255,"Tên ứng dụng phải từ 1 đến 255 ký tự");
    anyhow::ensure!(sac_core::match_game_application(&name).is_none(),"Ứng dụng này thuộc danh sách game chặn mặc định và không thể gửi duyệt");
    anyhow::ensure!(!reason.is_empty()&&reason.chars().count()<=1000,"Lý do yêu cầu phải từ 1 đến 1000 ký tự");
    let version=input.version.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    let publisher=input.publisher.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    anyhow::ensure!(version.as_ref().is_none_or(|v|v.chars().count()<=128),"Phiên bản quá dài");
    anyhow::ensure!(publisher.as_ref().is_none_or(|v|v.chars().count()<=255),"Nhà phát hành quá dài");
    let scope_value=validate_scope(pool,&input.scope_type,input.scope_value.as_deref()).await?;
    let id=uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO application_requests(id,name,version,publisher,reason,scope_type,scope_value,submitted_by) VALUES(?,?,?,?,?,?,?,?)")
        .bind(&id).bind(&name).bind(&version).bind(&publisher).bind(&reason).bind(&input.scope_type).bind(&scope_value).bind(actor_id).execute(pool).await?;
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'application_requested',? FROM users WHERE id=?").bind(&name).bind(actor_id).execute(pool).await?;
    let rows=sqlx::query("SELECT r.*,s.username submitter,reviewer.username reviewer FROM application_requests r JOIN users s ON s.id=r.submitted_by LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by WHERE r.id=?").bind(id).fetch_one(pool).await?;
    map_application_request(rows)
}

pub async fn decide_application_request(pool:&SqlitePool,id:&str,decision:&str,note:Option<&str>,actor_id:&str)->anyhow::Result<()> {
    anyhow::ensure!(matches!(decision,"approved"|"rejected"),"Quyết định phải là approved hoặc rejected");
    let note=note.map(str::trim).filter(|v|!v.is_empty());
    anyhow::ensure!(note.is_none_or(|v|v.chars().count()<=1000),"Ghi chú duyệt quá dài");
    let mut tx=pool.begin().await?;
    let row=sqlx::query("SELECT name,version,publisher,scope_type,scope_value,status FROM application_requests WHERE id=?").bind(id).fetch_optional(&mut *tx).await?.context("application request not found")?;
    anyhow::ensure!(row.try_get::<String,_>("status")?=="pending","Yêu cầu ứng dụng đã được xử lý");
    let name:String=row.try_get("name")?; let version:Option<String>=row.try_get("version")?; let publisher:Option<String>=row.try_get("publisher")?;
    if decision=="approved" {
        anyhow::ensure!(sac_core::match_game_application(&name).is_none(),"Ứng dụng này thuộc danh sách game chặn mặc định và không thể được duyệt");
    }
    let scope_type:String=row.try_get("scope_type")?; let scope_value:Option<String>=row.try_get("scope_value")?;
    let update=sqlx::query("UPDATE application_requests SET status=?,reviewed_by=?,review_note=?,reviewed_at=? WHERE id=? AND status='pending'")
        .bind(decision).bind(actor_id).bind(note).bind(Utc::now().to_rfc3339()).bind(id).execute(&mut *tx).await?;
    anyhow::ensure!(update.rows_affected()==1,"Yêu cầu ứng dụng đã được xử lý");
    if decision=="approved" {
        let policy_id=uuid::Uuid::new_v4().to_string();
        let policy_name=format!("Cho phép: {}",name.chars().take(240).collect::<String>());
        sqlx::query("INSERT INTO application_policies(id,name,app_name,app_version,publisher,effect,mode,scope_type,scope_value,enabled,reason,created_by) VALUES(?,?,?,?,?,'allow','audit',?,?,1,?,?)")
            .bind(policy_id).bind(policy_name).bind(&name).bind(&version).bind(&publisher).bind(&scope_type).bind(&scope_value).bind(format!("Được duyệt từ yêu cầu {id}" )).bind(actor_id).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,?,? FROM users WHERE id=?")
        .bind(if decision=="approved"{"application_approved"}else{"application_rejected"}).bind(&name).bind(actor_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list_application_policies(pool:&SqlitePool)->anyhow::Result<Vec<ApplicationPolicy>>{
    let rows=sqlx::query("SELECT p.*,u.username creator FROM application_policies p JOIN users u ON u.id=p.created_by ORDER BY p.enabled DESC,p.updated_at DESC LIMIT 1000").fetch_all(pool).await?;
    rows.into_iter().map(map_application_policy).collect()
}

pub async fn create_application_policy(pool:&SqlitePool,input:ApplicationPolicyInput,actor_id:&str)->anyhow::Result<ApplicationPolicy>{
    let input=normalize_policy(pool,input).await?;
    let id=uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO application_policies(id,name,app_name,app_version,publisher,sha256,effect,mode,scope_type,scope_value,enabled,reason,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&id).bind(&input.name).bind(&input.app_name).bind(&input.app_version).bind(&input.publisher).bind(&input.sha256).bind(&input.effect).bind(&input.mode)
        .bind(&input.scope_type).bind(&input.scope_value).bind(input.enabled as i64).bind(&input.reason).bind(actor_id).execute(pool).await?;
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'application_policy_created',? FROM users WHERE id=?").bind(&input.name).bind(actor_id).execute(pool).await?;
    let row=sqlx::query("SELECT p.*,u.username creator FROM application_policies p JOIN users u ON u.id=p.created_by WHERE p.id=?").bind(id).fetch_one(pool).await?;
    map_application_policy(row)
}

pub async fn update_application_policy(pool:&SqlitePool,id:&str,input:ApplicationPolicyInput,actor_id:&str)->anyhow::Result<ApplicationPolicy>{
    anyhow::ensure!(!id.starts_with("builtin-game-"),"Quy tắc game mặc định được bảo vệ; không thể sửa qua giao diện");
    let input=normalize_policy(pool,input).await?;
    let result=sqlx::query("UPDATE application_policies SET name=?,app_name=?,app_version=?,publisher=?,sha256=?,effect=?,mode=?,scope_type=?,scope_value=?,enabled=?,reason=?,updated_at=? WHERE id=?")
        .bind(&input.name).bind(&input.app_name).bind(&input.app_version).bind(&input.publisher).bind(&input.sha256).bind(&input.effect).bind(&input.mode)
        .bind(&input.scope_type).bind(&input.scope_value).bind(input.enabled as i64).bind(&input.reason).bind(Utc::now().to_rfc3339()).bind(id).execute(pool).await?;
    anyhow::ensure!(result.rows_affected()==1,"application policy not found");
    sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'application_policy_updated',? FROM users WHERE id=?").bind(&input.name).bind(actor_id).execute(pool).await?;
    let row=sqlx::query("SELECT p.*,u.username creator FROM application_policies p JOIN users u ON u.id=p.created_by WHERE p.id=?").bind(id).fetch_one(pool).await?;
    map_application_policy(row)
}

pub async fn delete_application_policy(pool:&SqlitePool,id:&str,actor_id:&str)->anyhow::Result<bool>{
    anyhow::ensure!(!id.starts_with("builtin-game-"),"Quy tắc game mặc định được bảo vệ; không thể xóa qua giao diện");
    let name=sqlx::query("SELECT name FROM application_policies WHERE id=?").bind(id).fetch_optional(pool).await?;
    let Some(row)=name else{return Ok(false)};
    let name:String=row.try_get("name")?;
    let result=sqlx::query("DELETE FROM application_policies WHERE id=?").bind(id).execute(pool).await?;
    if result.rows_affected()>0 { sqlx::query("INSERT INTO activity_log(actor,action,subject) SELECT username,'application_policy_removed',? FROM users WHERE id=?").bind(name).bind(actor_id).execute(pool).await?; }
    Ok(result.rows_affected()>0)
}

pub async fn agent_application_policies(pool:&SqlitePool,computer_id:&str)->anyhow::Result<Vec<AgentApplicationPolicy>>{
    let rows=sqlx::query("SELECT p.id,p.name,p.app_name,p.app_version,p.publisher,p.sha256,p.effect,p.mode,p.scope_type,p.scope_value FROM application_policies p JOIN computers c ON c.id=? WHERE p.enabled=1 AND ((p.scope_type='school') OR (p.scope_type='computer' AND p.scope_value=c.id) OR (p.scope_type='room' AND p.scope_value=c.room)) ORDER BY CASE p.effect WHEN 'block' THEN 0 ELSE 1 END,p.name COLLATE NOCASE")
        .bind(computer_id).fetch_all(pool).await?;
    rows.into_iter().map(|r|Ok(AgentApplicationPolicy{id:r.try_get("id")?,name:r.try_get("name")?,app_name:r.try_get("app_name")?,app_version:r.try_get("app_version")?,publisher:r.try_get("publisher")?,sha256:r.try_get("sha256")?,effect:r.try_get("effect")?,mode:r.try_get("mode")?,scope_type:r.try_get("scope_type")?,scope_value:r.try_get("scope_value")?})).collect()
}

async fn validate_scope(pool:&SqlitePool,scope_type:&str,scope_value:Option<&str>)->anyhow::Result<Option<String>>{
    match scope_type {
        "school"=>{anyhow::ensure!(scope_value.is_none_or(|v|v.trim().is_empty()),"Phạm vi toàn trường không cần giá trị");Ok(None)},
        "room"=>{
            let value=scope_value.unwrap_or("").trim();
            anyhow::ensure!(!value.is_empty()&&value.chars().count()<=80,"Chọn phòng máy cho phạm vi chính sách");
            let exists=sqlx::query("SELECT 1 FROM rooms WHERE name=? COLLATE NOCASE").bind(value).fetch_optional(pool).await?.is_some();
            anyhow::ensure!(exists,"Phòng máy không tồn tại");Ok(Some(value.to_owned()))
        },
        "computer"=>{
            let value=scope_value.unwrap_or("").trim();
            anyhow::ensure!(!value.is_empty()&&value.len()<=64,"Chọn máy tính cho phạm vi chính sách");
            let exists=sqlx::query("SELECT 1 FROM computers WHERE id=?").bind(value).fetch_optional(pool).await?.is_some();
            anyhow::ensure!(exists,"Máy tính không tồn tại");Ok(Some(value.to_owned()))
        },
        _=>anyhow::bail!("Phạm vi phải là school, room hoặc computer"),
    }
}

async fn normalize_policy(pool:&SqlitePool,mut input:ApplicationPolicyInput)->anyhow::Result<ApplicationPolicyInput>{
    input.name=input.name.trim().to_owned();
    anyhow::ensure!(!input.name.is_empty()&&input.name.chars().count()<=255,"Tên chính sách phải từ 1 đến 255 ký tự");
    anyhow::ensure!(matches!(input.effect.as_str(),"allow"|"block"),"Hành động phải là allow hoặc block");
    anyhow::ensure!(matches!(input.mode.as_str(),"audit"|"warn"|"block"),"Chế độ phải là audit, warn hoặc block");
    input.app_name=input.app_name.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    input.app_version=input.app_version.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    input.publisher=input.publisher.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    input.sha256=input.sha256.map(|v|v.trim().to_ascii_lowercase()).filter(|v|!v.is_empty());
    anyhow::ensure!(input.app_name.as_ref().is_none_or(|v|v.chars().count()<=255),"Tên ứng dụng quá dài");
    anyhow::ensure!(input.app_version.as_ref().is_none_or(|v|v.chars().count()<=128),"Phiên bản ứng dụng quá dài");
    anyhow::ensure!(input.publisher.as_ref().is_none_or(|v|v.chars().count()<=255),"Nhà phát hành quá dài");
    anyhow::ensure!(input.sha256.as_ref().is_none_or(|v|v.len()==64&&v.bytes().all(|b|b.is_ascii_hexdigit())),"SHA-256 phải có 64 ký tự hex");
    anyhow::ensure!(input.app_name.is_some()||input.publisher.is_some()||input.sha256.is_some(),"Cần tên ứng dụng, nhà phát hành hoặc SHA-256");
    input.reason=input.reason.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    anyhow::ensure!(input.reason.as_ref().is_none_or(|v|v.chars().count()<=1000),"Mô tả chính sách quá dài");
    input.scope_value=validate_scope(pool,&input.scope_type,input.scope_value.as_deref()).await?;
    Ok(input)
}

fn map_application_request(r:sqlx::sqlite::SqliteRow)->anyhow::Result<ApplicationRequest>{
    Ok(ApplicationRequest{
        id:r.try_get("id")?,name:r.try_get("name")?,version:optional_text(r.try_get("version")?),publisher:optional_text(r.try_get("publisher")?),reason:r.try_get("reason")?,
        scope_type:r.try_get("scope_type")?,scope_value:r.try_get("scope_value")?,status:r.try_get("status")?,submitted_by:r.try_get("submitter")?,reviewed_by:r.try_get("reviewer")?,review_note:r.try_get("review_note")?,
        submitted_at:parse_date(r.try_get("submitted_at")?).unwrap_or_else(Utc::now),reviewed_at:r.try_get::<Option<String>,_>("reviewed_at")?.and_then(parse_date),
    })
}

fn map_application_policy(r:sqlx::sqlite::SqliteRow)->anyhow::Result<ApplicationPolicy>{
    Ok(ApplicationPolicy{
        id:r.try_get("id")?,name:r.try_get("name")?,app_name:optional_text(r.try_get("app_name")?),app_version:optional_text(r.try_get("app_version")?),publisher:optional_text(r.try_get("publisher")?),sha256:optional_text(r.try_get("sha256")?),
        effect:r.try_get("effect")?,mode:r.try_get("mode")?,scope_type:r.try_get("scope_type")?,scope_value:r.try_get("scope_value")?,enabled:r.try_get::<i64,_>("enabled")?!=0,
        reason:r.try_get("reason")?,created_by:r.try_get("creator")?,created_at:parse_date(r.try_get("created_at")?).unwrap_or_else(Utc::now),updated_at:parse_date(r.try_get("updated_at")?).unwrap_or_else(Utc::now),
    })
}

fn optional_text(value:String)->Option<String>{if value.trim().is_empty(){None}else{Some(value)}}
fn scope_rank(scope_type:&str)->u8{match scope_type{"school"=>0,"room"=>1,"computer"=>2,_=>0}}
fn policy_matches(rule:&sqlx::sqlite::SqliteRow,name:&str,version:&str,publisher:&str)->anyhow::Result<bool>{
    let app:Option<String>=rule.try_get("app_name")?;let ver:Option<String>=rule.try_get("app_version")?;let pubr:Option<String>=rule.try_get("publisher")?;
    Ok((app.is_some()||pubr.is_some())&&app.as_ref().is_none_or(|v|v.eq_ignore_ascii_case(name))&&ver.as_ref().is_none_or(|v|v.eq_ignore_ascii_case(version))&&pubr.as_ref().is_none_or(|v|v.eq_ignore_ascii_case(publisher)))
}

fn token_hash(token: &str) -> String { hex::encode(Sha256::digest(token.as_bytes())) }
fn parse_date(value: String) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(&value).ok().map(|d|d.with_timezone(&Utc))
        .or_else(|| NaiveDateTime::parse_from_str(&value, "%Y-%m-%d %H:%M:%S").ok().map(|d|d.and_utc()))
}
