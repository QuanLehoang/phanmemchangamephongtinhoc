use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, Deserialize)]
pub struct GameBlocklist {
    pub version: u32,
    pub games: Vec<GameBlocklistEntry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GameBlocklistEntry {
    pub id: String,
    pub name: String,
    pub applications: Vec<String>,
    pub executable_names: Vec<String>,
    pub installer_names: Vec<String>,
    /// SHA-256 hex của tệp game — bằng chứng mạnh nhất (blocklist v2).
    #[serde(default)]
    pub sha256: Vec<String>,
    /// Glob đường dẫn cài đặt, ví dụ `*\Roblox\Versions\*` (v2).
    #[serde(default)]
    pub paths: Vec<String>,
    /// Chủ thể chữ ký số nhà phát hành (v2).
    #[serde(default)]
    pub signers: Vec<String>,
    /// Tên tiến trình đang chạy (v2).
    #[serde(default)]
    pub process_names: Vec<String>,
}

/// Mức độ tin cậy khi khớp game — quyết định tự động chặn hay chỉ cảnh báo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchStrength { Hash, Signer, Path, Process, InstallerName, Name }

/// Bằng chứng về một tệp/tiến trình cần đối chiếu với danh mục game.
#[derive(Debug, Clone, Default)]
pub struct GameEvidence<'a> {
    pub file_name: Option<&'a str>,
    pub file_path: Option<&'a str>,
    pub sha256: Option<&'a str>,
    pub signer: Option<&'a str>,
    pub process_name: Option<&'a str>,
}

pub struct GameMatch {
    pub game: &'static GameBlocklistEntry,
    pub strength: MatchStrength,
}

/// Chỉ bằng chứng mạnh (hash/chữ ký/đường dẫn/tiến trình) hoặc file cài đặt mới được
/// tự động chặn. Khớp tên file thực thi alone → cảnh báo chờ duyệt, tránh báo nhầm
/// khi đang chơi game (lỗi test Roblox trước đây).
pub fn should_auto_block(strength: MatchStrength) -> bool {
    strength != MatchStrength::Name
}

fn glob_matches(pattern: &str, path: &str) -> bool {
    let pattern = pattern.to_ascii_lowercase();
    let path = path.to_ascii_lowercase();
    let regex_like: Vec<&str> = pattern.split('*').collect();
    let mut cursor = 0usize;
    for (index, part) in regex_like.iter().enumerate() {
        if part.is_empty() { continue }
        if index == 0 {
            if !path.starts_with(part) { return false }
            cursor = part.len();
        } else if index == regex_like.len() - 1 {
            return path[cursor..].ends_with(part);
        } else {
            match path[cursor..].find(part) {
                Some(found) => cursor += found + part.len(),
                None => return false,
            }
        }
    }
    !pattern.ends_with('*') || cursor <= path.len()
}

/// Khớp tệp/tiến trình với danh mục game theo 5 lớp bằng chứng, mạnh đến yếu:
/// hash → chữ ký + tên → đường dẫn → tên tiến trình → tên file (yếu, chỉ cảnh báo).
pub fn match_game_evidence(evidence: &GameEvidence<'_>) -> Option<GameMatch> {
    let sha = evidence.sha256.unwrap_or_default().trim().to_ascii_lowercase();
    let signer = evidence.signer.unwrap_or_default().trim().to_ascii_lowercase();
    let path = evidence.file_path.unwrap_or_default().trim().replace('/', "\\").to_ascii_lowercase();
    let leaf = evidence.file_name.unwrap_or_default().rsplit(['\\', '/']).next().unwrap_or_default().trim().to_ascii_lowercase();
    // Tên tiến trình là bằng chứng riêng — KHÔNG fallback theo tên file (spec: chặn theo
    // tên tiến trình thật, tránh báo nhầm khi đang chơi game).
    let process = evidence.process_name.unwrap_or_default().trim().to_ascii_lowercase();

    if !sha.is_empty() {
        for game in game_blocklist().games.iter() {
            if game.sha256.iter().any(|h| h.trim().eq_ignore_ascii_case(&sha)) {
                return Some(GameMatch { game, strength: MatchStrength::Hash });
            }
        }
    }
    if !signer.is_empty() && !leaf.is_empty() {
        for game in game_blocklist().games.iter() {
            let signer_hit = game.signers.iter().any(|s| s.trim().eq_ignore_ascii_case(&signer));
            let name_hit = game.executable_names.iter().chain(&game.installer_names).any(|n| n.eq_ignore_ascii_case(&leaf));
            if signer_hit && name_hit {
                return Some(GameMatch { game, strength: MatchStrength::Signer });
            }
        }
    }
    if !path.is_empty() {
        for game in game_blocklist().games.iter() {
            if game.paths.iter().any(|pattern| glob_matches(pattern, &path)) {
                return Some(GameMatch { game, strength: MatchStrength::Path });
            }
        }
    }
    if !process.is_empty() {
        for game in game_blocklist().games.iter() {
            if game.process_names.iter().any(|n| n.eq_ignore_ascii_case(&process)) {
                return Some(GameMatch { game, strength: MatchStrength::Process });
            }
        }
    }
    if !leaf.is_empty() {
        for game in game_blocklist().games.iter() {
            if game.installer_names.iter().any(|n| n.eq_ignore_ascii_case(&leaf)) {
                return Some(GameMatch { game, strength: MatchStrength::InstallerName });
            }
        }
        for game in game_blocklist().games.iter() {
            if game.executable_names.iter().any(|n| n.eq_ignore_ascii_case(&leaf)) {
                return Some(GameMatch { game, strength: MatchStrength::Name });
            }
        }
    }
    None
}

