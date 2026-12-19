# THCSKL — bộ chạy Windows

Trong thư mục này có `THCSKL.exe` cho giáo viên, `sac-server.exe` cho máy chủ, `sac-agent.exe` cho quản lý nền và `sac-screen-client.exe` cho chia sẻ màn hình trong phiên người dùng.

## Cài máy chủ trường

Chép thư mục này vào máy Windows ở trường luôn bật. Mở PowerShell bằng **Run as administrator** tại thư mục vừa chép, rồi chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-server.ps1 -BinaryPath .\sac-server.exe
```

API sẽ tự chạy khi Windows khởi động lại. Database nằm ở `%ProgramData%\THCSKL\SchoolAppControl\data\sac.db`.

Script cài đặt mở API trên mạng riêng ở cổng `8787` và bật UDP `8788` để máy trạm tự tìm máy chủ. Chỉ cho phép hai cổng này trong Windows Firewall ở profile Domain hoặc Private của mạng trường. Khi kết nối qua Internet hoặc mạng không tin cậy, hãy đặt HTTPS reverse proxy trước API.

## Mở giao diện

Chạy `THCSKL.exe` trên từng máy người dùng. Chọn **Tự tìm máy chủ trong LAN** để nhận địa chỉ máy chủ tự động, hoặc nhập địa chỉ API vào ô **Địa chỉ API trung tâm**, bấm **Kiểm tra**, rồi đăng nhập.

## Cài Agent lên từng máy trạm

Trong giao diện quản lý, tạo máy trạm rồi mở chi tiết máy để chọn **Tạo mã cài đặt**. Trang cấp mã Agent và mã Screen Client để cài Agent; nút **Tạo mã học sinh** cấp mã đăng nhập riêng cho kênh cảnh báo. Cấp mã học sinh không đổi mã Agent/Screen Client đang dùng. Trên chính máy trạm đó, mở PowerShell bằng **Run as administrator** ở thư mục giải nén rồi chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-agent.ps1 -ApiBase 'https://ten-may-chu.truong.edu.vn' -AgentToken 'MA_AGENT_VUA_CAP' -ScreenToken 'MA_SCREEN_CLIENT_VUA_CAP' -BinaryPath .\sac-agent.exe
```

Agent rà danh sách phần mềm đã cài ngay khi khởi động, rồi đồng bộ lại mỗi 5 phút. Nguồn kiểm kê gồm registry 64-bit/32-bit, các hồ sơ người dùng Windows đang được nạp và gói AppX của mọi người dùng. Danh mục game nhận diện tên game/launcher và một số nhà phát hành phổ biến; các mục chưa phân loại được gắn nhãn để giáo viên rà soát. Game portable, file bị đổi tên hoặc game chưa nhận diện có thể không xuất hiện.

Agent cũng giám sát file `.exe`/`.msi` trong Downloads, cách ly và gửi kết quả Microsoft Defender lên trang **Yêu cầu tải**. Agent tự từ chối file có tên khớp danh mục game tích hợp; file vào vùng cách ly rồi được xóa mà không cần duyệt. Khi cài/cập nhật, script cũng áp dụng AppLocker. Script đăng ký Screen Client chạy khi người dùng Windows đăng nhập; tiến trình này chụp màn hình trong desktop tương tác và hiển thị hộp thoại xin chấp thuận trước mỗi phiên. Screen Client dùng mã riêng chỉ có quyền gọi API chia sẻ màn hình. Cả hai thành phần chấp nhận HTTPS hoặc HTTP đến IP riêng trong LAN; Agent cần quyền quản trị.

Máy học sinh mở `THCSKL.exe`, chọn **Máy học sinh** và nhập mã học sinh do giáo viên cấp. Tài khoản này chỉ có kênh **Cảnh báo tải game** và chỉ xem sự kiện trên máy được cấp mã. Mã học sinh khác mã Screen Client và không cho phép quản lý hay điều khiển máy.

Trong **Màn hình lớp học**, giáo viên lọc theo phòng và gửi yêu cầu chỉ xem hoặc điều khiển. Mỗi máy học sinh phải chấp thuận; phiên tự hết hạn sau 30 phút và giáo viên có thể kết thúc sớm. Bản đầu gửi ảnh JPEG khoảng một khung hình/giây; chưa truyền âm thanh. Điều khiển chỉ gửi chuột và một nhóm phím điều hướng đã giới hạn.

Tài khoản giáo viên và quản trị viên đều xem được các kênh quản lý, kiểm kê, cảnh báo và chia sẻ màn hình; giáo viên cũng có thể quản lý phòng/máy, duyệt yêu cầu và điều khiển phiên đã được máy học sinh chấp thuận. Trang **Game đã phát hiện** thống kê game/launcher theo máy và phòng. Trang **Ứng dụng** hiển thị toàn bộ phần mềm Agent đã đồng bộ. Khi duyệt yêu cầu ứng dụng, hệ thống tạo quy tắc cho phép theo đúng phạm vi đã chọn. Chọn hành động **Cho phép ứng dụng khớp** cùng chế độ **Allowlist** để ghi nhận ứng dụng ngoài danh sách trong phạm vi đó.

AppLocker từ chối trước khi chạy các EXE/MSI có tên trong danh mục tích hợp; agent cũng tự từ chối file tải xuống khớp tên. Danh sách tên không nhận diện được mọi game nếu người dùng đổi tên file, chạy game Java trực tiếp hoặc dùng game chưa có trong danh mục. Muốn chặn mọi chương trình không được duyệt cần một allowlist AppLocker/WDAC riêng; việc đó có thể chặn nhầm phần mềm học tập nên chưa được bật mặc định. AppLocker hiện có thể chạy ở `AuditOnly` theo chính sách trường; khi đó Windows chỉ ghi log, chưa chặn.

Để cập nhật Agent/Screen Client trên máy trạm, chạy lại `install-agent.ps1` bằng PowerShell **Run as administrator** với cùng `-ApiBase`, `-AgentToken` và `-ScreenToken`; script sẽ áp dụng bộ chặn game trước rồi thay các chương trình. Để bỏ các rule AppLocker do bộ cài game tạo, chạy `remove-game-blocking.ps1` bằng PowerShell quản trị. Thêm `-SkipGameBlocking` vào lệnh cài Agent chỉ khi cần bỏ qua bước áp dụng chính sách.

Khi máy chủ mất điện hoặc tắt, giao diện tạm mất kết nối; database vẫn còn trên ổ đĩa và API tự khởi động lại khi Windows chạy lên. Đây là bản EXE chạy trực tiếp; bộ cài MSI/NSIS riêng chưa được tạo.
