
#![windows_subsystem = "windows"]

use anyhow::{Context, Result, bail};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::{env, fs, path::PathBuf, process::Command, thread, time::Duration};

#[derive(Deserialize)]
struct Config { api_base: String, token: String }
#[derive(Deserialize)]
struct ScreenSession { id: String, mode: String, status: String, teacher: String }
#[derive(Serialize)]
struct Decision { session_id: String, accepted: bool }
#[derive(Deserialize)]
struct CommandEnvelope { command: ScreenCommand }
#[derive(Deserialize)]
struct ScreenCommand { kind: String, x: Option<u32>, y: Option<u32>, button: Option<String>, key: Option<String>, delta: Option<i32> }

fn main() -> Result<()> {
    let config_path = env::args_os().skip(1).next().map(PathBuf::from)
        .or_else(|| env::var_os("SAC_SCREEN_CONFIG").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData\THCSKL\ScreenClient\screen.json"));
    let config: Config = serde_json::from_slice(&fs::read(&config_path).with_context(||format!("Không đọc được cấu hình chia sẻ: {}",config_path.display()))?)?;
    if config.token.len() < 32 { bail!("Mã chia sẻ màn hình không hợp lệ"); }
    let base = config.api_base.trim_end_matches('/').to_string();
    if !api_base_allowed(&base) { bail!("API phải dùng HTTPS hoặc máy chủ IPv4 riêng trong mạng LAN trường"); }
    let client = Client::builder().timeout(Duration::from_secs(8)).build()?;
    let jpeg_path = env::temp_dir().join(format!("thcskl-screen-{}.jpg",std::process::id()));
    loop {
        match client.get(format!("{base}/api/screen-client/sessions")).bearer_auth(&config.token).send() {
            Ok(response) if response.status().is_success() => {
                let sessions = response.json::<Vec<ScreenSession>>()?;
                for session in sessions.iter().filter(|s|s.status=="pending") {
                    let accepted = ask_consent(&session.teacher,&session.mode)?;
                    let response=client.post(format!("{base}/api/screen-client/decision")).bearer_auth(&config.token).json(&Decision{session_id:session.id.clone(),accepted}).send()?;
                    if !response.status().is_success(){eprintln!("screen consent API returned {}",response.status());}
                }
                for session in sessions.iter().filter(|s|s.status=="active") {
                    if let Err(error)=capture_and_send(&client,&base,&config.token,&session.id,&jpeg_path){eprintln!("screen frame: {error:#}");}
                    if session.mode=="control" {
                        if let Err(error)=apply_commands(&client,&base,&config.token,&session.id){eprintln!("screen control: {error:#}");}
                    }
                }
            }
            Ok(response) => eprintln!("screen session API returned {}",response.status()),
            Err(error) => eprintln!("screen session poll: {error}"),
        }
        thread::sleep(Duration::from_millis(900));
    }
}

fn api_base_allowed(value:&str)->bool{
    let Ok(url)=reqwest::Url::parse(value) else{return false};
    if url.scheme()=="https"{return true}
    if url.scheme()!="http"{return false}
    let Some(host)=url.host_str() else{return false};
    host.eq_ignore_ascii_case("localhost")||host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip|ip.is_private()||ip.is_loopback())
}

fn ask_consent(teacher:&str,mode:&str)->Result<bool>{
    let action=if mode=="control"{"XEM VÀ ĐIỀU KHIỂN"}else{"XEM MÀN HÌNH"};
    let teacher=teacher.replace("'","''");
    let script=format!("Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $r=[System.Windows.Forms.MessageBox]::Show('Giáo viên {teacher} yêu cầu {action} máy tính này. Cho phép trong tối đa 30 phút?','Yêu cầu chia sẻ màn hình',[System.Windows.Forms.MessageBoxButtons]::YesNo,[System.Windows.Forms.MessageBoxIcon]::Question); if($r -eq [System.Windows.Forms.DialogResult]::Yes){{'yes'}}else{{'no'}}");
    let output=Command::new("powershell.exe").args(["-NoProfile","-WindowStyle","Hidden","-ExecutionPolicy","Bypass","-Command",&script]).output()?;
    Ok(String::from_utf8_lossy(&output.stdout).trim().eq_ignore_ascii_case("yes"))
}

