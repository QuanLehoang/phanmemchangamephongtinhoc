# Cài máy chủ THCSKL trên Windows

Mô hình sử dụng chung cần **một máy chủ Windows ở trường luôn bật** và cài ứng dụng desktop trên từng máy người dùng. Không cài API lên từng máy client vì mỗi API sẽ tạo database riêng.

## 1. Tạo các bộ cài

Trên máy phát triển, mở PowerShell ở thư mục gốc dự án và chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\windows\build-release.ps1
```

API server được tạo ở `target\release\sac-server.exe`, Windows Agent ở `target\release\sac-agent.exe`, Screen Client ở `target\release\sac-screen-client.exe`, ứng dụng desktop ở `target\release\sac-admin-desktop.exe`. Script gom các file vào `release\THCSKL-Windows` và tạo gói `dist\THCSKL-Windows.zip`.

## 2. Cài API trên máy chủ của trường

Chép thư mục dự án hoặc riêng file API và script `deploy\windows\install-server.ps1` sang máy chủ. Mở PowerShell bằng **Run as administrator**, vào thư mục dự án rồi chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\windows\install-server.ps1
```

Script đăng ký Scheduled Task chạy dưới tài khoản SYSTEM khi Windows khởi động, đồng thời thử khởi động lại nếu API thoát. Database được tạo tại `%ProgramData%\THCSKL\SchoolAppControl\data\sac.db` và vẫn còn sau khi máy tắt. Script chỉ thay file chương trình khi chạy lại; database hiện có không bị xóa.

## 3. Kết nối trong LAN của trường

Script cài máy chủ đặt API ở `0.0.0.0:8787`, mở TCP 8787 và UDP 8788 trong Windows Firewall với địa chỉ đích `LocalSubnet`, rồi bật khám phá máy chủ trong LAN. Chỉ dùng các cổng này trong mạng riêng của trường. Khi kết nối qua Internet hoặc mạng không tin cậy, cần đặt HTTPS reverse proxy với chứng chỉ hợp lệ và chỉ mở cổng HTTPS.

Để thử nhanh không cần Scheduled Task, bấm đúp `start-server-lan.cmd` trong bộ cài và chấp thuận UAC. Script sẽ mở firewall cho `LocalSubnet`, chạy API trên `0.0.0.0:8787` và bật UDP 8788. Giữ cửa sổ đang chạy server mở. Không mở trực tiếp `sac-server.exe`, vì mặc định của file đó chỉ nghe `127.0.0.1`.

Mở `THCSKL.exe` trên từng máy người dùng, chọn **Tự tìm máy chủ trong LAN**, bấm **Kiểm tra**, rồi đăng nhập. Bạn cũng có thể nhập trực tiếp địa chỉ `http://192.168.x.x:8787` của máy chủ. `localhost` trên máy người dùng là máy của họ, không phải máy chủ trường.

## 4. Cài Windows Agent trên máy trạm

