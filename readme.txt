================================================================================
 SmartEMS - Nền tảng điều phối cấp cứu và quản lý xe cứu thương thời gian thực
 Nhóm C1SE.66 - Capstone 1 (CMU-SE 450)
================================================================================

SmartEMS là prototype học thuật (không kết nối 115 thật, bệnh viện thật). Hệ thống gồm
4 cấu phần:

  1. API (Backend)           FastAPI + PostgreSQL/PostGIS + Redis + WebSocket
  2. Admin / Dispatcher Web  React (Vite) + bản đồ GIS Leaflet
  3. App người gọi (Caller)  React Native (Expo)  - thư mục mobile-app/caller-app
  4. App tài xế (Driver)     React Native (Expo)  - thư mục mobile-app/driver-app

Ngoài ra có OSRM (dịch vụ tính đường thật, tùy chọn): nếu không bật thì thời gian đến
(ETA) được ước tính theo đường chim bay, hệ thống vẫn chạy bình thường.

Tài liệu chi tiết hơn: tong_hop.md (business, API/WebSocket, hướng dẫn test đầy đủ).


--------------------------------------------------------------------------------
 MỤC LỤC
--------------------------------------------------------------------------------
  1. Yêu cầu máy
  2. Sơ đồ cổng (port)
  3. Cài đặt - từng bước
       Bước 1. Lấy mã nguồn
       Bước 2. Tạo các file cấu hình .env
       Bước 3. Khởi động cơ sở dữ liệu và Redis
       Bước 4. Khởi động Backend và tạo bảng dữ liệu
       Bước 5. Nạp dữ liệu mẫu và tài khoản
       Bước 6. Khởi động Admin / Dispatcher Web
       Bước 7. (Tùy chọn) Dựng OSRM - ETA theo đường thật
       Bước 8. Chạy app mobile (Caller và Driver)
  4. Tài khoản demo
  5. Kiểm tra cài đặt thành công
  6. Chạy bộ test tự động
  7. Dừng / chạy lại / xóa sạch dữ liệu
  8. Lỗi thường gặp
  9. Cấu trúc thư mục
 10. Tình trạng hiện tại


--------------------------------------------------------------------------------
 1. YÊU CẦU MÁY
--------------------------------------------------------------------------------
Hệ điều hành đã thử: Windows 10/11 (các lệnh bên dưới viết cho PowerShell).

  - Docker Desktop (bắt buộc)   Phải ĐANG CHẠY. Kiểm tra: docker info
  - Node.js >= 20 (bắt buộc)    Dùng cho app mobile và chạy web ngoài Docker.
                                Riêng bước test WebSocket cần Node >= 22.
  - Git                         Để clone mã nguồn.
  - PowerShell 7 (pwsh)         Chỉ cần khi chạy bộ test tự động (mục 6).
                                Cài bằng: winget install Microsoft.PowerShell
  - Expo Go trên điện thoại     Khi chạy app mobile trên điện thoại thật
                                (Android / iOS). Hoặc dùng Android emulator.

KHÔNG cần cài Python hay PostgreSQL trên máy: Backend, PostgreSQL/PostGIS và Redis chạy
trong Docker. Điện thoại thật và máy tính phải ở CÙNG mạng Wi-Fi/LAN.


--------------------------------------------------------------------------------
 2. SƠ ĐỒ CỔNG (PORT)
--------------------------------------------------------------------------------
  Dịch vụ                  Cổng trên máy   Ghi chú
  -----------------------  --------------  ---------------------------------------
  Backend API              8000            đổi bằng BACKEND_PORT trong .env gốc
  Admin / Dispatcher Web   5173            đổi bằng WEB_PORT trong .env gốc
  PostgreSQL (PostGIS)     5432
  Redis                    6379
  OSRM (tùy chọn)          5000            đổi bằng OSRM_PORT trong .env gốc
  Expo - app Caller        8082            khi chạy: npx expo start --port 8082
  Expo - app Driver        8083            khi chạy: npx expo start --port 8083

Nếu một trong các cổng trên đã bị chương trình khác chiếm, xem mục 8 (Lỗi thường gặp).


--------------------------------------------------------------------------------
 3. CÀI ĐẶT - TỪNG BƯỚC
--------------------------------------------------------------------------------
Tất cả lệnh dưới đây chạy trong PowerShell, tại THƯ MỤC GỐC của project (thư mục có
file docker-compose.yml).

------------------------------------------------------------------
 Bước 1. Lấy mã nguồn
