# School App Control

Nền tảng quản lý phòng máy trường học. Dự án gồm API Axum/SQLite, giao diện React/TypeScript, Windows Agent và Screen Client để quản lý máy/phòng, kiểm kê phần mềm, chia sẻ màn hình được học sinh chấp thuận, điều khiển chuột/phím giới hạn, yêu cầu cho phép ứng dụng, quy tắc và cảnh báo.

## Trạng thái

Dashboard, quản lý máy/phòng, đăng nhập và phân quyền đã hoạt động. Trang **Chuẩn bị tiết học** lọc theo phòng và ứng dụng để cho biết máy sẵn sàng, thiếu ứng dụng, offline hoặc cần đồng bộ inventory. Agent gửi heartbeat, phần cứng, inventory ứng dụng Windows và yêu cầu cách ly EXE/MSI. Screen Client chạy dưới người dùng đang đăng nhập, yêu cầu xác nhận xem/điều khiển và gửi ảnh JPEG khoảng một khung hình/giây; lệnh điều khiển bị giới hạn. Giáo viên xem thumbnail theo phòng và chỉ có thể điều khiển phiên được học sinh chấp thuận. Quản trị viên quản lý allowlist/blocklist và cảnh báo. File chỉ được cho phép sau khi Defender báo sạch. Mật khẩu được băm PBKDF2-HMAC-SHA256; session có hạn 12 giờ. Database mới không chứa số liệu máy/phòng giả.

Agent kiểm kê phần mềm khi khởi động và báo game phát hiện được để quản trị viên xem lại. Agent theo dõi thư mục Downloads, cách ly bộ cài và tự từ chối tệp khớp danh mục game. AppLocker chặn chạy các tệp khớp quy tắc khi chế độ thực thi được bật. Game portable, tệp đổi tên và game ngoài danh mục có thể cần kiểm tra riêng. Xem [hướng dẫn Windows Agent và máy chủ](deploy/windows/README.md).

## Yêu cầu

- Rust stable (edition 2024; rustc 1.85 trở lên) và Cargo
- Node.js 20+ / npm
- MSVC Build Tools với C++ workload để build Windows

## Kiến trúc Web + App + Backend online

- **Web** (máy giáo viên): giao diện React gọi backend qua `VITE_API_BASE_URL` (xem `.env.example`). Khi biến này được đặt, màn hình đăng nhập dùng sẵn URL đó; nút dò LAN chỉ còn là dự phòng trong bản desktop Tauri.
- **App** (máy học sinh): `sac-agent.exe` và `sac-screen-client.exe` đọc `api_base` từ `agent.json` / `screen.json`; đặt biến môi trường `SAC_API_BASE` để trỏ tạm sang backend khác khi test liên thông. URL trên Internet bắt buộc HTTPS.
- **Backend**: `sac-server` (Axum + SQLite, local/LAN) hoặc `workers/` (Cloudflare Workers + D1, dùng chung `migrations/`). Hợp đồng API dùng chung cho cả hai nằm ở [docs/API_CONTRACT.md](docs/API_CONTRACT.md); hướng dẫn triển khai Worker ở [workers/README.md](workers/README.md).

Bản Web triển khai online (Cloudflare Pages + Workers, cho máy giáo viên mở bằng trình duyệt): xem [docs/DEPLOY_WEB.md](docs/DEPLOY_WEB.md). Tóm tắt: `cd workers` → `wrangler d1 create sac-db` → migrate + `set-password` → `npm run deploy`; rồi ở gốc repo điền `VITE_API_BASE_URL` vào `.env` và chạy `npm run deploy:web` (hoặc đẩy `main` để GitHub Actions tự deploy).

## Chạy trong môi trường phát triển

Terminal 1, từ thư mục gốc:

```powershell
cargo run -p sac-server
```

API mặc định lắng nghe `127.0.0.1:8787`; SQLite tự khởi tạo tại `data/sac.db` và migration chạy khi server khởi động. Có thể đặt `SAC_LISTEN` và `SAC_DATABASE_URL` để thay đổi cấu hình. Bản cài Windows dành cho mạng trường có thể lắng nghe trên IP riêng trong LAN, còn kết nối qua Internet cần HTTPS reverse proxy và xác thực.

Terminal 2:

```powershell
npm install
npm run dev
```

Mở URL Vite hiển thị trong terminal. Màn hình đăng nhập mặc định gọi API ở `127.0.0.1:8787`, hoặc URL trong `.env` (`VITE_API_BASE_URL`). Bản desktop phát triển chạy bằng `npm run tauri dev`; tạo EXE trực tiếp bằng `npm run tauri build -- --no-bundle` (cần WebView2 và MSVC).

Backend Cloudflare Workers + D1 (thay cho `sac-server` khi cần chạy online):

```powershell
cd workers
npm install
npm run db:migrate:local
npm run set-password -- --username thcskl --password "<mật khẩu ≥ 12 ký tự>" --local
npm run dev
```

Xem [workers/README.md](workers/README.md) để triển khai lên Cloudflare và chạy `npm run smoke` kiểm tra toàn bộ hợp đồng API.

## API