pub fn game_blocklist() -> &'static GameBlocklist {
    static CATALOG: OnceLock<GameBlocklist> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../../deploy/windows/game-blocklist.json"))
            .expect("embedded game blocklist must be valid JSON")
    })
}

pub fn match_game_application(name: &str) -> Option<&'static GameBlocklistEntry> {
    game_blocklist().games.iter().find(|game| {
        game.applications.iter().any(|alias| alias.eq_ignore_ascii_case(name.trim()))
    })
}

/// Classifies installed Windows applications for the teacher inventory.
/// Known catalog entries retain their names; recognizable game publishers and
/// launchers are included under a reviewable "unclassified" group.
pub fn classify_installed_game(name: &str, publisher: Option<&str>) -> Option<(String, String)> {
    if let Some(game) = match_game_application(name) {
        return Some((game.id.clone(), game.name.clone()));
    }
    let name = name.trim().to_ascii_lowercase();
    let publisher = publisher.unwrap_or_default().trim().to_ascii_lowercase();
    let known_term = [
        "roblox", "minecraft", "steam", "epic games", "fortnite", "riot client",
        "league of legends", "valorant", "battle.net", "blizzard", "hoyoplay",
        "genshin impact", "honkai", "zenless zone zero", "wuthering waves", "ea app",
        "apex legends", "ubisoft connect", "rockstar games launcher", "pubg",
        "fall guys", "elden ring", "garena", "vnggames", "vng games", "crossfire", "tencent games",
        "game launcher",
    ].iter().any(|term| name.contains(term));
    let known_publisher = [
        "valve", "roblox corporation", "mojang", "riot games", "epic games",
        "blizzard entertainment", "hoyoverse", "mihoyo", "kuro games", "electronic arts",
        "ubisoft", "rockstar games", "krafton", "garena", "vng games", "tencent games",
        "nexon", "bandai namco", "square enix", "capcom", "sega", "konami",
    ].iter().any(|vendor| publisher.contains(vendor));
    (known_term || known_publisher)
        .then(|| ("unclassified".to_owned(), "Game/launcher cần phân loại".to_owned()))
}