------------------------------------------------------------------
    git clone <đường-dẫn-repository> SmartEMS
    cd SmartEMS

(Nếu đã có sẵn thư mục project thì chỉ cần cd vào đó.)

------------------------------------------------------------------
 Bước 2. Tạo các file cấu hình .env
------------------------------------------------------------------
Các file .env bị git bỏ qua (chứa khóa bí mật) nên máy mới phải tự tạo từ file mẫu
.env.example:

    Copy-Item .env.example .env
    Copy-Item backend\.env.example backend\.env
    Copy-Item dispatcher-web\.env.example dispatcher-web\.env
    Copy-Item mobile-app\.env.example mobile-app\.env
    Copy-Item mobile-app\caller-app\.env.example mobile-app\caller-app\.env
    Copy-Item mobile-app\driver-app\.env.example mobile-app\driver-app\.env

Ý nghĩa từng file:

  .env (gốc)               BACKEND_PORT, WEB_PORT - chỉ sửa nếu cổng 8000/5173 bị chiếm.
  backend\.env             Cấu hình API. BẮT BUỘC sửa SECRET_KEY (xem bên dưới).
                           Còn lại giữ nguyên: DATABASE_URL, REDIS_URL, OSRM_URL trỏ
                           tới các container (db, redis, osrm).
  dispatcher-web\.env      VITE_API_URL và VITE_WS_URL - phải trỏ đúng cổng backend.
                           Mặc định http://localhost:8000/api/v1 và ws://localhost:8000/ws
  mobile-app\caller-app\.env, mobile-app\driver-app\.env
                           Cấu hình 2 app mobile - xem Bước 8.
  mobile-app\.env          Bản gốc dùng chung, chỉ cần khi chạy app ở thư mục mobile-app.

Tạo SECRET_KEY (không cần Python trên máy, chạy bằng Docker):

    docker run --rm python:3.12-slim python -c "import secrets; print(secrets.token_urlsafe(48))"

Chép chuỗi in ra, dán vào backend\.env:   SECRET_KEY=<chuỗi-vừa-tạo>
(Nếu để nguyên giá trị mẫu, backend vẫn chạy nhưng sẽ in cảnh báo khi khởi động vì token
có thể bị giả mạo.)

LƯU Ý: file .env phải lưu dạng UTF-8 KHÔNG có BOM. Sửa bằng VS Code hoặc Notepad.
Dùng "Set-Content -Encoding utf8" của PowerShell 5.1 sẽ thêm BOM và Docker Compose sẽ
báo lỗi: unexpected character "»" in variable name.

------------------------------------------------------------------
 Bước 3. Khởi động cơ sở dữ liệu và Redis
------------------------------------------------------------------
    docker compose up -d db redis
    docker compose ps

Đợi đến khi dịch vụ db hiện "running (healthy)". Lần chạy đầu tiên Docker sẽ tải image
postgis/postgis:16-3.4 và redis:7-alpine nên có thể mất vài phút. Extension PostGIS
được bật tự động (database/init.sql).

------------------------------------------------------------------
 Bước 4. Khởi động Backend và tạo bảng dữ liệu
------------------------------------------------------------------
    docker compose up -d --build backend
    docker compose logs backend --tail 20

Đợi đến khi log có dòng "Application startup complete". Sau đó tạo các bảng bằng Alembic:

    docker compose exec backend alembic upgrade head

Kiểm tra: mở http://localhost:8000/health -> {"status":"ok"}
          mở http://localhost:8000/docs   -> giao diện Swagger của API
(Thay 8000 bằng BACKEND_PORT nếu bạn đã đổi.)

------------------------------------------------------------------
 Bước 5. Nạp dữ liệu mẫu và tài khoản
------------------------------------------------------------------
    docker compose exec backend python -m scripts.seed_demo

Script tạo: 3 trạm, 4 bệnh viện, 5 xe cứu thương (tọa độ thật ở Đà Nẵng), 8 tài khoản
đủ 4 vai trò (admin, dispatcher, driver, caller) và gán sẵn tài xế với xe. Chạy lại nhiều
lần không bị nhân đôi dữ liệu. Thêm --reset để xóa sạch ca cấp cứu/chuyến/GPS cũ trước khi
nạp lại:

    docker compose exec backend python -m scripts.seed_demo --reset

Tài khoản đăng nhập: xem mục 4.

(Tạo thêm tài khoản quản trị riêng nếu cần:
    docker compose exec backend python -m scripts.create_admin email@example.com "matkhau" admin )

