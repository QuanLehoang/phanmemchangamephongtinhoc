use anyhow::{Context, Result, bail};
use chrono::{DateTime, Utc};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, HashSet}, env, fs, io::Read, path::{Path, PathBuf}, process::Command, thread, time::{Duration, Instant, SystemTime}};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct DownloadReport { id: String, file_name: String, original_path: String, quarantine_path: String, size_bytes: i64, sha256: String, detected_at: DateTime<Utc>, scan_status: String, scan_detail: Option<String> }
#[derive(Deserialize)]
struct Decision { id: String, decision: String, quarantine_path: String, original_path: String, sha256: String }
#[derive(Serialize)]
struct Ack { id: String, applied: bool, detail: Option<String> }
#[derive(Serialize)]
struct Heartbeat { hostname: String, windows_user: Option<String>, operating_system: Option<String>, ip_address: Option<String>, cpu: Option<String>, memory_gb: Option<f64>, disk_gb: Option<f64> }
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct InstalledApp { name: String, version: Option<String>, publisher: Option<String> }
#[derive(Deserialize)]
struct InstalledApps { apps: Vec<InstalledApp> }
#[derive(Serialize)]
struct ApplicationsSnapshot { apps: Vec<InstalledApp> }
#[derive(Deserialize)]
struct AgentPolicy { id: String, name: String, app_name: Option<String>, app_version: Option<String>, publisher: Option<String>, sha256: Option<String>, effect: String, mode: String, scope_type: String, scope_value: Option<String> }
#[derive(Serialize)]
struct Event { event_type: String, severity: String, summary: String, details: Option<String>, #[serde(skip_serializing_if = "Option::is_none")] dedupe_key: Option<String> }
#[derive(Clone)]
struct SeenFile { size: u64, modified: Option<SystemTime>, stable_scans: u8 }

// ==== Remote tasks: #3 chạy lệnh từ xa & #4 đọc thư mục từ máy giáo viên ====
#[derive(Deserialize)]
struct RemoteTask { id: String, kind: String, payload: serde_json::Value }
#[derive(Serialize)]
struct TaskResult { status: String, result: serde_json::Value, exit_code: Option<i32> }

fn main() -> Result<()> {
    let config_path = env::var_os("SAC_AGENT_CONFIG").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\ProgramData\THCSKL\Agent\agent.json"));
    let config = sac_agent::load_runtime_config(config_path.clone(), "Agent token is invalid")?;
    let base = config.api_base.clone();
    let client = Client::builder().timeout(Duration::from_secs(20)).build()?;
    let quarantine = env::var_os("SAC_QUARANTINE_DIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\ProgramData\THCSKL\Quarantine"));
    let manifests = quarantine.join("requests");
    fs::create_dir_all(&manifests)?;
    let allowlist = quarantine.join("approved-sha256.txt");
    let inventory_path = config_path.parent().unwrap_or(Path::new(".")).join("software-inventory.json");
    let roots = download_roots();
    let mut seen = HashMap::<PathBuf, SeenFile>::new();
    let mut hashes = load_allowlist(&allowlist);
    let mut last_heartbeat = Instant::now() - Duration::from_secs(60);
    let mut last_inventory = Instant::now() - Duration::from_secs(300);

    loop {
        if let Err(error) = retry_reports(&client, &base, &config.token, &manifests) { eprintln!("report retry: {error:#}"); }
        if let Err(error) = apply_decisions(&client, &base, &config.token, &allowlist, &quarantine, &roots, &mut hashes) { eprintln!("decision poll: {error:#}"); }
        if let Err(error) = poll_tasks(&client, &base, &config.token) { eprintln!("remote tasks: {error:#}"); }
        if let Err(error) = scan_downloads(&client, &base, &config.token, &quarantine, &manifests, &roots, &mut seen, &hashes) { eprintln!("download scan: {error:#}"); }
        if last_heartbeat.elapsed() >= Duration::from_secs(60) {
            if let Err(error) = send_heartbeat(&client, &base, &config.token) { eprintln!("heartbeat: {error:#}"); }
            last_heartbeat = Instant::now();
        }
        if last_inventory.elapsed() >= Duration::from_secs(300) {
            if let Err(error) = sync_installed_apps(&client, &base, &config.token, &inventory_path) { eprintln!("software inventory: {error:#}"); }
            last_inventory = Instant::now();
        }
        thread::sleep(Duration::from_secs(2));
    }
}