Hợp đồng đầy đủ (mã lỗi, phân quyền, payload, khác biệt giữa hai backend): [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

- `GET /api/health` — kiểm tra API
- `POST /api/auth/login` — đăng nhập, trả session token
- `POST /api/auth/register` — tự tạo tài khoản Giáo viên; tên đăng nhập 3–32 ký tự, mật khẩu 12–128 ký tự
- `GET /api/auth/me` — thông tin tài khoản của session
- `POST /api/auth/logout` — thu hồi session
- `GET /api/dashboard` — tổng hợp số liệu từ SQLite
- `GET /api/computers` — danh sách máy
- `GET /api/computers/{id}` — chi tiết máy
- `POST /api/computers` — thêm máy (`hostname` bắt buộc; `room` phải là phòng đã tạo)
- `PUT /api/computers/{id}/room` — phân phòng hoặc bỏ phân phòng (`{"room":null}`)
- `DELETE /api/computers/{id}` — xóa đăng ký máy
- `GET /api/rooms` — danh sách phòng cùng số máy
- `POST /api/rooms` — tạo phòng (`{"name":"Phòng Tin học 1"}`)
- `DELETE /api/rooms/{id}` — xóa phòng và đưa máy trong phòng về trạng thái chưa phân phòng
- `POST /api/computers/{id}/device-code` — quản trị viên cấp mã máy trạm dùng cho đăng nhập học sinh và cài đặt
- `POST /api/devices/setup` — quản trị viên nhập mã máy trạm để cấp thông tin kết nối cho Agent và Screen Client
- `POST /api/devices/enroll` — đăng ký máy bằng mã phòng và nhận mã máy trạm
- `POST /api/rooms/{id}/join-code` — Admin cấp lại mã tham gia phòng
- `POST /api/student/login` — kiểm tra mã học sinh cho kênh cảnh báo riêng của máy
- `GET /api/download-requests` — danh sách file cách ly và kết quả quét (đăng nhập)
- `POST /api/download-requests/{id}/decision` — Admin duyệt hoặc từ chối file
- `GET /api/applications` — inventory phần mềm đã cài từ các máy đang quản lý
- `GET, POST /api/application-requests` — xem yêu cầu và gửi yêu cầu cho phép ứng dụng
- `POST /api/application-requests/{id}/decision` — Admin duyệt/từ chối; duyệt tạo quy tắc allow theo phạm vi
- `GET, POST /api/application-policies` — xem/tạo quy tắc chính sách
- `PUT, DELETE /api/application-policies/{id}` — sửa/xóa quy tắc (Admin)
- `GET /api/device-events` — sự kiện/nhật ký thiết bị (đăng nhập)
- `POST /api/device-events/{id}/acknowledge` — Admin đánh dấu cảnh báo đã xử lý
- `/api/agent/*` — heartbeat, inventory ứng dụng, chính sách theo máy, báo file/sự kiện, nhận quyết định; dùng token riêng của máy

Máy chủ cài Windows lắng nghe API trên TCP 8787 và trả lời gói khám phá LAN trên UDP 8788. Giao diện desktop chỉ nhận HTTP đến IP riêng trong LAN trường hoặc HTTPS cho máy chủ từ xa.

Migration đầu tiên tạo tài khoản quản trị mặc định theo thông tin đã cấu hình cho sản phẩm. Tài khoản đăng ký từ màn hình tạo tài khoản luôn có quyền Giáo viên; quyền ghi được kiểm tra tại server, không chỉ ẩn nút trong giao diện.

Đăng nhập lần đầu bằng tài khoản quản trị đã cấp. Người dùng khác chọn **Tạo tài khoản** trên màn hình đăng nhập; tài khoản mới có quyền xem, còn thao tác thêm/xóa/chuyển phòng chỉ dành cho Admin.

Ví dụ:

```powershell
$securePassword = Read-Host 'Mật khẩu quản trị' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  $session = Invoke-RestMethod http://127.0.0.1:8787/api/auth/login -Method Post -ContentType 'application/json' -Body (@{ username = 'thcskl'; password = $password } | ConvertTo-Json)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  Remove-Variable password -ErrorAction SilentlyContinue
}
$headers = @{ Authorization = "Bearer $($session.token)" }
$room = Invoke-RestMethod http://127.0.0.1:8787/api/rooms -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"Phòng Tin học 1"}'
Invoke-RestMethod http://127.0.0.1:8787/api/computers -Method Post -Headers $headers -ContentType 'application/json' -Body ('{"hostname":"PC-PM1-01","room":"' + $room.name + '","ip_address":"192.168.1.101"}')
```

## Cấu trúc

- `crates/core` — kiểu dữ liệu dùng chung
- `crates/database` — kết nối SQLite và truy vấn
- `crates/server` — HTTP API
- `apps/admin-desktop/src-tauri` — vỏ desktop Tauri 2 cho admin panel
- `migrations` — schema SQLite
- `frontend` — giao diện React, dashboard và API client

## Giới hạn chính sách Windows

Chế độ audit/warn/block cho các quy tắc tùy chỉnh vẫn phát hiện ứng dụng đã cài và gửi cảnh báo. Danh mục game tích hợp được áp dụng riêng bằng AppLocker; file tải xuống có tên khớp sẽ bị tự từ chối. Rule mặc định là theo tên file, nên file bị đổi tên hoặc game chưa có trong danh mục có thể lọt. Xem [hướng dẫn Windows Agent và máy chủ](deploy/windows/README.md).
