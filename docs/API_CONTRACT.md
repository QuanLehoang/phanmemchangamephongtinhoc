# API Contract — School App Control (Web ↔ App ↔ Backend)

Tài liệu này là hợp đồng giao tiếp chung giữa:

| Thành phần | Vai trò | Nơi cấu hình địa chỉ backend |
| --- | --- | --- |
| **Web** (máy giáo viên — Huy) | Gọi API bằng session của giáo viên/quản trị, hiển thị màn hình | `VITE_API_BASE_URL` (mặc định), hoặc nhập trên màn hình đăng nhập (`localStorage['sac.server.base']`) |
| **App** (máy học sinh — Quân): `sac-agent.exe` + `sac-screen-client.exe` | Gửi heartbeat, inventory, file cách ly, nhận chính sách/quyết định, gửi ảnh màn hình, nhận lệnh điều khiển | `api_base` trong `C:\ProgramData\THCSKL\Agent\agent.json` và `...\ScreenClient\screen.json`; có thể ghi đè tạm bằng biến môi trường `SAC_API_BASE` |
| **Backend** | Hiện thực đúng contract này | `sac-server` (Axum + SQLite) hoặc `workers/` (Cloudflare Workers + D1) |

Hai backend dùng chung `migrations/*.sql` và dùng chung quy tắc xác thực, mã lỗi, định dạng JSON. Test liên thông không cần dùng chung tài khoản cloud: chỉ Web và App cùng trỏ `api_base` về một backend.

## 1. Quy ước chung

- **Base URL**: origin không có dấu `/` cuối, ví dụ `https://school-app-control-api.<tài-khoản>.workers.dev` hoặc `http://192.168.1.20:8787` (LAN).
- **HTTPS bắt buộc** cho backend trên Internet. HTTP chỉ được chấp nhận với `localhost`, `127.0.0.1` hoặc IPv4 LAN riêng (`10/8`, `172.16–31`, `192.168/16`). Quy tắc này được kiểm tra đồng thời ở Web (`frontend/api.ts`, `App.tsx`), App Rust (`crates/agent/src/lib.rs::api_base_allowed`), `install-agent.ps1` và desktop Tauri.
- **Định dạng**: JSON UTF-8 cho mọi request/response, trừ ảnh JPEG của màn hình (`Content-Type: image/jpeg`).
- **Giới hạn body**: tối đa 800 KB/request. Khung màn hình JPEG: 4 byte – 750.000 byte, bắt đầu bằng `FF D8`.
- **Xác thực**: header `Authorization: Bearer <token>`; mỗi nhóm endpoint có loại token riêng (xem §2).
- **Lỗi**: `{ "error": "<thông báo tiếng Việt>" }` với mã HTTP:
  - `400` dữ liệu không hợp lệ, `401` thiếu/sai token hoặc phiên hết hạn, `403` không đủ quyền, `404` không tìm thấy, `409` xung đột/trạng thái đã xử lý, `413` body quá lớn, `500` lỗi máy chủ.
- **Thời gian**: chuỗi ISO-8601 UTC (`2026-12-27T10:00:00.000Z`). Backend chấp nhận cả chuỗi `YYYY-MM-DD HH:MM:SS` của SQLite khi đọc.
- **Mã máy trạm / token**: 64 ký tự hex. Session giáo viên: 12 giờ (hoặc 30 ngày khi `remember: true`).

## 2. Các loại token

| Token | Ai giữ | Cách cấp | Dùng cho |
| --- | --- | --- | --- |
| `token` (session) | Web sau khi đăng nhập | `POST /api/auth/login` hoặc `/api/auth/register` | `/api/*` trừ nhóm agent/screen-client/student |
| `agent_token` | `sac-agent.exe` (`agent.json`) | `POST /api/devices/setup`, `/api/enroll`, `/api/computers/{id}/agent-token` (Admin) | `/api/agent/*` |
| `screen_token` | `sac-screen-client.exe` (`screen.json`) | như trên | `/api/screen-client/*` |
| `student_token` / `device_code` | Học sinh hoặc bộ cài | `POST /api/computers/{id}/device-code`, `/api/computers/{id}/student-token`, `/api/devices/enroll` | `POST /api/student/login`, `/api/student/*` |

Phân quyền session: `admin` và `teacher` đều gọi được các API "quản lý" (tạo máy/phòng, duyệt file, chính sách…); các thao tác cấp phát token thiết bị (`devices/setup`, `enroll`, `computers/{id}/agent-token`) chỉ dành cho `admin`. Tài khoản tự đăng ký luôn là `teacher`.