fn api(client: &Client, base: &str, token: &str, path: &str) -> reqwest::blocking::RequestBuilder {
    client.post(format!("{base}/api{path}")).bearer_auth(token)
}
fn download_roots() -> Vec<PathBuf> {
    if let Some(raw) = env::var_os("SAC_DOWNLOAD_ROOTS") {
        return env::split_paths(&raw).collect();
    }
    let drive = env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
    let users = PathBuf::from(format!("{}\\Users", drive.trim_end_matches('\\')));
    fs::read_dir(users).into_iter().flatten().flatten().map(|entry| entry.path().join("Downloads"))
        .filter(|path| path.is_dir()).collect()
}

fn scan_downloads(client: &Client, base: &str, token: &str, quarantine: &Path, manifests: &Path, roots: &[PathBuf], seen: &mut HashMap<PathBuf, SeenFile>, allowlist: &HashSet<String>) -> Result<()> {
    let mut present = HashSet::new();
    for root in roots {
        let mut stack = vec![(root.clone(), 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if depth > 10 { continue; }
            let Ok(entries) = fs::read_dir(&dir) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(file_type) = entry.file_type() else { continue };
                if file_type.is_symlink() { continue; }
                if file_type.is_dir() { stack.push((path, depth + 1)); continue; }
                let extension = path.extension().and_then(|v|v.to_str()).unwrap_or("").to_ascii_lowercase();
                if !matches!(extension.as_str(), "exe"|"msi") { continue; }
                present.insert(path.clone());
                let Ok(meta) = entry.metadata() else { continue };
                let modified = meta.modified().ok(); let size = meta.len();
                let prior = seen.get(&path).cloned();
                let stable = prior.as_ref().filter(|old| old.size == size && old.modified == modified).map_or(0, |old| old.stable_scans.saturating_add(1));
                seen.insert(path.clone(), SeenFile { size, modified, stable_scans: stable });
                if stable < 2 { continue; }
                let hash = match sha256_file(&path) { Ok(value) => value, Err(_) => continue };
                if allowlist.contains(&hash) { seen.remove(&path); continue; }
                let id = Uuid::new_v4().to_string();
                let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
                let destination = quarantine.join(format!("{id}_{name}"));
                if !restrict_acl(&path) {
                    let _ = send_event(client, base, token, Event { event_type:"quarantine_acl_failed".into(), severity:"critical".into(), summary:format!("Không thể khóa quyền truy cập file {name}"), details:Some(path.to_string_lossy().to_string()), dedupe_key:None });
                    seen.remove(&path); continue;
                }
                if let Err(error) = move_file(&path, &destination) { let _ = reset_acl(&path); eprintln!("cannot quarantine {}: {error}", path.display()); continue; }
                if !restrict_acl(&destination) {
                    let _ = send_event(client, base, token, Event { event_type:"quarantine_acl_failed".into(), severity:"critical".into(), summary:format!("Không thể khóa quyền truy cập file cách ly {name}"), details:Some(destination.to_string_lossy().to_string()), dedupe_key:None });
                    seen.remove(&path); continue;
                }
                seen.remove(&path);
                let (scan_status, scan_detail) = scan_with_defender(&destination);
                let report = DownloadReport {
                    id: id.clone(), file_name: name.clone(), original_path: path.to_string_lossy().to_string(),
                    quarantine_path: destination.to_string_lossy().to_string(), size_bytes: size as i64,
                    sha256: hash, detected_at: Utc::now(), scan_status: scan_status.to_string(), scan_detail,
                };
                let manifest = manifests.join(format!("{id}.json"));
                fs::write(&manifest, serde_json::to_vec(&report)?)?;
                match api(client, base, token, "/agent/downloads").json(&report).send() {
                    Ok(response) if response.status().is_success() => { let _ = fs::remove_file(&manifest); }
                    Ok(response) => eprintln!("download report returned {}", response.status()),
                    Err(error) => eprintln!("download report queued: {error}"),
                }
                notify_users(&format!("File {} đã được chuyển vào vùng cách ly. {}", name, if scan_status == "clean" { "Đang chờ giáo viên phòng tin duyệt." } else { "Không mở file này; kết quả quét chưa sạch hoặc chưa xác định." }));
            }
        }
    }
    seen.retain(|path, _| present.contains(path));
    Ok(())
}

