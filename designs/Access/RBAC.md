# WEB-17 — Hợp đồng phân quyền và trạng thái truy cập

## Phạm vi và bằng chứng

Đặc tả Markdown dành cho Developer, được đối chiếu với base `816aad48e2fc46c4f783cb27d7f0bc0617cc2b17`. Đây là thiết kế hợp đồng và trạng thái tích hợp; Guard, schema, API và UI chưa được triển khai bởi thay đổi tài liệu này. Không có màn hình mới, PNG mới hoặc chỉnh sửa Figma.

- `backend/src/auth/auth.service.ts` xác minh Bearer JWT, dùng `sub` để đọc lại account rồi trả đúng `id`, `role`, `memberId`.
- `account.repository.ts`, `access-token.service.ts` và `scripts/database/database_seed.py` hiện chỉ chấp nhận `club_admin`/`member`. JWT có claim `role`, nhưng quyền hiện hành phải lấy từ account vừa đọc, không lấy từ claim cũ.
- Các handler hiện có nằm trong `app.controller.ts` và `auth/auth.controller.ts`; chưa có API nghiệp vụ thành viên, bài đăng hay quản lý role.
- `frontend/src/features/auth/authStore.jsx` vẫn tạo phiên Club Admin demo; `frontend/src/app/router.jsx` chỉ kiểm tra phiên demo cho Employees/Organization. Tên chức danh trên profile và Help không phải quyền truy cập API.

Ngoài phạm vi WEB-17 là UI quản lý role, tích hợp đăng nhập thật vào frontend, refresh/logout, quyền chi tiết của từng feature và việc tạo API nghiệp vụ mới. Ma trận dưới đây chỉ định nghĩa cơ chế nền; feature phải khai báo quyền riêng khi được triển khai.

## Role tài khoản

| Tên hiển thị | Giá trị lưu và truyền qua API | Ý nghĩa nền |
| --- | --- | --- |
| Admin | `club_admin` | Giữ tương thích WEB-15; Chỉ được vào policy có liệt kê `club_admin`. |
| Coach | `coach` | Role độc lập; Không suy ra từ team hoặc chức danh huấn luyện. |
| Media | `media` | Role độc lập; Không suy ra từ team truyền thông hoặc quyền tác giả. |
| Member | `member` | Giữ tương thích WEB-15; Không dùng làm fallback cho role lạ. |

Mỗi account giữ một `role` như hợp đồng hiện tại. Không thêm alias `admin`, role dạng mảng hoặc thứ bậc kế thừa ngầm. Admin không tự vượt qua role list, ownership hoặc route thiếu policy. Có thể đưa Admin vào danh sách cho phép của từng policy một cách tường minh.

`accounts.role` là quyền; `members.role` là chức danh hiển thị. Thay đổi profile, team, tiêu đề công việc, body/query/header hoặc browser storage không được thay quyền tài khoản. Principal do server tạo là `{ id, role, memberId }`; `id` là account ID, `memberId` là member ID, không phải MongoDB `_id`.

Developer cần cập nhật đồng bộ enum/type, repository, kiểm tra claim JWT, schema validator và fixture/provisioning synthetic cho bốn role. Giữ JWT đang hợp lệ của `club_admin`/`member` hoạt động theo account hiện hành; Không chuyển tất cả seed member sang role mới, không tạo mật khẩu mặc định. Cách cập nhật validator của database đã tồn tại phải được ghi rõ trong README và kiểm tra bằng dữ liệu synthetic, không giả định sửa seed script đã cập nhật database.

## Policy và thứ tự quyết định

Guard phải được đăng ký toàn cục để bảo vệ mọi handler, gồm cả controller được thêm về sau. Không dựa vào việc Developer nhớ gắn guard tại từng route. Các tên decorator sau là hợp đồng đề xuất; Developer có thể chọn tên tương đương nếu giữ nguyên hành vi và ghi lại API dùng chung.

