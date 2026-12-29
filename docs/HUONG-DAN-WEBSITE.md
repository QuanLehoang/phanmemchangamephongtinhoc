# HƯỚNG DẪN — Gói "website" (bản web + deploy Cloudflare)

Đây là toàn bộ file đã tạo/sửa để đưa bản Web lên Cloudflare (Pages + Workers + D1)
và cài máy phòng vào backend online. Cấu trúc giữ nguyên như trong repo — chép đè
vào thư mục gốc dự án (`App_duyet_ung_dung`) là khớp vị trí.

## Cách chép vào dự án

Chép TOÀN BỘ nội dung trong folder `website/` vào GỐC `App_duyet_ung_dung`
(đè lên các file trùng tên), ví dụ trong PowerShell:

```powershell
Copy-Item -Path .\website\* -Destination .\App_duyet_ung_dung\ -Recurse -Force
```

Các file THÊM MỚI (không đụng gì của bạn):
- `.github/workflows/deploy-web.yml`   — CI tự deploy web lên Pages khi push main
- `.github/workflows/deploy-api.yml`   — CI tự deploy Workers + migration D1
- `docs/DEPLOY_WEB.md`                 — hướng dẫn deploy web/backend đầy đủ
- `deploy/windows/enroll-online.ps1`   — 1 lệnh cài Agent + Screen Client cho máy phòng
- `public/_redirects`                  — SPA fallback cho Cloudflare Pages
- `.env`                               — VITE_API_BASE_URL trỏ backend production

Các file ĐÃ SỬA (đè lên được vì bản của bạn là bản gốc GitHub; nếu bạn đã tự sửa
riêng thì chỉ cần thêm các ghi chú nhỏ trong ngoặc):
- `package.json`            — thêm script `"deploy:web"` (1 dòng)
- `workers/wrangler.jsonc`  — `database_id` D1 thật + `CORS_ORIGINS` = domain web
- `frontend/ui/ScreenSharing.tsx` — tường lớp chỉ hiện trạng thái, tải khung hình
                            khi bấm vào máy (tiết kiệm RAM máy giáo viên)
- `README.md`               — thêm đoạn link `docs/DEPLOY_WEB.md`
- `deploy/windows/README.md`— thêm mục "4b. Cài máy trạm vào backend online"

File sinh tự động (có cũng được, thiếu thì chạy `npm install` để tạo lại):
- `package-lock.json`, `workers/package-lock.json`

## Hệ thống đang chạy sẵn trên Cloudflare

| Thành phần | Giá trị |
|---|---|
| Web (máy giáo viên) | https://quanlihongmaythcskl.pages.dev |
| Backend API | https://school-app-control-api.lehoangquan19082012.workers.dev |
| Database D1 | `sac-db` (id 2e9faf53-d808-426f-91b3-4d810a271b27, region APAC) |
| Đăng nhập quản trị | `thcskl` / `thcskl33@2026` (nên đổi sau lần đăng nhập đầu) |

Đã kiểm chứng: smoke test 57/57 PASS trên API production.

## Cài máy phòng (tóm tắt)

1. `powershell -ExecutionPolicy Bypass -File .\deploy\windows\build-release.ps1`
   (máy Windows có Rust) → thư mục `release\THCSKL-Windows`
2. Web → tạo phòng → "Mã tham gia phòng" → mã 10 chữ số
3. Trên từng máy học sinh (PowerShell Run as administrator, tại thư mục bộ cài):

```powershell
powershell -ExecutionPolicy Bypass -File .\enroll-online.ps1 `
  -ApiBase 'https://school-app-control-api.lehoangquan19082012.workers.dev' `
  -RoomCode '<mã phòng>' -Username 'thcskl'
```

Chi tiết: `docs/DEPLOY_WEB.md` và `deploy/windows/README.md` (mục 4b).

## Nếu muốn CI tự deploy khi push GitHub

GitHub repo → Settings → Secrets and variables → Actions:
- Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (= 63e66aa1ea4889d7cc01f73fa3b3dea7)
- Variables: `VITE_API_BASE_URL` (= URL backend ở trên)