------------------------------------------------------------------
 Bước 6. Khởi động Admin / Dispatcher Web
------------------------------------------------------------------
Cách A - chạy trong Docker (đơn giản nhất):

    docker compose up -d --build dispatcher-web

Cách B - chạy trực tiếp trên máy (hot-reload nhanh hơn, cần Node >= 20):

    cd dispatcher-web
    npm install
    npm run dev

Mở http://localhost:5173 và đăng nhập:
    dispatcher@smartems.local / Smart@123      (điều phối viên)
    admin@smartems.local      / Smart@123      (quản trị)

Nếu web báo không kết nối được API, kiểm tra VITE_API_URL / VITE_WS_URL trong
dispatcher-web\.env có đúng cổng backend không, rồi:  docker compose restart dispatcher-web

------------------------------------------------------------------
 Bước 7. (Tùy chọn) Dựng OSRM - ETA theo đường thật
------------------------------------------------------------------
Bỏ qua bước này vẫn chạy được: ETA sẽ tính theo đường chim bay ở 30 km/h (backend trả
"source": "fallback"). Có OSRM thì ETA là thời gian lái xe thật ("source": "osrm") và bản đồ
vẽ đường đi thực tế.

Dữ liệu đường nằm ở docker\osrm\data\ (không đưa lên git), mỗi máy phải tự dựng, mất khoảng
2 phút. Vùng phủ: Đà Nẵng và lân cận (vĩ độ 15.85-16.30, kinh độ 107.85-108.50).

    # 7.1 Tải dữ liệu đường
    New-Item -ItemType Directory -Force docker\osrm\data | Out-Null
    cd docker\osrm\data
    $q = '[out:xml][timeout:300];(way["highway"](15.85,107.85,16.30,108.50);>;);out meta;'
    curl.exe -sS --max-time 300 --fail -o region.osm --data-urlencode "data=$q" https://overpass.kumi.systems/api/interpreter

    # 7.2 Dựng đồ thị định tuyến
    $v = "$((Get-Location).Path):/data"
    docker run --rm -v $v osrm/osrm-backend osrm-extract   -p /opt/car.lua /data/region.osm
    docker run --rm -v $v osrm/osrm-backend osrm-partition /data/region.osrm
    docker run --rm -v $v osrm/osrm-backend osrm-customize /data/region.osrm
    cd ..\..\..

    # 7.3 Khởi động và kiểm tra
    docker compose up -d osrm
    curl.exe "http://localhost:5000/route/v1/driving/108.2022,16.0544;108.2300,16.0700?overview=false"

Kết quả mong đợi: "code":"Ok", khoảng cách ~5 km.
Nếu máy chủ Overpass bận, thử: https://overpass.private.coffee/api/interpreter
Chi tiết và cách đổi vùng bản đồ: docker\osrm\README.md

Lưu ý: service osrm nằm trong docker-compose.yml, nên lệnh "docker compose up -d" (không
chỉ định tên dịch vụ) cũng sẽ cố bật nó. Khi CHƯA có dữ liệu ở trên, container osrm sẽ
khởi động thất bại/lặp lại - không ảnh hưởng các dịch vụ khác. Cách đơn giản là luôn chỉ
định tên dịch vụ như ở các bước 3, 4, 6.

------------------------------------------------------------------
 Bước 8. Chạy app mobile (Caller và Driver)
------------------------------------------------------------------
Hai app dùng chung một mã nguồn (mobile-app\src), chỉ khác nhau vai trò bị khóa:
  caller-app  chỉ cho tài khoản caller đăng nhập (bằng SỐ ĐIỆN THOẠI)
  driver-app  chỉ cho tài khoản driver đăng nhập (bằng EMAIL do admin cấp)

8.1 Cấu hình địa chỉ backend cho từng app

Mở mobile-app\caller-app\.env và mobile-app\driver-app\.env:

    EXPO_PUBLIC_MOCK_MODE=false
    EXPO_PUBLIC_API_URL=http://<ĐỊA-CHỈ>:8000/api/v1
    EXPO_PUBLIC_WS_URL=ws://<ĐỊA-CHỈ>:8000/ws
    EXPO_PUBLIC_GOOGLE_MAPS_API_KEY=

  Chạy trên                    <ĐỊA-CHỈ>
  ---------------------------  -------------------------------------------------
  Điện thoại thật + Expo Go    IP LAN của máy tính (xem bằng lệnh: ipconfig,
                               mục "IPv4 Address"). KHÔNG dùng localhost.
  Android emulator             10.0.2.2
  iOS Simulator / Expo web     localhost

  Đổi 8000 thành giá trị BACKEND_PORT nếu bạn đã đổi cổng backend.
  EXPO_PUBLIC_MOCK_MODE=true: app chạy hoàn toàn với dữ liệu giả, không cần backend
  (dùng để demo dự phòng khi mất mạng/backend).
  Google Maps API key có thể để trống, app vẫn chạy trong Expo Go.

