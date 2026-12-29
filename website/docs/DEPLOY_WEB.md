# Triển khai bản Web (Cloudflare Pages) + Backend online (Workers + D1)

Kiến trúc chốt: **1 Web** (máy giáo viên, mở bằng trình duyệt, không cài đặt) + **1 App** (máy học sinh, chạy ngầm Windows) + **Backend trung gian online**. Web và App cùng trỏ vào một URL backend qua hợp đồng `docs/API_CONTRACT.md`.

```
Trình duyệt giáo viên ──HTTPS──▶ school-app-control-web.pages.dev   (Cloudflare Pages, tĩnh)
                                      │
                                      │ fetch /api/*  (VITE_API_BASE_URL)
                                      ▼
                              school-app-control-api.<bạn>.workers.dev  (Cloudflare Workers + D1)
                                      ▲
                                      │ HTTPS (bắt buộc với URL Internet)
App học sinh (sac-agent + sac-screen) ─┘
```

Web là bundle tĩnh ~260 KB JS (gzip ~74 KB), không tốn RAM máy giáo viên. Luồng xem/chia sẻ màn hình **chỉ tải khung hình khi giáo viên bấm vào một máy cụ thể** — thumbnail trên tường lớp chỉ hiển thị trạng thái, không poll ảnh.

---

## 0. Chuẩn bị

- Node.js 20+ và npm
- Tài khoản Cloudflare (gói **Free** đủ cho ~20 máy)
- Repo đã fork/clone về máy hoặc đã kết nối GitHub Actions

## 1. Deploy backend: Cloudflare Workers + D1

```powershell
cd workers
npm install
npx wrangler login            # mở trình duyệt, đăng nhập Cloudflare
npx wrangler d1 create sac-db
```

Lệnh `d1 create` in ra `database_id` — dán vào `workers/wrangler.jsonc`, thay chuỗi `00000000-0000-0000-0000-000000000000`.

Tiếp theo áp migration, đặt mật khẩu quản trị rồi deploy:

```powershell
npm run db:migrate:remote
npm run set-password -- --username thcskl --password "<mật khẩu ≥ 12 ký tự>" --remote
npm run deploy
```

`wrangler deploy` in ra URL API, dạng:

```
https://school-app-control-api.<tài-khoản>.workers.dev
```

Gọi là `URL_API`. Kiểm tra nhanh:

```powershell
curl https://.../api/health
```

Xem thêm `workers/README.md` (giới hạn PBKDF2 100.000 vòng trên Workers, smoke test…).

## 2. Deploy web: Cloudflare Pages

### Cách nhanh (một lệnh, từ máy dev)

```powershell
cd <gốc repo>
cp .env.example .env            # Windows: copy .env.example .env
# Sửa .env: VITE_API_BASE_URL=https://school-app-control-api.<tài-khoản>.workers.dev

npm install
npm run deploy:web
```

`deploy:web` build `dist/ui` rồi `wrangler pages deploy`. Lần đầu Wrangler hỏi tên project — nhập `school-app-control-web` (khớp workflow). Kết quả là URL:

```
https://school-app-control-web.pages.dev
```

Gọi là `URL_WEB`.

### Cách bền (GitHub Actions, tự deploy khi push)

1. Vào repo GitHub → **Settings → Secrets and variables → Actions**:
   - **Secrets**: `CLOUDFLARE_API_TOKEN` (token có quyền `Account / Cloudflare Pages: Edit`, `Workers Scripts: Edit`, `D1: Edit`), `CLOUDFLARE_ACCOUNT_ID`
   - **Variables**: `VITE_API_BASE_URL` = `URL_API`
2. Push lên nhánh `main` — workflow `.github/workflows/deploy-web.yml` (web) và `deploy-api.yml` (Workers) tự chạy.

## 3. Nới CORS cho đúng domain web

Sau khi có `URL_WEB`, sửa `workers/wrangler.jsonc`:

```jsonc
"vars": { "CORS_ORIGINS": "https://school-app-control-web.pages.dev" }
```

