use reqwest::blocking::Client;
use reqwest::{Method, Url, redirect::Policy};
use std::{io::Read, sync::OnceLock, time::Duration};
use tauri::ipc::Response;

const SCHOOL_ORIGIN: &str = include_str!("../../../../frontend/school-api-origin.txt");
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
static CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();

fn api_url(path: &str) -> Result<Url, String> {
    if !path.starts_with("/api/") || path.contains(['\\', '?', '#']) {
        return Err("Đường dẫn API không hợp lệ.".into());
    }
    let origin = SCHOOL_ORIGIN.trim();
    let url = Url::parse(&format!("{origin}{path}"))
        .map_err(|_| "Đường dẫn API không hợp lệ.")?;
    if url.path() != path || !url.path().starts_with("/api/") {
        return Err("Đường dẫn API không hợp lệ.".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn request_school_api(
    path: String,
    method: String,
    token: Option<String>,
    body: Option<String>,
) -> Result<Response, String> {
    let url = api_url(&path)?;
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "DELETE" => Method::DELETE,
        _ => return Err("Phương thức API không hợp lệ.".into()),
    };
    if body.as_ref().is_some_and(|body| body.len() > 800 * 1024) {
        return Err("Dữ liệu gửi đến API vượt quá giới hạn.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let client = CLIENT.get_or_init(|| {
            Client::builder()
                .https_only(true)
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .build()
        }).as_ref().map_err(|_| "Không khởi tạo được kết nối HTTPS.")?;
        let mut request = client.request(method, url);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.header(reqwest::header::CONTENT_TYPE, "application/json").body(body);
        }
        let response = request.send().map_err(|_| "Không kết nối được đến API trung tâm.")?;
        let status = response.status();
        if status.is_redirection() {
            return Err("Máy chủ trả về chuyển hướng ngoài cấu hình.".into());
        }
        // The first two bytes carry the HTTP status, followed by the response body.
        let mut bytes = status.as_u16().to_be_bytes().to_vec();
        response.take(MAX_RESPONSE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Không đọc được dữ liệu từ API trung tâm.")?;
        if (bytes.len() - 2) as u64 > MAX_RESPONSE_BYTES {
            return Err("Dữ liệu trả về từ API vượt quá giới hạn.".into());
        }
        Ok(Response::new(bytes))
    }).await.map_err(|_| "Không hoàn tất được yêu cầu API.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn school_transport_accepts_api_paths_only() {
        let url = api_url("/api/screens/workstation/frame").unwrap();
        assert_eq!(url.origin().ascii_serialization(), SCHOOL_ORIGIN.trim());
        for path in ["//example.com/api/health", "/api/../", "/api/%2e%2e/", "/api/health#fragment"] {
            assert!(api_url(path).is_err(), "{path}");
        }
    }
}