fn retry_reports(client: &Client, base: &str, token: &str, manifests: &Path) -> Result<()> {
    for entry in fs::read_dir(manifests)?.flatten() {
        if entry.path().extension().and_then(|v|v.to_str()) != Some("json") { continue; }
        let bytes = match fs::read(entry.path()) { Ok(value) => value, Err(_) => continue };
        let report: DownloadReport = match serde_json::from_slice(&bytes) { Ok(value) => value, Err(_) => continue };
        if api(client, base, token, "/agent/downloads").json(&report).send().is_ok_and(|r|r.status().is_success()) { let _ = fs::remove_file(entry.path()); }
    }
    Ok(())
}

fn apply_decisions(client: &Client, base: &str, token: &str, allowlist: &Path, quarantine_root: &Path, download_roots: &[PathBuf], hashes: &mut HashSet<String>) -> Result<()> {
    let response = client.get(format!("{base}/api/agent/decisions")).bearer_auth(token).send()?;
    if !response.status().is_success() { bail!("decision API returned {}", response.status()); }
    for decision in response.json::<Vec<Decision>>()? {
        let quarantine = PathBuf::from(&decision.quarantine_path);
        let original = PathBuf::from(&decision.original_path);
        if !is_within_existing(&quarantine, quarantine_root) || !is_within_downloads(&original, download_roots) {
            let _ = send_event(client, base, token, Event { event_type:"invalid_file_decision_path".into(), severity:"critical".into(), summary:"Agent từ chối quyết định có đường dẫn ngoài vùng cho phép".into(), details:Some(decision.id), dedupe_key:None });
            continue;
        }
        let applied = if decision.decision == "approved" {
            if !quarantine.exists() { sha256_file(&original).is_ok_and(|hash| hash == decision.sha256) && reset_acl(&original) }
            else if original.exists() { false } else if let Some(parent) = original.parent() {
                if fs::create_dir_all(parent).is_err() || move_file(&quarantine, &original).is_err() { false }
                else {
                    let acl = reset_acl(&original);
                    if acl { true } else { if move_file(&original, &quarantine).is_ok() { let _ = restrict_acl(&quarantine); } false }
                }
            } else { false }
        } else if decision.decision == "rejected" {
            !quarantine.exists() || fs::remove_file(&quarantine).is_ok()
        } else { false };
        if applied && decision.decision == "approved" {
            if let Ok(hash) = sha256_file(&original) {
                if hashes.insert(hash.clone()) {
                    let mut contents = fs::read_to_string(allowlist).unwrap_or_default();
                    contents.push_str(&hash); contents.push('\n');
                    let _ = fs::write(allowlist, contents);
                }
            }
        }
        if applied {
            notify_users(if decision.decision == "approved" { "Giáo viên đã duyệt file. File đã được trả về thư mục Downloads." } else { "Giáo viên đã từ chối file; file bị xóa khỏi vùng cách ly. Không tải hoặc mở các file lạ." });
            let _ = api(client, base, token, "/agent/decision-ack").json(&Ack { id: decision.id, applied, detail: None }).send();
        }
    }
    Ok(())
}