Rồi `npm run deploy` lại (hoặc push để Actions chạy). Có thể liệt kê nhiều origin cách nhau dấu phẩy (thêm cả `http://localhost:5173` khi dev). Dùng `*` thì tạm ổn vì API đã dùng Bearer token, nhưng nên khóa lại khi lên production.

## 4. Trỏ App máy học sinh vào backend chung

Giữ nguyên app Rust của máy học sinh, chỉ đổi đích — dùng script có sẵn để cài 1 lệnh/máy:

```powershell
# bộ cài release\THCSKL-Windows trên USB, PowerShell Run as administrator
.\enroll-online.ps1 -ApiBase https://school-app-control-api.<tài-khoản>.workers.dev -RoomCode '<mã phòng 10 số>' -Username thcskl
```

Script đăng ký máy vào phòng theo mã (web → phòng máy → "Mã tham gia phòng"), nhận token rồi cài Agent + Screen Client; in mã máy trạm cho học sinh đăng nhập. Cách tay: `install-agent.ps1 -ApiBase <URL> -AgentToken <token> -ScreenToken <token>` với token từ `POST /api/devices/setup`, hoặc tạm thời `SAC_API_BASE=<URL_API>` khi test. **URL Internet bắt buộc HTTPS.**

Lưu ý: không có UDP discovery 8788 trên Internet — máy học sinh chỉ cần `api_base` (bỏ bước dò LAN).

## 5. Kiểm thử liên thông Web ↔ App (không cần chung tài khoản cloud)

1. Mở `URL_WEB` trên máy giáo viên → đăng nhập tài khoản admin đã `set-password`.
2. Tạo phòng → cấp mã máy (`POST /api/devices/setup` hoặc giao diện) → trên máy học sinh chạy enroll với mã phòng.
3. Vào **Màn hình lớp học** → bấm **Yêu cầu xem** một máy → máy học sinh hiện hộp xác nhận → đồng ý → thumbnail và cửa sổ xem tải ảnh JPEG ~1 khung hình/giây.
4. Chạy `workers` → `npm run smoke` với `SAC_API_BASE` trỏ `URL_API` để soát 57 bước hợp đồng API.

## 6. Checklist khi lên production

- [ ] `VITE_API_BASE_URL` đã bake vào lúc **build** (Pages là tĩnh, không đọc `.env` lúc chạy)
- [ ] `wrangler.jsonc` đã có `database_id` thật của D1
- [ ] `CORS_ORIGINS` đã là `URL_WEB` (không còn `*`)
- [ ] Mật khẩu admin ≥ 12 ký tự, đã đặt bằng `set-password --remote` (hash Workers là PBKDF2 100.000 vòng)
- [ ] App máy học sinh trỏ `api_base` = `URL_API` (HTTPS)
- [ ] Tắt hoặc giới hạn `screens`/`frames` nếu không dùng chia sẻ màn hình (tiết kiệm quota D1)

## Gỡ lỗi thường gặp

| Triệu chứng | Nguyên nhân / cách sửa |
|---|---|
| Đăng nhập báo CORS / `Failed to fetch` | `CORS_ORIGINS` của Worker chưa khai `URL_WEB`, hoặc `VITE_API_BASE_URL` bị thiếu lúc build |
| `Chưa cấu hình địa chỉ máy chủ API` | Build web không truyền `VITE_API_BASE_URL`; hoặc đang mở bản build cũ — deploy lại |
| 401 ngay sau khi đăng nhập | Token quá hạn (12 giờ) hoặc Worker vừa deploy lại mất session trong D1 — đăng nhập lại |
| App học sinh không kết nối | `api_base` sai/thiếu HTTPS; hoặc firewall trường chặn outbound 443 |
| Lỗi CPU limit trên Workers Free | PBKDF2/batch SQL vượt 10 ms CPU — xem `workers/README.md`, cân nhắc Workers Paid hoặc `sac-server` trên VPS e2-micro |
| Ảnh màn hình trống | Học sinh chưa bấm chấp thuận; hoặc khung > 750 KB bị loại — giảm chất lượng JPEG ở Screen Client |