Điện thoại thật không gọi được backend -> mở tường lửa (PowerShell chạy bằng Administrator):

    New-NetFirewallRule -DisplayName "SmartEMS API" -Direction Inbound -LocalPort 8000 -Protocol TCP -Action Allow

8.2 Cài thư viện và chạy (mỗi app một cửa sổ terminal riêng)

    # Terminal 1 - app Người gọi
    cd mobile-app\caller-app
    npm install
    npx expo start --port 8082

    # Terminal 2 - app Tài xế
    cd mobile-app\driver-app
    npm install
    npx expo start --port 8083

Quét mã QR hiện ra bằng app Expo Go trên điện thoại (hoặc nhấn "a" để mở Android emulator).
Với buổi demo đầy đủ nên dùng 2 điện thoại: máy 1 quét QR cổng 8082 (Caller), máy 2 quét QR
cổng 8083 (Driver).

8.3 Đăng nhập app
  - Caller: số điện thoại 0905123456 / Smart@123  (không có màn chọn vai trò)
  - Driver: driver1@smartems.local / Smart@123, sau đó BẬT công tắc "TRẠNG THÁI TRỰC".
    Bật trực sẽ: lấy xe được gán, đặt xe ở trạng thái sẵn sàng, mở luồng GPS (3 giây/lần).
    Tài xế không có nút đăng ký (tài khoản do admin cấp).

8.4 Nếu bạn sửa code mobile
Chỉ sửa trong mobile-app\src (KHÔNG sửa tay trong caller-app\src hay driver-app\src), rồi:

    powershell -File tools\sync_mobile_apps.ps1

Script sao chép mã nguồn sang 2 app và khóa vai trò cho từng app. Chạy "npm install" lại
nếu package.json thay đổi.


--------------------------------------------------------------------------------
 4. TÀI KHOẢN DEMO  (mật khẩu chung: Smart@123)
--------------------------------------------------------------------------------
  Vai trò      Đăng nhập                                    Dùng ở đâu
  -----------  -------------------------------------------  ------------------
  admin        admin@smartems.local                         Web
  dispatcher   dispatcher@smartems.local                    Web
               dispatcher2@smartems.local                   Web
  driver       driver1@smartems.local   (xe 43A-00001)       App Driver
               driver2@smartems.local   (xe 43A-00002)       App Driver
               driver3@smartems.local   (xe 43A-00003)       App Driver
  caller       số điện thoại 0905123456 hoặc 0905123457     App Caller

Caller đăng nhập bằng số điện thoại; app tự chuyển thành <sđt>@caller.smartems.app.


--------------------------------------------------------------------------------
 5. KIỂM TRA CÀI ĐẶT THÀNH CÔNG
--------------------------------------------------------------------------------
  [ ] docker compose ps            -> db (healthy), redis, backend, dispatcher-web: running
  [ ] http://localhost:8000/health -> {"status":"ok"}
  [ ] http://localhost:8000/docs   -> hiện Swagger UI
  [ ] http://localhost:5173        -> đăng nhập dispatcher@smartems.local được,
                                      bản đồ hiện các xe cứu thương ở Đà Nẵng
  [ ] Gửi thử một SOS không cần app Caller:
          powershell -File tools\send_test_sos.ps1
      (tự động điều phối mặc định BẬT: xe gần nhất được gán ngay, điện thoại tài xế
       đang trực sẽ reo sau 1-2 giây, web hiện ca mới theo thời gian thực)
  [ ] (nếu bật OSRM) gọi GET /api/v1/routing/route?origin=16.0544,108.2022&destination=16.0700,108.2300
      (cần token) trả về "source": "osrm"