fn capture_and_send(client:&Client,base:&str,token:&str,session_id:&str,path:&PathBuf)->Result<()>{
    let escaped=path.to_string_lossy().replace("'","''");
    let script=format!(r#"Add-Type -AssemblyName System.Drawing; Add-Type -AssemblyName System.Windows.Forms; $r=[System.Windows.Forms.SystemInformation]::VirtualScreen; if($r.Width -lt 1 -or $r.Height -lt 1){{exit 2}}; if(Test-Path -LiteralPath '{escaped}'){{Remove-Item -LiteralPath '{escaped}' -Force}}; $src=New-Object System.Drawing.Bitmap($r.Width,$r.Height); $sg=[System.Drawing.Graphics]::FromImage($src); $sg.CopyFromScreen($r.X,$r.Y,0,0,$src.Size); $w=800; $h=[Math]::Max(1,[int]($r.Height*$w/$r.Width)); $dst=New-Object System.Drawing.Bitmap($w,$h); $g=[System.Drawing.Graphics]::FromImage($dst); $g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $g.DrawImage($src,0,0,$w,$h); $enc=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object {{$_.MimeType -eq 'image/jpeg'}}; $ep=New-Object System.Drawing.Imaging.EncoderParameters(1); $ep.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality,[long]48); $dst.Save('{escaped}',$enc,$ep); $g.Dispose(); $sg.Dispose(); $dst.Dispose(); $src.Dispose();"#);
    let output=Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-WindowStyle","Hidden","-ExecutionPolicy","Bypass","-Command",&script]).output()?;
    if !output.status.success(){bail!("Không chụp được màn hình desktop người dùng")}
    let jpeg=fs::read(path)?;
    if jpeg.len()>750_000{bail!("Ảnh màn hình vượt giới hạn tải lên")}
    let response=client.post(format!("{base}/api/screen-client/{session_id}/frame")).bearer_auth(token).header("content-type","image/jpeg").body(jpeg).send()?;
    if !response.status().is_success(){bail!("screen frame API returned {}",response.status())}
    Ok(())
}

fn apply_commands(client:&Client,base:&str,token:&str,session_id:&str)->Result<()>{
    let response=client.get(format!("{base}/api/screen-client/{session_id}/commands")).bearer_auth(token).send()?;
    if !response.status().is_success(){return Ok(())}
    let commands=response.json::<Vec<CommandEnvelope>>()?;
    if commands.is_empty(){return Ok(())}
    let actions:Vec<_>=commands.iter().filter_map(|envelope|command_script(&envelope.command)).collect();
    if actions.is_empty(){return Ok(())}
    let script=format!("Add-Type -AssemblyName System.Windows.Forms; Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class THCSKLInput {{ [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f,uint dx,uint dy,uint data,UIntPtr extra); }}'; $r=[System.Windows.Forms.SystemInformation]::VirtualScreen; {}",actions.join(";"));
    let output=Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-WindowStyle","Hidden","-ExecutionPolicy","Bypass","-Command",&script]).output()?;
    if !output.status.success(){bail!("Không áp dụng được thao tác điều khiển")}
    Ok(())
}

fn command_script(command:&ScreenCommand)->Option<String>{
    let kind=command.kind.as_str();
    let x=command.x.unwrap_or(0).min(10000); let y=command.y.unwrap_or(0).min(10000);
    let button=command.button.as_deref().unwrap_or("left");
    let delta=command.delta.unwrap_or(0).clamp(-1200,1200);
    Some(match kind {
        "move"=>format!("[System.Windows.Forms.Cursor]::Position=New-Object System.Drawing.Point(($r.X+[int]($r.Width*{x}/10000)),($r.Y+[int]($r.Height*{y}/10000)))"),
        "click"=>{let(down,up)=if button=="right"{(8,16)}else{(2,4)};format!("[THCSKLInput]::mouse_event({down},0,0,0,[UIntPtr]::Zero);[THCSKLInput]::mouse_event({up},0,0,0,[UIntPtr]::Zero)")},
        "scroll"=>format!("[THCSKLInput]::mouse_event(2048,0,0,{delta},[UIntPtr]::Zero)"),
        "key"=>{let key=match command.key.as_deref()? {"ENTER"=>"{ENTER}","ESC"=>"{ESC}","TAB"=>"{TAB}","SPACE"=>" ","UP"=>"{UP}","DOWN"=>"{DOWN}","LEFT"=>"{LEFT}","RIGHT"=>"{RIGHT}","BACKSPACE"=>"{BACKSPACE}",_=>return None};format!("[System.Windows.Forms.SendKeys]::SendWait('{key}')")},
        _=>return None,
    })
}