pub fn match_game_file(file_name: &str) -> Option<&'static GameBlocklistEntry> {
    let leaf = file_name.rsplit(['\\', '/']).next()?.trim();
    game_blocklist().games.iter().find(|game| {
        game.executable_names.iter().chain(&game.installer_names)
            .any(|blocked| blocked.eq_ignore_ascii_case(leaf))
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComputerStatus { Online, Offline }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Computer {
    pub id: String, pub hostname: String, pub ip_address: Option<String>,
    pub windows_user: Option<String>, pub operating_system: Option<String>,
    pub cpu: Option<String>, pub memory_gb: Option<f64>, pub disk_gb: Option<f64>,
    pub room: Option<String>, pub status: ComputerStatus,
    pub last_seen: Option<DateTime<Utc>>, pub last_inventory_at: Option<DateTime<Utc>>, pub policy_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerInput {
    pub hostname: String, pub ip_address: Option<String>, pub windows_user: Option<String>,
    pub operating_system: Option<String>, pub cpu: Option<String>, pub memory_gb: Option<f64>,
    pub disk_gb: Option<f64>, pub room: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Room {
    pub id: String,
    pub name: String,
    pub computer_count: i64,
    #[serde(default)]
    pub join_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomInput {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct DeviceEnrollmentInput { pub room_code: String, pub hostname: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceEnrollment {
    pub computer_id: String, pub hostname: String, pub room: String,
    pub agent_token: String, pub screen_token: String, pub student_token: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DeviceCodeEnrollment {
    pub computer_id: String,
    pub hostname: String,
    pub room: String,
    pub device_code: String,
}

#[derive(Debug, Deserialize)]
pub struct DeviceSetupInput {
    pub device_code: String,
    pub hostname: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerRoomUpdate {
    pub room: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenSession {
    pub id: String,
    pub computer_id: String,
    pub hostname: String,
    pub room: Option<String>,
    pub teacher: String,
    pub mode: String,
    pub status: String,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(Debug, Deserialize)]
pub struct ScreenSessionInput { pub computer_id: String, pub mode: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProvisioningTokens { pub agent_token: String, pub screen_token: String }

#[derive(Debug, Deserialize)]
pub struct ScreenSessionDecision { pub session_id: String, pub accepted: bool }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentScreenSession { pub id: String, pub mode: String, pub status: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenControlCommand {
    pub kind: String,
    pub x: Option<u32>,
    pub y: Option<u32>,
    pub button: Option<String>,
    pub key: Option<String>,
    pub delta: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UserRole { Admin, Teacher }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthUser { pub id: String, pub username: String, pub role: UserRole }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSession { pub token: String, pub user: AuthUser }

#[derive(Debug, Deserialize)]
pub struct Credentials {
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub remember: bool,
}

#[derive(Debug, Deserialize)]
pub struct Registration { pub username: String, pub password: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadRequest {
    pub id: String, pub computer_id: String, pub hostname: String, pub file_name: String,
    pub original_path: String, pub size_bytes: i64, pub sha256: String,
    pub detected_at: DateTime<Utc>, pub scan_status: String, pub scan_detail: Option<String>,
    pub status: String, pub reviewed_by: Option<String>, pub reviewed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct DownloadDecisionInput { pub decision: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledApplication {
    pub computer_id: String, pub hostname: String, pub room: Option<String>,
    pub name: String, pub version: Option<String>, pub publisher: Option<String>,
    pub installed: bool, pub first_seen: DateTime<Utc>, pub last_seen: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentInstalledApplication { pub name: String, pub version: Option<String>, pub publisher: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedGame {
    pub computer_id: String, pub hostname: String, pub room: Option<String>,
    pub game_id: String, pub game_name: String, pub installed_name: String,
    pub version: Option<String>, pub publisher: Option<String>,
    pub first_seen: DateTime<Utc>, pub last_seen: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudentComputer { pub id: String, pub hostname: String }

#[derive(Debug, Deserialize)]
pub struct AgentApplicationSnapshot { pub apps: Vec<AgentInstalledApplication> }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApplicationRequest {
    pub id: String, pub name: String, pub version: Option<String>, pub publisher: Option<String>, pub reason: String,
    pub scope_type: String, pub scope_value: Option<String>, pub status: String, pub submitted_by: String,
    pub reviewed_by: Option<String>, pub review_note: Option<String>, pub submitted_at: DateTime<Utc>, pub reviewed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct ApplicationRequestInput {
    pub name: String, pub version: Option<String>, pub publisher: Option<String>, pub reason: String,
    pub scope_type: String, pub scope_value: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ApplicationRequestDecisionInput { pub decision: String, pub review_note: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApplicationPolicy {
    pub id: String, pub name: String, pub app_name: Option<String>, pub app_version: Option<String>, pub publisher: Option<String>, pub sha256: Option<String>,
    pub effect: String, pub mode: String, pub scope_type: String, pub scope_value: Option<String>, pub enabled: bool,
    pub reason: Option<String>, pub created_by: String, pub created_at: DateTime<Utc>, pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct ApplicationPolicyInput {
    pub name: String, pub app_name: Option<String>, pub app_version: Option<String>, pub publisher: Option<String>, pub sha256: Option<String>,
    pub effect: String, pub mode: String, pub scope_type: String, pub scope_value: Option<String>, pub enabled: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentApplicationPolicy {
    pub id: String, pub name: String, pub app_name: Option<String>, pub app_version: Option<String>, pub publisher: Option<String>, pub sha256: Option<String>,
    pub effect: String, pub mode: String, pub scope_type: String, pub scope_value: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AgentDownloadReport {
    pub id: String, pub file_name: String, pub original_path: String, pub quarantine_path: String,
    pub size_bytes: i64, pub sha256: String, pub detected_at: DateTime<Utc>,
    pub scan_status: String, pub scan_detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDecision {
    pub id: String, pub decision: String, pub quarantine_path: String, pub original_path: String, pub sha256: String,
}

#[derive(Debug, Deserialize)]
pub struct AgentDecisionAck { pub id: String, pub applied: bool, pub detail: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceEvent {
    pub id: i64, pub computer_id: String, pub hostname: String, pub event_type: String,
    pub severity: String, pub summary: String, pub details: Option<String>, pub created_at: DateTime<Utc>,
    pub acknowledged_by: Option<String>, pub acknowledged_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct AgentEventInput {
    pub event_type: String, pub severity: String, pub summary: String, pub details: Option<String>,
    #[serde(default)] pub dedupe_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AgentHeartbeat {
    pub hostname: String, pub windows_user: Option<String>, pub operating_system: Option<String>,
    pub ip_address: Option<String>, pub cpu: Option<String>, pub memory_gb: Option<f64>,
    pub disk_gb: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSummary {
    pub total_computers: i64, pub online_computers: i64, pub offline_computers: i64,
    pub detected_apps: i64, pub pending_apps: i64, pub security_alerts: i64,
    pub policy_violations: i64, pub recent_activity: Vec<Activity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Activity { pub id: i64, pub action: String, pub subject: String, pub created_at: DateTime<Utc> }
