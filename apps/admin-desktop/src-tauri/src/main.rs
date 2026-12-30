#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod school_api;

use std::{env, fs, net::{Ipv4Addr, UdpSocket}, path::PathBuf, process::Command, time::{Duration, Instant}};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[tauri::command]
fn machine_hostname() -> String {
    env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows-PC".into())
}

#[tauri::command]
fn startup_enabled() -> Result<bool, String> {
    let value = run_startup_settings(None)?;
    Ok(value.trim() == "enabled")
}

#[tauri::command]
fn set_startup_enabled(enabled: bool) -> Result<(), String> {
    run_startup_settings(Some(enabled)).map(|_| ())
}

fn run_startup_settings(enabled: Option<bool>) -> Result<String, String> {
    let exe = env::current_exe().map_err(|error| error.to_string())?;
    let system_root = env::var_os("SystemRoot").ok_or("Không tìm thấy thư mục Windows.")?;
    let powershell = PathBuf::from(system_root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let action = match enabled {
        None => "read",
        Some(true) => "enable",
        Some(false) => "disable",
    };
    let script = r#"
$ErrorActionPreference = 'Stop'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'THCSKL Desktop'
$command = '"' + $env:THCSKL_STARTUP_EXE + '"'
if ($env:THCSKL_STARTUP_ACTION -eq 'enable') {
    if (-not (Test-Path -LiteralPath $runKey)) { New-Item -Path $runKey -Force | Out-Null }
    New-ItemProperty -LiteralPath $runKey -Name $name -Value $command -PropertyType String -Force | Out-Null
} elseif ($env:THCSKL_STARTUP_ACTION -eq 'disable') {
    if ($null -ne (Get-ItemProperty -LiteralPath $runKey -Name $name -ErrorAction SilentlyContinue)) {
        Remove-ItemProperty -LiteralPath $runKey -Name $name
    }
} else {
    $entry = Get-ItemProperty -LiteralPath $runKey -Name $name -ErrorAction SilentlyContinue
    if ($entry -and $entry.$name -eq $command) { 'enabled' }
}
"#;
    let output = Command::new(powershell)
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("THCSKL_STARTUP_EXE", exe)
        .env("THCSKL_STARTUP_ACTION", action)
        .creation_flags(0x08000000)
        .output()
        .map_err(|error| format!("Không mở được tùy chọn khởi động Windows: {error}"))?;
    if !output.status.success() {
        return Err("Không cập nhật được tùy chọn khởi động Windows cho tài khoản này.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[tauri::command]
fn discover_central_server(room_code: Option<String>) -> Result<String, String> {
    let code=room_code.unwrap_or_default().trim().to_owned();
    if !code.is_empty() && (code.len()!=10 || !code.bytes().all(|b|b.is_ascii_digit())) {
        return Err("Mã phòng phải gồm 10 chữ số.".into());
    }
    let socket=UdpSocket::bind("0.0.0.0:0").map_err(|error|format!("Không mở được dò tìm LAN: {error}"))?;
    socket.set_broadcast(true).map_err(|error|format!("Không bật được dò tìm LAN: {error}"))?;
    socket.set_read_timeout(Some(Duration::from_millis(300))).map_err(|error|error.to_string())?;
    let message=if code.is_empty(){"THCSKL_DISCOVER_V1".to_owned()}else{format!("THCSKL_DISCOVER_V1 {code}")};
    socket.send_to(message.as_bytes(),"255.255.255.255:8788").map_err(|error|format!("Không gửi được yêu cầu tìm máy chủ: {error}"))?;
    let deadline=Instant::now()+Duration::from_secs(5);
    let mut buffer=[0u8;256];
    while Instant::now()<deadline {
        match socket.recv_from(&mut buffer) {
            Ok((length,peer)) if is_private_ip(peer.ip()) => {
                let Ok(reply)=std::str::from_utf8(&buffer[..length]) else {continue};
                let Some(api_base)=reply.strip_prefix("THCSKL_SERVER_V1|") else {continue};
                if is_allowed_lan_api(api_base){return Ok(api_base.trim_end_matches('/').to_owned())}
            }
            Ok(_) => continue,
            Err(error) if matches!(error.kind(),std::io::ErrorKind::WouldBlock|std::io::ErrorKind::TimedOut) => continue,
            Err(error) => return Err(format!("Lỗi khi tìm máy chủ: {error}")),
        }
    }
    Err("Không tìm thấy máy chủ trong mạng LAN. Kiểm tra máy host đang chạy và mạng trường cho phép UDP 8788.".into())
}

#[tauri::command]
fn check_agent_installer() -> Result<(), String> {
    installer_directory().map(|_| ())
}

fn installer_directory() -> Result<PathBuf, String> {
    let app_dir=env::current_exe().map_err(|error|error.to_string())?.parent().map(PathBuf::from).ok_or("Không xác định được thư mục ứng dụng.")?;
    for name in ["install-agent.ps1", "sac-agent.exe", "sac-screen-client.exe", "apply-game-blocking.ps1", "game-blocklist.json"] {
        if !app_dir.join(name).is_file() {
            return Err(format!("Thiếu {name}. Hãy mở THCSKL.exe từ thư mục đã giải nén đầy đủ bộ cài Windows."));
        }
    }
    Ok(app_dir)
}

#[tauri::command]
fn install_student_agent(api_base:String,agent_token:String,screen_token:String)->Result<(),String>{
    if !is_allowed_lan_api(&api_base){return Err("Địa chỉ máy chủ phải dùng HTTPS hoặc là IP riêng trong mạng LAN.".into())}
    if agent_token.len()<32||screen_token.len()<32{return Err("Mã Agent hoặc Screen Client không hợp lệ.".into())}
    let app_dir = installer_directory()?;
    let installer=app_dir.join("install-agent.ps1");
    let binary=app_dir.join("sac-agent.exe");
    let local=env::var_os("LOCALAPPDATA").map(PathBuf::from).ok_or("Không tìm thấy thư mục hồ sơ Windows.")?;
    let temp_script=local.join(format!("THCSKL-setup-{}.ps1",uuid::Uuid::new_v4().simple()));
    let script=format!(
        "$ErrorActionPreference='Stop'\n& {} -ApiBase {} -AgentToken {} -ScreenToken {} -BinaryPath {}\nif (-not $?) {{ exit 1 }}\n",
        ps_quote(&installer.to_string_lossy()),ps_quote(&api_base),ps_quote(&agent_token),ps_quote(&screen_token),ps_quote(&binary.to_string_lossy())
    );
    fs::write(&temp_script, format!("\u{feff}{script}"))
        .map_err(|error| format!("Không tạo được cấu hình cài đặt: {error}"))?;
    let powershell=env::var("SystemRoot").unwrap_or_else(|_|r"C:\Windows".into());
    let powershell=PathBuf::from(powershell).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let elevated_script=format!(
        "$p=Start-Process -FilePath {} -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',{}); exit $p.ExitCode",
        ps_quote(&powershell.to_string_lossy()), ps_quote(&temp_script.to_string_lossy())
    );
    let result=Command::new(&powershell).args(["-NoProfile","-NonInteractive","-Command",&elevated_script]).creation_flags(0x08000000).status();
    let _=fs::remove_file(&temp_script);
    match result {
        Ok(status) if status.success()=>Ok(()),
        Ok(_)=>Err("Chưa cài được Agent. Hãy chấp thuận yêu cầu quản trị viên Windows rồi thử lại.".into()),
        Err(error)=>Err(format!("Không khởi động được cài đặt Agent: {error}")),
    }
}

fn ps_quote(value:&str)->String{format!("'{}'",value.replace('\'',"''"))}
fn is_allowed_lan_api(value:&str)->bool{
    let Some((scheme,rest))=value.split_once("://") else {return false};
    if scheme=="https"{return true}
    if scheme!="http"{return false}
    let authority=rest.split('/').next().unwrap_or_default();
    let host=authority.rsplit('@').next().unwrap_or_default().split(':').next().unwrap_or_default();
    host.parse::<Ipv4Addr>().is_ok_and(|ip|ip.is_private()||ip.is_loopback())
}
fn is_private_ip(ip:std::net::IpAddr)->bool{match ip{std::net::IpAddr::V4(value)=>value.is_private()||value.is_loopback(),std::net::IpAddr::V6(value)=>value.is_loopback()||value.is_unique_local()}}

fn main(){
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![machine_hostname, startup_enabled, set_startup_enabled, discover_central_server,check_agent_installer,install_student_agent,school_api::request_school_api])
        .run(tauri::generate_context!())
        .expect("failed to run School App Control desktop app");
}
