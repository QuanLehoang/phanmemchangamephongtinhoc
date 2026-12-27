# Backend Cloudflare Workers + D1

Hiện thực `docs/API_CONTRACT.md` bằng Cloudflare Workers (TypeScript thuần, không framework) và D1, dùng chung thư mục `migrations/` với `sac-server`.

## Yêu cầu

- Node.js 20+
- Tài khoản Cloudflare (gói Free đủ dùng cho ~20 máy) và đã `wrangler login`

## Cài đặt & chạy thử local

```powershell
cd workers
npm install
npm run db:migrate:local          # áp 12 migration vào D1 local (.wrangler/state)
npm run set-password -- --username thcskl --password "<mật khẩu ≥ 12 ký tự>" --local
npm run dev                       # http://127.0.0.1:8787
```

Terminal khác, kiểm tra toàn bộ contract (auth, agent, screen client, học sinh, chính sách):

```powershell
$env:SAC_ADMIN_PASSWORD = "<mật khẩu vừa đặt>"
npm run smoke                     # 57 bước, mặc định chạy với http://127.0.0.1:8787
```

Chạy Web trỏ vào Worker local:

```powershell
cd ..
$env:VITE_API_BASE_URL = "http://127.0.0.1:8787"
npm run dev
```

## Triển khai lên Cloudflare

```powershell
cd workers
npx wrangler login
npx wrangler d1 create sac-db
```

Sao chép `database_id` in ra vào `wrangler.jsonc` (thay `00000000-0000-0000-0000-000000000000`). Sau đó:

```powershell
npm run db:migrate:remote
npm run set-password -- --username thcskl --password "<mật khẩu admin>" --remote
npm run deploy
```

`wrangler deploy` in ra URL dạng `https://school-app-control-api.<tài-khoản>.workers.dev`. Dùng URL đó cho:

- Web: `VITE_API_BASE_URL` (xem `.env.example` ở thư mục gốc).
- App Rust: `api_base` trong `agent.json` / `screen.json` (cài bằng `install-agent.ps1 -ApiBase <URL>`, hoặc tạm thời `SAC_API_BASE=<URL>`).

Cấu hình khác trong `wrangler.jsonc`:

- `vars.CORS_ORIGINS`: `*` (mặc định, dùng Bearer token nên an toàn) hoặc danh sách origin cách nhau dấu phẩy, ví dụ `https://phongmay-tin.example.pages.dev`.
- `dev.port`: cổng `wrangler dev` (mặc định 8787, trùng `sac-server` — chỉ chạy một trong hai).

## Mật khẩu & PBKDF2

WebCrypto trong Workers giới hạn PBKDF2 tối đa **100.000 vòng**. Vì vậy:

- Tài khoản đăng ký mới trên Worker được băm 100.000 vòng (`pbkdf2-sha256$100000$…`); `sac-server` chấp nhận dải 100.000–1.000.000 nên vẫn xác thực được.
- Tài khoản đã có hash 600.000 vòng (ví dụ admin khởi tạo từ `0003_auth.sql`, hoặc DB chuyển từ `sac-server`) không đăng nhập được trên Worker cho đến khi đặt lại mật khẩu bằng `npm run set-password -- --username <user> --password "<mật khẩu>" --local|--remote`. Script dùng `node:crypto` (không giới hạn 100.000 vòng) và ghi thẳng vào D1.

## Giới hạn hiện tại

- Khung màn hình lưu trong bảng `screen_frames` (D1), mỗi máy giữ khung mới nhất ≤ 15 giây, kích thước tối đa 750 KB. Nếu sau này cần stream mượt hơn, chuyển phần này sang Durable Object / KV.
- Không có UDP discovery 8788 (chỉ dùng cho LAN nội bộ).
- Gói Workers Free giới hạn 10 ms CPU/request; các thao tác chính (PBKDF2 100.000 vòng, batch SQL) chạy trong ngưỡng này ở local; nếu gặp lỗi CPU trên production, bật Workers Paid hoặc chuyển gói.