Kịch bản demo đầy đủ: Caller bấm SOS -> Dispatcher thấy trên bản đồ -> hệ thống xếp hạng xe
-> xe được gán, điện thoại tài xế reo -> tài xế nhận -> vòng đời 9 trạng thái (REQUESTED,
ASSIGNED, DRIVER_ACCEPTED, EN_ROUTE, ARRIVED, TRANSPORTING, AT_HOSPITAL, RETURNING,
AVAILABLE) -> GPS xe chạy trên bản đồ -> đánh giá chuyến đi.

Chỉ có một điện thoại tài xế để demo: chạy  powershell -File tools\demo_one_driver.ps1
để chuyển các xe còn lại sang OFFLINE, hệ thống sẽ chỉ chọn xe đang mở app.
Mô phỏng GPS của một xe chạy theo đường thật:  python tools\gps_simulator.py --help
(cần: pip install httpx)


--------------------------------------------------------------------------------
 6. CHẠY BỘ TEST TỰ ĐỘNG
--------------------------------------------------------------------------------
Cần Docker đang chạy, backend đã lên và đã seed dữ liệu (bước 1-6), Node >= 22.

    pwsh -File tools\run_all_tests.ps1                 # chạy tất cả, ra một kết luận
    pwsh -File tools\run_all_tests.ps1 -Port 8001      # nếu đã đổi BACKEND_PORT
    pwsh -File tools\run_all_tests.ps1 -SkipBuilds     # chỉ test backend, nhanh hơn

Bộ test sẽ tự reset dữ liệu demo (seed_demo --reset). Các tầng test:

  backend\tests\unit            unit test: FSM, matching, schema (pytest, chạy trong Docker)
  tools\e2e_api_test.ps1        toàn bộ kịch bản demo qua REST
  tools\ws_realtime_test.mjs    WebSocket + độ trễ GPS (mục tiêu < 1.5 giây)
  tools\check_jsx_imports.js    bắt lỗi thiếu import trong web/mobile
  Build web + bundle mobile     bắt lỗi cú pháp
  backend\tests\load\locustfile.py   tải/stress: nhiều xe gửi GPS 1 Hz
        pip install locust
        locust -f backend\tests\load\locustfile.py --host http://localhost:8000

Chỉ chạy unit test:
    docker compose exec backend python -m pytest tests/unit -q

Hướng dẫn test thủ công và chi tiết từng tầng: tong_hop.md, Phần 5.


--------------------------------------------------------------------------------
 7. DỪNG / CHẠY LẠI / XÓA SẠCH DỮ LIỆU
--------------------------------------------------------------------------------
    docker compose stop                 # dừng tất cả, GIỮ dữ liệu
    docker compose up -d db redis backend dispatcher-web    # chạy lại (không cần seed lại)
    docker compose down                 # gỡ container, GIỮ dữ liệu (volume pgdata)
    docker compose down -v              # gỡ container VÀ XÓA SẠCH database

Sau "down -v" làm lại từ Bước 3 (db -> backend -> alembic upgrade head -> seed_demo).

Đổi nội dung .env: chạy  docker compose restart backend  (hoặc dispatcher-web) để áp dụng.
Đổi cổng BACKEND_PORT / WEB_PORT: chạy  docker compose up -d  để tạo lại container, và
nhớ sửa VITE_API_URL/VITE_WS_URL (web) cùng EXPO_PUBLIC_API_URL/EXPO_PUBLIC_WS_URL (mobile)
cho khớp cổng mới.

Chế độ triển khai giả lập production (nginx reverse proxy ở cổng 80):
    docker compose --profile prod up -d


--------------------------------------------------------------------------------
 8. LỖI THƯỜNG GẶP
--------------------------------------------------------------------------------
* "error during connect" / "docker daemon is not running"
    Docker Desktop chưa chạy. Mở Docker Desktop, đợi biểu tượng chuyển sang xanh.

* "port is already allocated" / "bind: address already in use"
    Cổng đã bị chương trình khác chiếm. Sửa BACKEND_PORT / WEB_PORT / OSRM_PORT trong .env
    gốc (vd BACKEND_PORT=8001), chạy lại docker compose up -d và cập nhật cổng trong
    dispatcher-web\.env và .env của 2 app mobile. Cổng 5432 (PostgreSQL) và 6379 (Redis)
    bị trùng nếu máy đang cài sẵn PostgreSQL/Redis - hãy tắt chúng.

* Docker Compose báo: unexpected character "»" in variable name
    File .env bị lưu có BOM. Lưu lại bằng VS Code (UTF-8, không BOM).

* Đăng nhập báo sai tài khoản/mật khẩu
    Chưa chạy seed. Làm Bước 5. Mật khẩu là Smart@123 (phân biệt hoa thường).