// Kéo task từ server (chạy lệnh / đọc thư mục), thực thi và báo kết quả về.
fn poll_tasks(client: &Client, base: &str, token: &str) -> Result<()> {
    let response = client.get(format!("{base}/api/agent/tasks")).bearer_auth(token).send()?;
    if !response.status().is_success() { return Ok(()); }
    let tasks: Vec<RemoteTask> = response.json()?;
    for task in tasks {
        let result = execute_task(&task);
        let _ = client.post(format!("{base}/api/agent/tasks/{}/result", task.id))
            .bearer_auth(token).json(&result).send();
    }
    Ok(())
}

const MAX_LIST_DIR_ENTRIES: usize = 500;
const MAX_COMMAND_OUTPUT_CHARS: usize = 20000;

fn execute_task(task: &RemoteTask) -> TaskResult {
    match task.kind.as_str() {
        "command" => {
            let command = task.payload.get("command").and_then(|v| v.as_str()).unwrap_or_default().trim();
            if command.is_empty() {
                return TaskResult { status: "denied".into(), result: serde_json::json!({"error": "Lệnh trống"}), exit_code: Some(-1) };
            }
            match Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command])
                .output()
            {
                Ok(output) => {
                    let stdout: String = String::from_utf8_lossy(&output.stdout).chars().take(MAX_COMMAND_OUTPUT_CHARS).collect();
                    let stderr: String = String::from_utf8_lossy(&output.stderr).chars().take(MAX_COMMAND_OUTPUT_CHARS / 2).collect();
                    let code = output.status.code().unwrap_or(-1);
                    let status = if output.status.success() { "done" } else { "failed" };
                    TaskResult { status: status.into(), result: serde_json::json!({ "stdout": stdout, "stderr": stderr }), exit_code: Some(code) }
                }
                Err(error) => TaskResult { status: "failed".into(), result: serde_json::json!({"error": error.to_string()}), exit_code: Some(-1) },
            }
        }
        "list_dir" => {
            let path = task.payload.get("path").and_then(|v| v.as_str()).unwrap_or_default().trim();
            if path.is_empty() {
                return TaskResult { status: "denied".into(), result: serde_json::json!({"error": "Đường dẫn trống"}), exit_code: Some(-1) };
            }
            match fs::read_dir(path) {
                Ok(entries) => {
                    let mut items: Vec<serde_json::Value> = entries
                        .flatten()
                        .take(MAX_LIST_DIR_ENTRIES)
                        .map(|entry| {
                            let meta = entry.metadata().ok();
                            serde_json::json!({
                                "name": entry.file_name().to_string_lossy(),
                                "is_dir": meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
                                "size_bytes": meta.as_ref().map(|m| m.len()).unwrap_or(0),
                            })
                        })
                        .collect();
                    items.sort_by(|a, b| {
                        let da = a.get("is_dir").and_then(|v| v.as_bool()).unwrap_or(false);
                        let db = b.get("is_dir").and_then(|v| v.as_bool()).unwrap_or(false);
                        db.cmp(&da).then_with(|| {
                            a.get("name").and_then(|v| v.as_str()).unwrap_or_default()
                                .cmp(b.get("name").and_then(|v| v.as_str()).unwrap_or_default())
                        })
                    });
                    TaskResult { status: "done".into(), result: serde_json::json!({ "path": path, "entries": items }), exit_code: Some(0) }
                }
                Err(error) => TaskResult {
                    status: "failed".into(),
                    result: serde_json::json!({ "path": path, "error": format!("{error}") }),
                    exit_code: Some(-1),
                },
            }
        }
        _ => TaskResult { status: "denied".into(), result: serde_json::json!({"error": "Loại task không hỗ trợ"}), exit_code: Some(-1) },
    }
}