Trong ứng dụng, tạo máy trạm trước, mở chi tiết máy và chọn **Tạo mã cài đặt** để cấp mã Agent và Screen Client riêng. Trên máy đó, giải nén đầy đủ gói, mở PowerShell quản trị rồi chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-agent.ps1 -ApiBase 'https://ten-may-chu.truong.edu.vn' -AgentToken 'MA_AGENT_VUA_CAP' -ScreenToken 'MA_SCREEN_CLIENT_VUA_CAP' -BinaryPath .\sac-agent.exe
```

Agent chạy bằng Scheduled Task tài khoản SYSTEM để kiểm tra Downloads, cách ly `.exe`/`.msi`, gửi thông tin file và quét Microsoft Defender. Riêng Screen Client được khởi động theo đăng nhập người dùng để đọc desktop tương tác. Mã Screen Client chỉ xác thực các API màn hình. Khi giáo viên yêu cầu xem hoặc điều khiển, máy học sinh hiển thị hộp thoại chấp thuận; chỉ phiên được đồng ý mới truyền JPEG/nhận lệnh. Phiên hết hạn sau 30 phút. Điều khiển giới hạn chuột và phím điều hướng; đây là truyền ảnh khoảng một khung hình/giây, không có âm thanh.

Giao diện cung cấp **Màn hình lớp học** với bộ lọc phòng, thumbnail và yêu cầu xem/điều khiển, cùng các trang kiểm soát ứng dụng. Giáo viên chỉ thao tác trên phiên mình tạo; học sinh xác nhận mỗi phiên ở máy trạm. Duyệt ứng dụng tạo quy tắc theo phạm vi yêu cầu nhưng không tự tải/cài phần mềm.

AppLocker từ chối trước khi chạy các EXE/MSI có tên trong danh mục tích hợp. Danh sách tên không thể nhận diện mọi game nếu người dùng đổi tên file hoặc chạy game chưa có trong danh mục; chặn mọi chương trình không được duyệt cần allowlist AppLocker/WDAC riêng và có thể chặn nhầm phần mềm học tập. Nếu AppLocker hiện hữu đang ở `AuditOnly`, Windows chỉ ghi log chứ chưa chặn. `remove-game-blocking.ps1` gỡ các rule cục bộ do Agent thêm.

Giáo viên chỉ có thể cho phép file sau khi Defender báo sạch. Nếu Defender thiếu hoặc báo lỗi, chỉ có thể từ chối. Agent nhận quyết định để trả file về đường dẫn ban đầu hoặc xóa khỏi vùng cách ly. Xóa bằng thao tác hệ điều hành không đảm bảo xóa an toàn chống phục hồi pháp chứng.

HTTPS reverse proxy/chứng chỉ DNS chưa được tự cài bởi script này. Hãy cấu hình chúng trước khi cho phép truy cập từ Internet hoặc mạng không tin cậy.

## 4b. Cài máy trạm vào backend online (Cloudflare Workers)

Khi dùng backend online thay cho máy chủ trường, **không cần** `sac-server.exe`, `install-server.ps1` hay UDP discovery — chỉ cần bộ cài máy trạm và URL API HTTPS. Xem [docs/DEPLOY_WEB.md](../../docs/DEPLOY_WEB.md) để deploy backend online.

1. Trên web (quản trị viên): tạo phòng máy và xem **mã phòng 10 chữ số** (nút "Mã tham gia phòng").
2. Chép thư mục bộ cài (`release\THCSKL-Windows`) vào USB hoặc share mạng, mở PowerShell **Run as administrator** tại đó rồi chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\enroll-online.ps1 `
  -ApiBase 'https://school-app-control-api.lehoangquan19082012.workers.dev' `
  -RoomCode '0123456789' -Username 'thcskl'
```

Script tự đăng nhập, đăng ký máy vào phòng theo mã (máy trùng hostname được gán lại phòng cũ), nhận token và gọi `install-agent.ps1` cài Agent + Screen Client. In ra **mã máy trạm** để học sinh dùng khi Đăng nhập học sinh. Máy chuyển `Online` trên web trong vòng 2 phút.

- `-Hostname` mặc định là tên máy Windows hiện tại — để nguyên cho khớp với web.
- Thêm `-SkipGameBlocking` nếu chưa muốn áp AppLocker game.
- Cài lại/đổi máy chủ: chạy lại chính lệnh trên (token được cấp mới).

Nếu thích cài từng bước bằng tay: trên web mở chi tiết máy → **Cấp mã máy trạm** → đổi mã lấy token bằng `POST /api/devices/setup`, rồi chạy `install-agent.ps1 -ApiBase <URL> -AgentToken <token> -ScreenToken <token> -BinaryPath .\sac-agent.exe`.

## 5. Giới hạn hoạt động

API tự khởi động lại sau khi máy chủ khởi động lại, nhưng máy chủ phải được cấp điện và kết nối mạng. Khi mất điện hoặc tắt máy, ứng dụng client tạm thời không kết nối được; database vẫn lưu trên ổ đĩa. Nên có UPS và lịch sao lưu database riêng ở nơi an toàn.