| Khai báo | Quyết định |
| --- | --- |
| `@Public()` | Cho phép không cần principal; Không tra account chỉ vì có Bearer header. Kiểm tra payload và lỗi nghiệp vụ của endpoint vẫn giữ nguyên. |
| `@Authenticated()` | Yêu cầu principal hợp lệ thuộc một trong bốn role; Không cho phép truy cập account khác thông qua client-supplied ID. |
| `@Roles(...roles)` | Yêu cầu principal hợp lệ và role nằm trong danh sách, theo phép OR. Danh sách rỗng hoặc có giá trị không hợp lệ không được mở quyền. |
| `@Roles(...roles)` kết hợp policy ownership | Role hợp lệ VÀ ownership đúng. Ownership không tự thay thế role policy. |
| Không có policy, policy mâu thuẫn hoặc metadata không hợp lệ | Default-deny; Không thực thi handler hoặc mutation. |

Policy ở method thay thế toàn bộ policy ở controller, gồm cả ownership; Không hợp nhất role list để vô tình mở rộng quyền. Không có metadata method thì kế thừa nguyên policy controller. Nếu cùng một cấp có `Public` và protected policy, nhiều base policy hoặc ownership đứng một mình, đó là cấu hình không hợp lệ và phải fail closed. Với route nhạy cảm, ưu tiên khai báo ngay tại method; Chỉ dùng public ở method cho các endpoint trong danh mục dưới đây.

Thứ tự xử lý protected/default-deny là xác thực → kiểm tra cấu hình policy → kiểm tra role → resolve resource và kiểm tra ownership → handler. Principal chỉ được gắn bởi server sau xác minh JWT và đọc account; Không tin `request.user` hoặc principal do client tự gửi. Tái sử dụng luồng xác thực WEB-15 để tránh hai lần đọc account cho một request và tránh lệch quyết định giữa guard với `/me`.

- Thiếu/sai/hết hạn token hoặc account không còn hợp lệ → `401 UNAUTHENTICATED`.
- Principal hợp lệ nhưng thiếu policy, sai role hoặc không đạt ownership → `403 FORBIDDEN`.
- Role account lạ/thiếu làm account không hợp lệ → `401`; Không cấp quyền Member mặc định.
- Auth/database không khả dụng → `503 AUTH_UNAVAILABLE`; Không gọi đây là sai mật khẩu hoặc thiếu quyền. Lỗi server ngoài dự kiến → Lỗi `500` an toàn.

Quy tắc default-deny áp dụng cho handler tồn tại. URL không tồn tại vẫn `404`; CORS preflight không trở thành route public nghiệp vụ và phải giữ hoạt động theo cấu hình HTTP hiện có.

### Danh mục endpoint hiện có

Đường dẫn Local bên dưới có thêm `/api` trên Vercel. Public ở backend không suy ra từ các trang public trong React.

| Handler | Policy WEB-17 | Hành vi cần giữ |
| --- | --- | --- |
| `GET /health` | Public tường minh | Health không yêu cầu đăng nhập. |
| `GET /health/ready` | Public tường minh | Giữ `200` khi ready và `503` khi disabled/unavailable; Không bị guard đổi thành `401`/`403`. |
| `POST /v1/auth/sign-in` | Public tường minh | Giữ DTO, generic credential error, JWT và `no-store` của WEB-15. |
| `GET /v1/auth/me` | Authenticated tường minh | Bốn role đều nhận `200` với đúng `id`, `role`, `memberId` của account hiện hành; Không có tham số chọn account. |

Không thêm production endpoint chỉ để chứng minh guard. Dùng controller/resource synthetic chỉ trong `tests/` cho role list, ownership và default-deny. Route nghiệp vụ tương lai mặc định bị từ chối cho đến khi ticket feature khai policy.

## Ma trận quyền nền

Giả định principal hợp lệ, trừ cột Chưa xác thực. Public endpoint vẫn có thể trả lỗi riêng, ví dụ sign-in sai credentials nhận `401 INVALID_CREDENTIALS`.