fn send_heartbeat(client: &Client, base: &str, token: &str) -> Result<()> {
    let hostname = env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows-PC".into());
    let inventory = collect_machine_info().unwrap_or_default();
    let local_ip = std::net::UdpSocket::bind("0.0.0.0:0").ok().and_then(|socket| { socket.connect("1.1.1.1:80").ok()?; socket.local_addr().ok().map(|a|a.ip().to_string()) });
    let body = Heartbeat { hostname, windows_user: inventory.windows_user, operating_system: inventory.operating_system, ip_address: local_ip, cpu: inventory.cpu, memory_gb: inventory.memory_gb, disk_gb: inventory.disk_gb };
    let response = api(client, base, token, "/agent/heartbeat").json(&body).send()?;
    if !response.status().is_success() { bail!("heartbeat API returned {}", response.status()); }
    Ok(())
}

#[derive(Deserialize, Default)]
struct MachineInfo { windows_user: Option<String>, operating_system: Option<String>, cpu: Option<String>, memory_gb: Option<f64>, disk_gb: Option<f64> }
fn collect_machine_info() -> Result<MachineInfo> {
    let script = "$cs=Get-CimInstance Win32_ComputerSystem; $os=Get-CimInstance Win32_OperatingSystem; $cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name); $d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='$env:SystemDrive'\"; [pscustomobject]@{windows_user=$cs.UserName; operating_system=\"$($os.Caption) $($os.Version)\"; cpu=$cpu; memory_gb=[math]::Round($cs.TotalPhysicalMemory/1GB,1); disk_gb=if($d){[math]::Round($d.Size/1GB,1)}else{$null}} | ConvertTo-Json -Compress";
    let output = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", script]).output()?;
    if !output.status.success() { bail!("Windows inventory query failed"); }
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn sync_installed_apps(client: &Client, base: &str, token: &str, inventory_path: &Path) -> Result<()> {
    let script = r#"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$paths = @(
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'Registry::HKEY_USERS\*\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'Registry::HKEY_USERS\*\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$registry = @($paths | ForEach-Object { Get-ItemProperty -Path $_ -ErrorAction SilentlyContinue } |
    Where-Object DisplayName | ForEach-Object {
        [pscustomobject]@{name=[string]$_.DisplayName; version=[string]$_.DisplayVersion; publisher=[string]$_.Publisher}
    })
$packages = @(Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue | Where-Object Name | ForEach-Object {
    [pscustomobject]@{name=$_.Name; version=$_.Version.ToString(); publisher=$_.Publisher}
})
$apps = @($registry + $packages | Sort-Object name,version,publisher -Unique)
[pscustomobject]@{apps=$apps} | ConvertTo-Json -Compress
"#;
    let output = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", script]).output()?;
    if !output.status.success() { bail!("installed-app inventory query failed"); }
    let mut current: Vec<InstalledApp> = serde_json::from_slice::<InstalledApps>(&output.stdout)?.apps;
    current.sort();
    let response = api(client, base, token, "/agent/applications").json(&ApplicationsSnapshot { apps: current.clone() }).send()?;
    if !response.status().is_success() { bail!("application inventory API returned {}", response.status()); }
    let response = client.get(format!("{base}/api/agent/policies")).bearer_auth(token).send()?;
    if !response.status().is_success() { bail!("application policy API returned {}", response.status()); }
    let policies=response.json::<Vec<AgentPolicy>>()?;
    let strict_scope=policies.iter().filter(|p|p.effect=="allow"&&p.mode=="block"&&(p.app_name.is_some()||p.publisher.is_some()))
        .max_by_key(|p|scope_rank(&p.scope_type));
    for app in &current {
        let blocked=policies.iter().find(|p|p.effect=="block"&&policy_matches(p,app));
        if let Some(policy)=blocked {
            report_policy_violation(client,base,token,policy,app)?;
            continue;
        }
        if let Some(scope_policy)=strict_scope {
            let on_allowlist=policies.iter().any(|p|p.effect=="allow"&&p.scope_type==scope_policy.scope_type&&p.scope_value==scope_policy.scope_value&&policy_matches(p,app));
            if !on_allowlist { report_policy_violation(client,base,token,scope_policy,app)?; }
        }
    }
    if !inventory_path.exists() {
        fs::write(inventory_path, serde_json::to_vec(&current)?)?;
        return Ok(());
    }
    let mut previous: Vec<InstalledApp> = serde_json::from_slice(&fs::read(inventory_path)?)?;
    previous.sort();
    if current != previous {
        let previous_names: HashSet<_> = previous.iter().map(|app|(&app.name,&app.version)).collect();
        let current_names: HashSet<_> = current.iter().map(|app|(&app.name,&app.version)).collect();
        let added: Vec<_> = current.iter().filter(|app|!previous_names.contains(&(&app.name,&app.version))).take(100).cloned().collect();
        let removed: Vec<_> = previous.iter().filter(|app|!current_names.contains(&(&app.name,&app.version))).take(100).cloned().collect();
        let details = serde_json::json!({"added_or_updated":added,"removed_or_updated":removed}).to_string();
        send_event(client, base, token, Event { event_type:"software_inventory_changed".into(), severity:"info".into(), summary:"Danh sách phần mềm đã cài đặt thay đổi".into(), details:Some(details), dedupe_key:None })?;
        fs::write(inventory_path, serde_json::to_vec(&current)?)?;
    }
    Ok(())
}

fn send_event(client: &Client, base: &str, token: &str, event: Event) -> Result<()> {
    let response = api(client, base, token, "/agent/events").json(&event).send()?;
    if !response.status().is_success() { bail!("event API returned {}", response.status()); }
    Ok(())
}

fn scope_rank(value:&str)->u8{match value{"school"=>0,"room"=>1,"computer"=>2,_=>0}}
fn policy_matches(policy:&AgentPolicy,app:&InstalledApp)->bool{
    (policy.app_name.is_some()||policy.publisher.is_some())
        && policy.app_name.as_ref().is_none_or(|value|value.eq_ignore_ascii_case(&app.name))
        && policy.app_version.as_ref().is_none_or(|value|app.version.as_ref().is_some_and(|version|value.eq_ignore_ascii_case(version)))
        && policy.publisher.as_ref().is_none_or(|value|app.publisher.as_ref().is_some_and(|publisher|value.eq_ignore_ascii_case(publisher)))
}
fn report_policy_violation(client:&Client,base:&str,token:&str,policy:&AgentPolicy,app:&InstalledApp)->Result<()>{
    let severity=match policy.mode.as_str(){"block"=>"critical","warn"=>"warning",_=>"info"};
    let summary=if policy.effect=="allow"{format!("Ứng dụng {} không nằm trong allowlist",app.name)}
        else if policy.mode=="block"{format!("Ứng dụng {} vi phạm chính sách chặn",app.name)}
        else if policy.mode=="warn"{format!("Ứng dụng {} khớp quy tắc cảnh báo",app.name)}
        else{format!("Ứng dụng {} khớp quy tắc kiểm tra",app.name)};
    let details=serde_json::json!({"policy_id":policy.id,"policy":policy.name,"application":app.name,"publisher":app.publisher,"version":app.version,"sha256_rule":policy.sha256}).to_string();
    let key=format!("policy:{}:{}:{}:{}",policy.id,app.name.to_ascii_lowercase(),app.version.as_deref().unwrap_or(""),Utc::now().format("%Y%m%d"));
    send_event(client,base,token,Event{event_type:"application_policy_violation".into(),severity:severity.into(),summary,details:Some(details),dedupe_key:Some(key)})
}

fn scan_with_defender(path: &Path) -> (&'static str, Option<String>) {
    let mut candidates = Vec::new();
    if let Ok(platform_root) = env::var("ProgramData") {
        if let Ok(entries) = fs::read_dir(Path::new(&platform_root).join("Microsoft/Windows Defender/Platform")) {
            let mut paths: Vec<_> = entries.flatten().map(|e|e.path().join("MpCmdRun.exe")).filter(|p|p.exists()).collect();
            paths.sort(); paths.reverse(); candidates.extend(paths);
        }
    }
    if let Ok(program_files) = env::var("ProgramFiles") { candidates.push(Path::new(&program_files).join("Windows Defender/MpCmdRun.exe")); }
    if let Some(command) = candidates.into_iter().find(|p|p.exists()) {
        return match Command::new(command).args(["-Scan", "-ScanType", "3", "-File"]).arg(path).output() {
            Ok(output) if output.status.success() && path.exists() => ("clean", Some("Microsoft Defender không phát hiện mối đe dọa.".into())),
            Ok(_) if !path.exists() => ("threat", Some("Microsoft Defender đã cách ly hoặc xóa file trong khi quét.".into())),
            Ok(output) => ("error", Some(format!("Microsoft Defender trả mã {}: {}", output.status.code().unwrap_or(-1), String::from_utf8_lossy(&output.stdout).chars().take(400).collect::<String>()))),
            Err(error) => ("error", Some(error.to_string())),
        };
    }
    ("unavailable", Some("Không tìm thấy Microsoft Defender MpCmdRun.exe.".into()))
}

fn move_file(source: &Path, destination: &Path) -> Result<()> {
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(first) => { fs::copy(source, destination).with_context(|| format!("move failed ({first})"))?; fs::remove_file(source)?; Ok(()) }
    }
}
fn reset_acl(path: &Path) -> bool { Command::new("icacls.exe").arg(path).arg("/reset").status().is_ok_and(|status|status.success()) }
fn restrict_acl(path: &Path) -> bool {
    let owner = Command::new("icacls.exe").arg(path).args(["/setowner", "*S-1-5-18"]).status().is_ok_and(|status|status.success());
    owner && Command::new("icacls.exe").arg(path).args(["/inheritance:r", "/grant:r", "*S-1-5-18:F", "*S-1-5-32-544:F"]).status().is_ok_and(|status|status.success())
}
fn is_within_existing(path: &Path, root: &Path) -> bool {
    let (Ok(candidate),Ok(root)) = (fs::canonicalize(path),fs::canonicalize(root)) else { return false };
    path_below(&candidate, &root)
}
fn is_within_downloads(path: &Path, roots: &[PathBuf]) -> bool {
    let candidate = if path.exists() { fs::canonicalize(path).ok() } else { path.parent().and_then(|parent|fs::canonicalize(parent).ok()).and_then(|parent|path.file_name().map(|name|parent.join(name))) };
    let Some(candidate) = candidate else { return false };
    roots.iter().any(|root|fs::canonicalize(root).is_ok_and(|root|path_below(&candidate,&root)))
}
fn path_below(path: &Path, root: &Path) -> bool {
    let path = path.to_string_lossy().replace('/',"\\").to_ascii_lowercase();
    let mut root = root.to_string_lossy().replace('/',"\\").to_ascii_lowercase();
    while root.ends_with('\\') { root.pop(); }
    path == root || path.starts_with(&(root + "\\"))
}
fn sha256_file(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?; let mut digest = Sha256::new(); let mut buffer = [0u8; 64*1024];
    loop { let count = file.read(&mut buffer)?; if count == 0 { break; } digest.update(&buffer[..count]); }
    Ok(hex::encode(digest.finalize()))
}
fn load_allowlist(path: &Path) -> HashSet<String> { fs::read_to_string(path).unwrap_or_default().lines().map(|line|line.trim().to_ascii_lowercase()).filter(|v|v.len()==64).collect() }
fn notify_users(message: &str) {
    let _ = Command::new("msg.exe").args(["*", "/time:60", message]).output();
}
