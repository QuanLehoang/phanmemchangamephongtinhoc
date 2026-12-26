# THCSKL — bộ chạy Windows

Trong thư mục này có `THCSKL.exe` cho giáo viên, `sac-server.exe` cho máy chủ, `sac-agent.exe` cho quản lý nền và `sac-screen-client.exe` cho chia sẻ màn hình trong phiên người dùng.

## Cài máy chủ trường

Chép thư mục này vào máy Windows ở trường luôn bật. Mở PowerShell bằng **Run as administrator** tại thư mục vừa chép, rồi chạy:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-server.ps1 -BinaryPath .\sac-server.exe
```

API sẽ tự chạy khi Windows khởi động lại. Database nằm ở `%ProgramData%\THCSKL\SchoolAppControl\data\sac.db`.

Script cài đặt mở API trên mạng riêng ở cổng `8787` và bật UDP `8788` để máy trạm tự tìm máy chủ. Windows Firewall giới hạn hai cổng này cho `LocalSubnet`, kể cả khi profile mạng đang là Public. Khi kết nối qua Internet hoặc mạng không tin cậy, hãy đặt HTTPS reverse proxy trước API.

Để thử nhanh mà không cài Scheduled Task, bấm đúp `start-server-lan.cmd` và chấp thuận UAC. Script sẽ mở firewall cho `LocalSubnet`, chạy API trên `0.0.0.0:8787` và bật UDP 8788. Giữ cửa sổ PowerShell mở. Không chạy trực tiếp `sac-server.exe`, vì chế độ mặc định của file đó chỉ nghe trên máy cục bộ.

## Mở giao diện

Chạy `THCSKL.exe` trên từng máy người dùng. Chọn **Tự tìm máy chủ trong LAN** để nhận địa chỉ máy chủ tự động, hoặc nhập địa chỉ API vào ô **Địa chỉ API trung tâm**, bấm **Kiểm tra**, rồi đăng nhập.

## Cài Agent lên từng máy trạm

1. Trong **Máy tính**, quản trị viên chọn máy cần cài rồi bấm **Cấp mã máy trạm**. Tên đã đăng ký phải khớp với tên máy Windows. Khi đăng ký bằng mã phòng, hệ thống cũng trả về một mã máy trạm.
2. Trên máy trạm, giải nén đầy đủ bộ Windows và mở `THCSKL.exe`. Đăng nhập bằng tài khoản quản trị viên THCSKL, chọn **Máy tính → Cài đặt bằng mã máy trạm**, dán mã và chấp thuận yêu cầu quyền quản trị Windows.
3. Sau khi cài xong, đăng xuất khỏi tài khoản quản trị viên. Học sinh chọn **Đăng nhập học sinh** và dùng cùng mã để xem kênh cảnh báo của máy.

Agent rà danh sách phần mềm đã cài ngay khi khởi động và đồng bộ lại mỗi 5 phút. Nguồn kiểm kê gồm registry 64-bit/32-bit, các hồ sơ người dùng Windows đang được nạp và gói AppX của mọi người dùng. Vào **Game đã phát hiện** để xem kết quả theo máy. Để gỡ game đã cài, quản trị viên kiểm tra tên ứng dụng rồi dùng **Settings → Apps → Installed apps** trên máy trạm. Game portable và hồ sơ Windows chưa được nạp có thể cần kiểm tra riêng.

Trên màn hình đăng nhập THCSKL, bật **Tự mở THCSKL khi đăng nhập Windows** cho người dùng Windows hiện tại. Giáo viên có thể chọn giữ đăng nhập 30 ngày. Phiên học sinh được lưu theo mặc định và dùng đến khi đăng xuất hoặc mã máy trạm bị thay. Máy chủ API tự chạy khi bật Windows nếu đã cài bằng script cài máy chủ.

Agent cũng giám sát file `.exe`/`.msi` trong Downloads, cách ly và gửi kết quả Microsoft Defender lên trang **Yêu cầu tải**. Agent tự từ chối file có tên khớp danh mục game tích hợp; file vào vùng cách ly rồi được xóa mà không cần duyệt. Khi cài/cập nhật, script cũng áp dụng AppLocker. Script đăng ký Screen Client chạy khi người dùng Windows đăng nhập; tiến trình này chụp màn hình trong desktop tương tác và hiển thị hộp thoại xin chấp thuận trước mỗi phiên. Screen Client dùng mã riêng chỉ có quyền gọi API chia sẻ màn hình. Cả hai thành phần chấp nhận HTTPS hoặc HTTP đến IP riêng trong LAN; Agent cần quyền quản trị.

Khi cấp lại mã máy trạm, học sinh dùng mã mới để xem **Cảnh báo tải game** của máy. Agent và Screen Client chỉ nhận thông tin kết nối mới khi quản trị viên thực hiện cài đặt.

Trong **Màn hình lớp học**, giáo viên lọc theo phòng và gửi yêu cầu chỉ xem hoặc điều khiển. Mỗi máy học sinh phải chấp thuận; phiên tự hết hạn sau 30 phút và giáo viên có thể kết thúc sớm. Bản đầu gửi ảnh JPEG khoảng một khung hình/giây; chưa truyền âm thanh. Điều khiển chỉ gửi chuột và một nhóm phím điều hướng đã giới hạn.

Tài khoản giáo viên và quản trị viên đều xem được các kênh quản lý, kiểm kê, cảnh báo và chia sẻ màn hình; giáo viên cũng có thể quản lý phòng/máy, duyệt yêu cầu và điều khiển phiên đã được máy học sinh chấp thuận. Trang **Game đã phát hiện** thống kê game/launcher theo máy và phòng. Trang **Ứng dụng** hiển thị toàn bộ phần mềm Agent đã đồng bộ. Khi duyệt yêu cầu ứng dụng, hệ thống tạo quy tắc cho phép theo đúng phạm vi đã chọn. Chọn hành động **Cho phép ứng dụng khớp** cùng chế độ **Allowlist** để ghi nhận ứng dụng ngoài danh sách trong phạm vi đó.

Trang **Chuẩn bị tiết học** lọc máy theo phòng và ứng dụng cần dùng. Máy được tính sẵn sàng khi Agent online, inventory được gửi trong 12 phút gần đây và ứng dụng đã có trong danh sách máy đó. Máy offline, thiếu ứng dụng hoặc cần đồng bộ inventory sẽ có trạng thái riêng để giáo viên xử lý trước giờ học.

AppLocker từ chối trước khi chạy các EXE/MSI có tên trong danh mục tích hợp; agent cũng tự từ chối file tải xuống khớp tên. Danh sách tên không nhận diện được mọi game nếu người dùng đổi tên file, chạy game Java trực tiếp hoặc dùng game chưa có trong danh mục. Muốn chặn mọi chương trình không được duyệt cần một allowlist AppLocker/WDAC riêng; việc đó có thể chặn nhầm phần mềm học tập nên chưa được bật mặc định. AppLocker hiện có thể chạy ở `AuditOnly` theo chính sách trường; khi đó Windows chỉ ghi log, chưa chặn.

Để cập nhật Agent và Screen Client, quản trị viên mở bộ Windows mới trên máy trạm và dùng lại **Cài đặt bằng mã máy trạm**. Để quản lý các quy tắc AppLocker do bộ cài tạo, tham khảo hướng dẫn triển khai Windows.

Khi máy chủ mất điện hoặc tắt, giao diện tạm mất kết nối; database vẫn còn trên ổ đĩa và API tự khởi động lại khi Windows chạy lên. Đây là bản EXE chạy trực tiếp; bộ cài MSI/NSIS riêng chưa được tạo.