* Web tải được nhưng không đăng nhập được / không có dữ liệu / không realtime
    VITE_API_URL, VITE_WS_URL trong dispatcher-web\.env không khớp cổng backend.
    Sửa rồi: docker compose restart dispatcher-web  (và tải lại trang bằng Ctrl+F5).

* App mobile "Network request failed" / không kết nối
    - Đang dùng localhost trên điện thoại thật: phải dùng IP LAN của máy tính.
    - Điện thoại và máy tính khác mạng Wi-Fi.
    - Tường lửa chặn cổng backend: xem lệnh New-NetFirewallRule ở Bước 8.1.
    - Đổi .env xong phải khởi động lại Expo (Ctrl+C rồi npx expo start --port ...).

* Driver báo "chưa được gán xe"
    Chưa seed dữ liệu, hoặc tài khoản chưa được gán xe. Vào Admin Web -> Người dùng -> chọn
    xe ở cột "XE ĐƯỢC GÁN".

* Bấm SOS mà điện thoại tài xế không reo
    Tài xế phải đang BẬT công tắc "TRẠNG THÁI TRỰC" (xe ở trạng thái sẵn sàng). Có 5 xe
    seed nhưng chỉ xe của tài xế đang trực mới nhận được ca; dùng
    powershell -File tools\demo_one_driver.ps1 để demo với một điện thoại.

* Container osrm liên tục khởi động lại / ETA luôn là "fallback"
    Chưa dựng dữ liệu OSRM (Bước 7). Hệ thống vẫn chạy; hoặc tạm dừng nó:
    docker compose stop osrm

* Log backend có cảnh báo "SECRET_KEY is a placeholder"
    Chưa đổi SECRET_KEY trong backend\.env (Bước 2). Chỉ là cảnh báo, nhưng hãy đổi.

* "No module named pytest" khi chạy test
    docker compose build backend   rồi chạy lại.

* Test WebSocket báo thiếu WebSocket / fetch
    Node dưới 22. Cập nhật Node lên >= 22 (chỉ cần cho bước test này).


--------------------------------------------------------------------------------
 9. CẤU TRÚC THƯ MỤC
--------------------------------------------------------------------------------
  backend/            FastAPI: api -> services -> models; algorithms/ và domain/ là
                      logic thuần (matching, FSM). alembic/ là migration, scripts/ chứa
                      seed_demo.py và create_admin.py, tests/ là unit + load test.
  dispatcher-web/     React (Vite) Admin/Dispatcher: đăng nhập, bản đồ GIS, điều phối,
                      CRUD người dùng/xe/trạm/bệnh viện, thống kê.
  mobile-app/         src/ = mã nguồn mobile DUY NHẤT; caller-app/, driver-app/ = 2 app
                      sinh ra từ src/ bằng tools\sync_mobile_apps.ps1.
  database/           init.sql (bật PostGIS). Bảng tạo bởi Alembic, dữ liệu mẫu bởi
                      backend\scripts\seed_demo.py. (seed.sql đã lỗi thời.)
  docker/             nginx/ (reverse proxy), osrm/ (hướng dẫn + dữ liệu đường).
  tools/              script test, mô phỏng GPS, đồng bộ mobile, demo.
  docs/               ghi chú kiến trúc (architecture.md).
  .github/workflows/  CI: unit test backend + build web.
  *.docx, *.xlsx, *.pdf   tài liệu giao nộp của đồ án (kế hoạch, SRS, thiết kế, test...).


--------------------------------------------------------------------------------
 10. TÌNH TRẠNG HIỆN TẠI
--------------------------------------------------------------------------------
Đã làm: đăng nhập + phân quyền 4 vai trò; gửi/hủy/đánh giá SOS; engine xếp hạng xe
(PostGIS + OSRM + chấm điểm); tự động điều phối (mặc định bật, AUTO_DISPATCH trong
backend\.env; tắt bằng PUT /api/v1/stats/auto-dispatch {"enabled": false}); tài xế
nhận/từ chối, FSM 9 trạng thái; theo dõi GPS realtime qua WebSocket; tái điều động xe
đang quay về; CRUD người dùng/xe/trạm/bệnh viện; thống kê; nhật ký audit; web điều phối;
app Caller và Driver nối API thật.

Chưa làm: thông báo đẩy (Expo/FCM) khi app tắt; WebSocket nhiều worker (hiện chỉ chạy
1 worker uvicorn).