| Policy kiểm tra | Chưa xác thực | Admin | Coach | Media | Member |
| --- | --- | --- | --- | --- | --- |
| Public | Qua guard | Qua guard | Qua guard | Qua guard | Qua guard |
| Authenticated / `/me` | `401` | Cho phép | Cho phép | Cho phép | Cho phép |
| Chỉ `club_admin` | `401` | Cho phép | `403` | `403` | `403` |
| Chỉ `coach` | `401` | `403` | Cho phép | `403` | `403` |
| Chỉ `media` | `401` | `403` | `403` | Cho phép | `403` |
| Chỉ `member` | `401` | `403` | `403` | `403` | Cho phép |
| `club_admin`, `coach` | `401` | Cho phép | Cho phép | `403` | `403` |
| Bốn role + ownership | `401` | Chỉ owner | Chỉ owner | Chỉ owner | Chỉ owner |
| Thiếu/không hợp lệ policy | `401` | `403` | `403` | `403` | `403` |

Không dùng ma trận này để cấp quyền sửa member, chuyển team, xuất dữ liệu, duyệt hoặc đăng bài. Các thao tác đó cần policy feature riêng và kiểm tra dữ liệu thực tế.

## Ownership

Policy chỉ rõ namespace ownership, ví dụ `account` hoặc `member`, và resolver phía server. Với resource theo account, so `resource.ownerAccountId` với `principal.id`; Với resource theo member, so `resource.ownerMemberId` với `principal.memberId`. Resource member tự thân có thể dùng `resource.id` nếu policy khai rõ namespace member. Không so hai namespace chéo nhau hoặc dùng tên/email/chức danh làm owner.

Resource phải đọc từ repository/service tin cậy theo ID đã validate và scope được cấp. Client-supplied resource ID chỉ là khóa lookup; `ownerId`, `memberId`, `role` trong body/query/header không phải bằng chứng ownership. Thiếu resolver, thiếu owner hoặc không khớp → Từ chối; Không mặc định coi Admin là owner. Tài nguyên không tìm thấy dùng `403 FORBIDDEN` trong policy nền để không phân biệt với không thuộc quyền; Feature chỉ đổi thành `404` nếu có hợp đồng rõ và kiểm thử tính không lộ tồn tại.

Resolver hỏng do dependency outage phải trả lỗi dịch vụ an toàn, không cấp quyền hoặc giả thành không có resource. Mutation tương lai phải kiểm tra lại điều kiện quyền/owner tại thao tác ghi nếu resource có thể đổi sau khi guard kiểm tra. WEB-17 cung cấp điểm mở rộng và fixture kiểm chứng; Không thêm field ownership vào mọi collection hoặc API feature chưa tồn tại.

## Phản hồi và trạng thái tích hợp

Giữ error envelope `{ statusCode, code, message }` của WEB-15. Bổ sung `403` với `code: "FORBIDDEN"` và `message: "You do not have permission to perform this action."`; Giữ `401 UNAUTHENTICATED` với `message: "Please sign in to continue."`. Không đưa role cần có, account/resource ID, owner, stack, token hoặc query vào response. Protected responses, cả thành công và lỗi, dùng `Cache-Control: no-store`.

Developer phải kiểm tra filter toàn cục `AuthExceptionFilter`: Hiện chỉ chuẩn hóa path auth và chuyển exception auth không được nhận diện thành `500`. `403` từ guard trên `/v1/auth/me` và fixture ngoài `/v1/auth` phải giữ đúng status/envelope an toàn; Không để generic Nest exception làm lộ chi tiết policy hoặc bị map nhầm thành `500`. Không đổi readiness `503` thành lỗi auth.

Các trạng thái UI dưới đây là yêu cầu cho lần tích hợp frontend thật sau này, không phải màn hình đã triển khai trong WEB-17. Giữ component, màu burgundy, focus và breakpoint hiện có.