## 3. Endpoint công khai

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/api/health` | → `200 { "status": "ok", "service": "school-app-control" }` |
| POST | `/api/auth/login` | `{ username, password, remember? }` → `200 { token, user: { id, username, role } }` |
| POST | `/api/auth/register` | `{ username, password }` (username 3–32 ký tự `[A-Za-z0-9._-]`, password 12–128) → `201 { token, user }` role `teacher` |
| POST | `/api/student/login` | `{ student_token }` → `200 { id: computer_id, hostname }` |

## 4. Quản lý phòng / máy (session giáo viên)

| Method | Path | Ghi chú |
| --- | --- | --- |
| GET | `/api/auth/me` | → `AuthUser` |
| POST | `/api/auth/logout` | → `204`, thu hồi session |
| GET | `/api/dashboard` | `DashboardSummary`: tổng số máy, online/offline, ứng dụng, yêu cầu chờ duyệt, cảnh báo, vi phạm, 8 hoạt động gần nhất. Agent quá 2 phút không heartbeat → tự chuyển `offline` + ghi cảnh báo `agent_disconnected` |
| GET | `/api/computers` | `Computer[]` sắp xếp theo `hostname` |
| POST | `/api/computers` | `{ hostname, room?, ip_address?, windows_user?, operating_system?, cpu?, memory_gb?, disk_gb? }` → `201 Computer` (`room` phải là tên phòng đã có) |
| GET | `/api/computers/{id}` | `Computer` |
| DELETE | `/api/computers/{id}` | `204` (xóa cascade token, sự kiện, phiên màn hình…) |
| PUT | `/api/computers/{id}/room` | `{ room: string \| null }` → `Computer` |
| GET | `/api/rooms` | `Room[]`: `{ id, name, computer_count, join_code: null }` |
| POST | `/api/rooms` | `{ name }` → `201 Room` kèm `join_code` (10 chữ số) |
| DELETE | `/api/rooms/{id}` | `204`, máy trong phòng về `room = null` |
| POST | `/api/rooms/{id}/join-code` | → `{ join_code }` (mã mới) |
| POST | `/api/computers/{id}/device-code` | → `{ device_code }` (Admin/Teacher, `Cache-Control: no-store`) |
| POST | `/api/computers/{id}/student-token` | → `{ student_token }` |
| POST | `/api/computers/{id}/agent-token` | → `{ token, screen_token }` (Admin) |
| POST | `/api/devices/setup` | `{ device_code, hostname }` → `{ agent_token, screen_token }` (Admin, `no-store`) |
| POST | `/api/devices/enroll` | `{ room_code, hostname }` → `201 { computer_id, hostname, room, device_code }` (theo mã phòng 10 số) |
| POST | `/api/enroll` | `{ room_code, hostname }` → `201 { computer_id, hostname, room, device_code, agent_token, screen_token, student_token }` (Admin; tương thích bản cài LAN cũ) |

Kiểu `Computer`: `{ id, hostname, ip_address, windows_user, operating_system, cpu, memory_gb, disk_gb, room, status: "online"|"offline", last_seen, last_inventory_at, policy_status: "compliant"|"violation"|"not_assigned" }`.

### 4b. Lệnh từ xa & thư mục (remote tasks)

Giáo viên/Admin tạo task; Agent kéo task đang chờ (`GET /api/agent/tasks`), thực thi rồi báo kết quả (`POST /api/agent/tasks/{id}/result`). Mọi task ghi `activity_log`.

| Actor | Method | Path | Ghi chú |
|---|---|---|---|
| Giáo viên/Admin | POST | `/api/computers/{id}/tasks` | `{ kind: "command"\|"list_dir", payload: { command } \| { path } }` → `201 RemoteTask` (tối đa 10 task chờ/máy) |
| Giáo viên/Admin | GET | `/api/computers/{id}/tasks?limit=50` | Danh sách task + kết quả (mới nhất trước) |
| Giáo viên/Admin | DELETE | `/api/computers/{id}/tasks/{task_id}` | `204` — chỉ hủy task `pending` |
| Agent | GET | `/api/agent/tasks` | Tối đa 5 task `pending` của máy mình (chuyển `running`) |
| Agent | POST | `/api/agent/tasks/{id}/result` | `{ status: "done"\|"failed"\|"denied", result, exit_code }` → `204` |

Kiểu `RemoteTask`: `{ id, computer_id, kind, payload, status, result, exit_code, created_by, created_at, completed_at }`. `kind="command"` chạy PowerShell (stdout/stderr ≤ 20.000 ký tự); `kind="list_dir"` trả `{ path, entries: [{ name, is_dir, size_bytes }] }` (tối đa 500 mục, thư mục xếp trước).

### 4c. Khớp game theo bằng chứng (blocklist v2)

Danh mục `game-blocklist.json` v2 bổ sung `sha256`, `paths` (glob), `signers` (chữ ký số), `process_names`. Thứ tự khớp mạnh → yếu: **hash → chữ ký + tên → đường dẫn → tên tiến trình → tên cài đặt → tên file**.

- Bằng chứng mạnh (`hash`, `signer`, `path`, `process`) hoặc file cài đặt (`installer_name`) → **tự động từ chối** khi tải về.
- Chỉ khớp tên file thực thi (`name`) → giữ `pending` + cảnh báo `game_file_suspected`, **không tự xóa** — tránh báo nhầm khi đang chơi game (lỗi test Roblox trước đây). Admin vẫn duyệt tay được nếu là báo nhầm.

## 5. Giám sát màn hình & điều khiển từ xa

| Actor | Method | Path | Ghi chú |
| --- | --- | --- | --- |
| Giáo viên | GET | `/api/screens/sessions` | Phiên `pending`/`active` còn hạn của chính mình |
| Giáo viên | POST | `/api/screens/sessions` | `{ computer_id, mode: "view"\|"control" }` → `201 ScreenSession` (`pending`, hạn 30 phút). Mỗi máy chỉ 1 phiên sống; phiên của giáo viên khác đang chiếm → `409` |
| Giáo viên | DELETE | `/api/screens/sessions/{id}` | `204` kết thúc phiên + xóa lệnh chờ |
| Giáo viên | GET | `/api/screens/{computer_id}/frame` | `200 image/jpeg` là khung mới nhất (≤ 10 giây) của phiên `active` do mình sở hữu |
| Giáo viên | POST | `/api/screens/sessions/{id}/control` | `{ kind: "move"\|"click"\|"key"\|"scroll", x?, y?, button?, key?, delta? }` → `202 { id }`; chỉ khi phiên `control` đang `active` |
| Screen Client | GET | `/api/screen-client/sessions` | Phiên `pending`/`active` của máy mình |
| Screen Client | POST | `/api/screen-client/decision` | `{ session_id, accepted }` → `204` (`active` hoặc `denied`) |
| Screen Client | POST | `/api/screen-client/{session_id}/frame` | Body JPEG → `204`; lưu khung mới nhất |
| Screen Client | GET | `/api/screen-client/{session_id}/commands` | → `[{ id, command }]` (tối đa 50 lệnh chưa giao); lệnh được đánh dấu đã giao ngay khi trả về |

Ràng buộc lệnh điều khiển: `move` cần `x,y ∈ [0,10000]`; `click` cần `button ∈ {left,right}`; `key ∈ {ENTER,ESC,TAB,SPACE,UP,DOWN,LEFT,RIGHT,BACKSPACE,CTRL,ALT,SHIFT}`; `scroll` cần `|delta| ≤ 1200`.

`ScreenSession`: `{ id, computer_id, hostname, room, teacher, mode, status: "pending"|"active"|"denied"|"ended", created_at, expires_at }`.

## 6. Windows Agent (`agent_token`)

| Method | Path | Body / Response |
| --- | --- | --- |
| POST | `/api/agent/heartbeat` | `{ hostname, windows_user?, operating_system?, ip_address?, cpu?, memory_gb?, disk_gb? }` → `204`. `hostname` phải khớp máy đã đăng ký (không phân biệt hoa thường). Máy chuyển `online`, ghi `last_seen`; thay đổi cấu hình → sự kiện `inventory_changed`; từ offline → online → `agent_reconnected` |
| POST | `/api/agent/applications` | `{ apps: [{ name, version?, publisher? }] }` (≤ 3000) → `204`. Đồng bộ inventory, gắn cờ game (`installed_game_detected`), cập nhật `policy_status` |
| GET | `/api/agent/policies` | → `AgentApplicationPolicy[]` đang bật, áp cho máy (school/room/computer) |
| POST | `/api/agent/events` | `{ event_type, severity: "info"\|"warning"\|"critical", summary, details?, dedupe_key? }` → `204` (trùng `dedupe_key` bị bỏ qua) |
| POST | `/api/agent/downloads` | Báo file `.exe`/`.msi` đã cách ly (xem bên dưới) → `204`. File khớp danh mục game bị tự động `rejected` |
| GET | `/api/agent/decisions` | → `[{ id, decision: "approved"\|"rejected", quarantine_path, original_path, sha256 }]` chưa được Agent xác nhận |
| POST | `/api/agent/decision-ack` | `{ id, applied }` → `204` (`applied: false` hoặc id sai → `409`) |

`AgentDownloadReport`: `{ id, file_name, original_path, quarantine_path, size_bytes, sha256, detected_at, scan_status: "clean"|"threat"|"unavailable"|"error", scan_detail? }`.

## 7. File tải xuống, ứng dụng & chính sách (session giáo viên)

| Method | Path | Ghi chú |
| --- | --- | --- |
| GET | `/api/download-requests` | File cách ly + kết quả quét (300 gần nhất, `pending` trước) |
| POST | `/api/download-requests/{id}/decision` | `{ decision: "approved"\|"rejected" }` → `204`. Chỉ duyệt được file `scan_status = "clean"`, không thuộc danh mục game, không khớp chính sách chặn SHA-256 |
| GET | `/api/applications` | Inventory phần mềm đã cài của các máy (10000 dòng đầu) |
| GET | `/api/detected-games` | Ứng dụng được phân loại là game/launcher |
| GET/POST | `/api/application-requests` | Xem/gửi yêu cầu cho phép ứng dụng: `{ name, version?, publisher?, reason, scope_type: "school"\|"room"\|"computer", scope_value? }` → `201`. Ứng dụng trong danh mục game chặn bị từ chối `400` |
| POST | `/api/application-requests/{id}/decision` | `{ decision, review_note? }` → `204`; duyệt tạo quy tắc `allow`/`audit` cùng phạm vi |
| GET/POST | `/api/application-policies` | `{ name, app_name?, app_version?, publisher?, sha256?, effect: "allow"\|"block", mode: "audit"\|"warn"\|"block", scope_type, scope_value?, enabled, reason? }` → `201`. Cần ít nhất một trong `app_name`/`publisher`/`sha256` |
| PUT/DELETE | `/api/application-policies/{id}` | Quy tắc `builtin-game-*` (danh mục game mặc định) được bảo vệ: sửa/xóa → `400` |
| GET | `/api/device-events` | Nhật ký/cảnh báo thiết bị (500 gần nhất) |
| POST | `/api/device-events/{id}/acknowledge` | → `204`; đã xử lý → `409` |

Danh mục game chặn mặc định nằm ở `deploy/windows/game-blocklist.json`, được cả `sac-server` (nhúng lúc build) và Worker (`workers/src/games.ts`) đọc và seed thành quy tắc `builtin-game-<game>-<nn>`.

## 8. Kênh học sinh (`student_token`)

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/student/me` | `{ id, hostname }` |
| GET | `/api/student/game-alerts` | `DeviceEvent[]` lọc `game_file_auto_blocked`, `installed_game_detected` |

## 9. Khác biệt giữa hai backend (không đổi contract)

| Chủ đề | `sac-server` (Axum + SQLite) | Cloudflare Workers + D1 (`workers/`) |
| --- | --- | --- |
| Khung màn hình | Cache trong bộ nhớ tiến trình | Bảng `screen_frames` (migration `0012`) |
| Seed danh mục game | Lúc khởi động server | Lazy, một lần mỗi isolate (bảng `application_control_seeds`) |
| PBKDF2 khi tạo/đổi mật khẩu | 600.000 vòng | 100.000 vòng (WebCrypto của Workers giới hạn 100.000). Cả hai chấp nhận dải 100.000–1.000.000 khi xác thực |
| Mật khẩu 600.000 vòng đã có trong DB | Xác thực bình thường | Không xác thực được → đặt lại bằng `workers/scripts/set-password.mjs` |
| Khám phá LAN (UDP 8788) | Có | Không (Internet); Web chỉ hiện nút dò LAN khi chạy bản desktop Tauri |

## 10. Quy trình test liên thông Web ↔ App

1. Chạy backend: `cd workers && npm run db:migrate:local && npm run dev` (hoặc `cargo run -p sac-server`).
2. Đặt lại mật khẩu admin trên backend: `cd workers && npm run set-password -- --username thcskl --password "<mật khẩu ≥ 12 ký tự>" --local` (với `sac-server` dùng tài khoản admin sẵn có).
3. Chạy kiểm tra contract: `SAC_ADMIN_PASSWORD="<mật khẩu>" npm run smoke` (57 bước, gồm cả agent, screen client, học sinh).
4. Web: `VITE_API_BASE_URL=http://127.0.0.1:8787 npm run dev` (hoặc copy `.env.example` → `.env`) và đăng nhập admin.
5. App Rust: giữ nguyên `agent.json`/`screen.json`, có thể trỏ tạm sang backend chung bằng `set SAC_API_BASE=http://127.0.0.1:8787` (PowerShell: `$env:SAC_API_BASE="..."`) trước khi chạy `sac-agent.exe` / `sac-screen-client.exe`, hoặc cài lại bằng `install-agent.ps1 -ApiBase <URL backend>`.