| Trạng thái | Hành vi tích hợp yêu cầu |
| --- | --- |
| Đang xác thực/đang kiểm quyền | Giữ skeleton hoặc placeholder của vùng dữ liệu; Chưa render nội dung hay action nhạy cảm. Announce trạng thái chờ, khóa submit trùng. |
| `401 UNAUTHENTICATED` | Rời trạng thái authenticated, chuyển Sign-in với return target nội bộ đã validate theo tài liệu Sign-in; Không tạo lại Club Admin demo. |
| `403 FORBIDDEN` khi mở trang | Hiển thị thông báo thiếu quyền trong shell và liên kết về Dashboard/Help; Không lặp chuyển Sign-in hoặc retry vô hạn. |
| `403` khi mutation | Giữ dữ liệu đã lưu trước đó, không hiển thị thành công; Giữ draft trong bộ nhớ nếu có. Announce lỗi và chuyển focus đến thông báo khi cần. |
| Quyền/owner thay đổi giữa phiên | Tin response server mới nhất, refresh quyền/dữ liệu liên quan; Không tiếp tục coi token hoặc browser role cũ là quyền hiện hành. |
| `503`, network hoặc timeout | Báo dịch vụ tạm lỗi và Retry chủ động; Không giả thành thiếu quyền, dữ liệu rỗng hoặc đăng nhập thành công. |
| Danh sách rỗng hợp lệ | Chỉ dùng empty state sau response thành công có quyền. `403` không phải empty result. |

Thông báo dùng text rõ, không chỉ màu; Dùng live region phù hợp và tránh announce trùng. Link/nút phải dùng được bằng bàn phím, có focus rõ và target ít nhất 44 px. Ở 390 px và desktop, text/action phải xuống dòng trong vùng nội dung, không ép chiều rộng hoặc làm mất đường phục hồi. Không thêm animation riêng; Giữ reduced-motion hiện có. Chưa có kiểm tra viewport hay screen reader cho các trạng thái tương lai này.

## Acceptance dành cho Developer và Tester

1. Kiểm tra HTTP qua module/app thực tế để chứng minh global guard bảo vệ controller mới không tự gắn guard. Test thiếu policy, metadata lỗi/rỗng/mâu thuẫn, controller inheritance và method override; Xác nhận handler/mutation không chạy khi bị từ chối.
2. Chạy từng hàng ma trận cho cả bốn role với fixture synthetic. Kiểm tra OR của role list, AND với ownership và Admin không bypass. Fixture chỉ thuộc `tests/backend/`; Không đưa endpoint thử nghiệm vào app production.
3. Kiểm tra JWT/HTTP/MongoDB thực tế cho bốn account synthetic có role lưu bền. `/me` trả đúng projection. Thay role trong database trong khi giữ token cũ rồi xác nhận quyền theo role mới; Account bị xóa/role lưu không hợp lệ nhận `401` và dependency outage nhận `503`.
4. Kiểm tra giả role/principal qua body, query, custom header và JWT sửa không có chữ ký hợp lệ. Token có role claim cũ không nâng quyền so với account hiện hành. Sửa chức danh/team/profile không đổi `accounts.role` hoặc quyền.
5. Ownership test owner đúng/sai cho từng namespace, ID account khác ID member, resource không có owner/không tồn tại, giả owner từ client, resolver thiếu/lỗi và deny trước handler. Test API role bị từ chối cả khi owner đúng.
6. Regression bốn endpoint hiện có trên Local và prefix Vercel; Giữ validation, sign-in errors, JWT checks, health/readiness, `404`, CORS và `no-store`. Kiểm tra `403` đúng envelope ở cả auth và non-auth path. Không log credential/token/document hoặc chi tiết policy nhạy cảm.
7. Test schema/provisioning ở `tests/database/` và `tests/backend/` cho enum bốn role, tương thích record cũ và từ chối role lạ. README phải ghi rõ cách chuẩn bị synthetic account đủ bốn role trên Local và Preview mà không reseed dữ liệu thật hoặc thay quyền production.
8. Tester ghi QA Local và Preview của PR trên cùng full head SHA, gồm bốn role theo dữ liệu lưu, status/body thực nhận, default-deny, ownership và giả role. Credential/token chỉ trao đổi qua kênh riêng, không gắn vào ticket. QA không yêu cầu Production. QA, CI và read-only review phải cùng full SHA; Pending/skipped không phải PASS.

Phần thiết kế chỉ kiểm tra bằng source và diff tài liệu. API, MongoDB Local/Preview, CI, viewport và accessibility thực tế cần evidence của implementation; Không coi bảng kỳ vọng là kết quả chạy.
