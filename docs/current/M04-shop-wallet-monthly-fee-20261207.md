# M04 — Ví chủ quán, phí ghi nợ theo tháng, khuyến mãi tháng (backend, 07/12/2026)

Phạm vi: backend + API + tài liệu. **Chưa có giao diện app/Admin** (gói sau). Bản chạy thử, tinh chỉnh sau. Vùng tiền: cần Codex review trước merge.

Quyết định Owner 06/12/2026 (nguồn: giao việc của Lead). Baseline: [M04-R-10, M04-R-17, M04-R-18, M04-R-19](../baseline/requirements.md).

## 1. Quy tắc nghiệp vụ

**Quán**

1. Quán có ví chính riêng, nạp qua SePay như shipper (mã chuyển khoản `NAP` + 10 hex của yêu cầu, cùng quy tắc đối soát), tối thiểu nạp **100.000đ** (tham số `shop_topup_min_vnd`).
2. Phí nền tảng mỗi đơn **hoàn tất** được **ghi nợ** trong tháng (`shop_fee_accruals`, đúng một dòng cho mỗi đơn). Không giữ tiền lúc nhận đơn; đơn hủy / bị từ chối / thất bại không phát sinh nợ. **Không có số dư tối thiểu.**
3. Quán nhận đơn mới (bước `confirm` của đơn) theo **trần nợ** (Owner 17/12/2026, thay luật cũ "ví chính ≥ nợ tồn" và "(ví chính − nợ tồn) + khuyến mãi > phí tháng"). Ký hiệu: V = ví chính, K = khuyến mãi tháng còn lại, F = phí đã ghi nợ tháng hiện tại, T = nợ tồn, C = tham số `shop_debt_cap_vnd`. Nợ chưa có tiền đỡ `U = max(0, T + F − V − K)`. **C = 0 nghĩa là không giới hạn, luôn nhận** (mặc định). C > 0 thì từ chối với `SHOP_WALLET_DEBT_BLOCKED` (409) khi `U ≥ C`, nhận khi `U < C`. Quán không bị khóa chỉ vì thiếu tiền hay còn nợ tồn; nạp tiền (mục 1.5) làm U giảm nên mở lại. Mức khuyến mãi của tháng được chốt vào thùng ngay lần đầu dùng nó để xét nhận đơn và tất toán dùng lại đúng mức đó. Phí/đơn = 0, công tắc `SHOP_FEE_ENABLED` tắt (mặc định) hoặc đang trong cửa sổ `SHOP_FEE_FREE_UNTIL` thì **luôn nhận được**, trần C không áp dụng, không ghi `shop_fee_accruals` và không tạo/khóa ví; nạp tiền khi công tắc tắt hoặc đang trong cửa sổ `SHOP_FEE_FREE_UNTIL` không trừ nợ tồn T và không sinh `ARREARS_DEBIT`, nợ tồn (nếu có) chỉ hiển thị. Phí/đơn = 0 nhưng công tắc bật và ngoài cửa sổ free thì vẫn luôn nhận đơn, và nạp tiền vẫn trừ T theo quy tắc nạp trừ nợ. Cổng `confirm` kiểm miễn phí bằng giờ DB trước khi tạo, khóa hay tất toán ví; miễn phí thì trả nhận ngay, không chạm ví. `can_accept_orders` của `GET /v1/shop/me/wallet` dùng đúng quy tắc này. Phí chỉ ghi nợ khi đơn hoàn tất nên đơn đã nhận nhưng chưa hoàn tất chưa nằm trong F: hai lần `confirm` đồng thời sát trần cùng được nhận và U có thể vượt C tối đa một phí đơn cho mỗi đơn đang chạy.
4. Tất toán lúc **0h ngày 1 (Asia/Ho_Chi_Minh)**, làm **lazy** (lần chạm đầu của tháng mới: nhận đơn, hoàn tất đơn, đọc ví, tạo yêu cầu nạp; không cron). Mỗi tháng đã đóng, theo thứ tự: nợ = phí tháng + nợ tồn mang sang → trừ ví chính trước → thiếu thì trừ khuyến mãi tháng đó (đúng **một lần**, tối đa mức của thùng) → phần còn lại là **nợ tồn** (cộng vào lần tất toán kế tiếp). Nợ tồn được chào lại ví chính và khuyến mãi ở mỗi cuối tháng kể cả tháng không có đơn mới. Vì tất toán là lazy, lần chạm sau nhiều tháng vắng xử lý lần lượt từng tháng đã đóng kể từ kỳ tất toán cuối, mỗi tháng một bản ghi và một thùng khuyến mãi, dừng khi nợ về 0đ. **Nạp tiền trừ ngay nợ tồn** (Owner 17/12/2026): khi nạp thành công (SePay xác nhận), sau khi tất toán lazy các tháng đã đóng và cộng V, nếu T > 0 thì trừ ngay `min(T, V mới)` khỏi V để giảm T, trong CÙNG giao dịch với bút toán `TOPUP`. KHÔNG trừ F của tháng hiện tại (F chỉ tất toán cuối tháng). Sổ cái ghi thêm bút toán `ARREARS_DEBIT` (âm, ngay sau `TOPUP`, cùng giao dịch) kèm một dòng kiểm toán `shop_wallet_arrears_payments` (`topup_id` duy nhất nên SePay gửi trùng không trừ hai lần; lưu `amount_vnd`, `arrears_before_vnd`, `arrears_after_vnd`). Lần tất toán sau dùng T đã giảm. Ví dụ: T = 20.000, nạp 100.000 → V = 80.000, T = 0; nạp 10.000 → V = 0, T = 10.000.
5. Rút tiền ví quán: xem [mục 7](#7-rút-tiền-ví-quán-owner-07122026) (gói 2, 07/12/2026).

**Khuyến mãi (shipper và quán)**

- Mỗi tháng (giờ VN) mỗi ví **một thùng**, cấp lazy đúng mức cấu hình lúc đó (mặc định 0). Chỉ để trừ hoa hồng/phí. Không rút, không nạp, không cộng dồn: hết tháng thì mất, tháng mới cấp lại đúng mức.
- Mức hằng tháng của shipper và của quán, phí quán mỗi đơn và mức nạp tối thiểu quán cấu hình ở Web Admin (tham số hệ thống), mặc định 0 (nạp tối thiểu 100.000).

**Shipper (giữ như cũ, thêm khuyến mãi)**

- Điều kiện nhận đơn chỉ tính ví chính (`available ≥ hoa hồng`); khuyến mãi **không** tính. Hold lúc nhận đơn như hiện tại.
- Lúc đơn hoàn tất: hoa hồng trừ **khuyến mãi trước**, phần còn lại từ hold của ví chính, phần hold dư trả về khả dụng. Khuyến mãi phủ hết → không có bút toán `COMMISSION_DEBIT`.
- Hủy / trả đơn: release hold như cũ, **không** dùng khuyến mãi.
- `SHIPPER_FREE_UNTIL` (PR #522) giữ nguyên.

**Hoàn khuyến mãi cho shipper (mục D)**

- Đánh giá **một lần mỗi shipper mỗi tháng**, ở lần chạm tiền đầu tiên của tháng đó (lazy, không cron), dựa trên **tháng trước**: nếu shipper hoàn tất ≥ `shipper_promo_refund_min_orders` (mặc định 100) đơn trong tháng trước (mọi loại, kể cả Gọi ship), thì `refund = floor(P% × tổng hoa hồng tháng trước đã trả từ VÍ CHÍNH)` với `P = shipper_promo_refund_percent` (mặc định 10). Phần hoa hồng trả bằng khuyến mãi không được tính.
- Số tiền được cộng vào **thùng khuyến mãi của tháng mới** (cùng thùng với mức hằng tháng). Dòng `app.shipper_promo_refunds` (một dòng mỗi shipper mỗi tháng, append-only) là khóa idempotent: đánh giá lại không bao giờ cấp hai lần; cấp không đủ điều kiện được ghi là 0.
- Vì thùng chỉ có tác dụng khi có hoa hồng, việc cấp lúc lần chạm đầu tiên của tháng cho cùng kết quả như cấp lúc 00:00 ngày 1 cho mọi trường hợp dùng được.

**Công tắc**: `SHOP_FEE_ENABLED` (mặc định tắt): tắt thì trần nợ và thu nợ khi nạp tiền không áp dụng, quán luôn nhận đơn và `can_accept_orders` luôn `true`; bật lại giữa tháng thì phí đã ghi nợ được giữ nguyên, không mất và không ghi trùng. `SHOP_FEE_FREE_UNTIL` cho quán, cùng định dạng `SHIPPER_FREE_UNTIL` (ISO-8601 có múi giờ; rỗng = tắt; sai = startup dừng, chỉ nêu tên biến). Không có công tắc trong Web Admin.

## 2. Thiết kế dữ liệu và lý do

Migration `1799193600000_shop-wallet-monthly-fee.sql` (lớn hơn mọi migration hiện có; không sửa migration cũ; chỉ THÊM bảng và thay thế đúng hai hàm).

**Quyết định: bảng ví quán RIÊNG, không tổng quát hóa `driver_wallets`.** `driver_wallets` gắn cứng `driver_id` (UNIQUE FK `app.drivers`), và các FK ghép / hàm cổng của top-up, hold, rút tiền, điều chỉnh đều gọi tên bảng đó. Tổng quát hóa sẽ viết lại ràng buộc và trigger trên bảng tiền đang chạy thật. Bảng riêng giữ nguyên dữ liệu ví shipper đang chạy; mọi bất biến vẫn được giữ bằng DB:

| Bất biến | Cách giữ |
| --- | --- |
| Một ví một chủ | `shop_wallets.shop_id UNIQUE`; không xóa (trigger) |
| `0 ≤ balance` (quán không có hold) | CHECK |
| `balance = SUM(ledger)` | constraint trigger hoãn tới COMMIT (`shop_wallet_assert_invariants`) |
| Ledger chỉ ghi thêm, đánh số liên tục | trigger append-only + `shop_wallet_ledger_chain` |
| Mỗi topup đúng một bút toán, request CONFIRMED ⇔ có topup | FK + trigger hoãn |
| Mỗi `MONTH_DEBIT` bằng phần ví chính của đúng một tất toán | trigger hoãn |
| Mỗi `ARREARS_DEBIT` bằng đúng một dòng `shop_wallet_arrears_payments` của một topup (duy nhất theo topup), nằm sau bút toán `TOPUP` của topup đó | FK + unique + trigger hoãn (`shop_wallet_arrears_payment_assert`); khoản trừ phải bắt đầu từ T thật > 0 của ví đã khóa (trigger chèn), gắn với topup của CÙNG giao dịch, bằng min(T, V sau nạp) và để lại T đúng như đã ghi |
| Một phí cho một đơn | `shop_fee_accruals.order_id UNIQUE` |
| Một tất toán cho một ví một tháng (idempotent) | `UNIQUE (wallet_id, month_key)` |
| Thùng khuyến mãi: `0 ≤ used ≤ granted`, chỉ tăng, không xóa | CHECK + `promo_bucket_guard` |
| `used` bằng tổng đã dùng | trigger hoãn (Shipper: tổng `driver_promo_usages`; quán: tổng `from_promo_vnd` của tất toán) |
| Tiền bigint, ≤ 9007199254740991 | kiểu cột + CHECK |

**Hai hàm của ví shipper được thay thế** (cùng tên, cùng chữ ký): `wallet_ledger_source_gate` (nhánh `COMMISSION_DEBIT` chấp nhận `delta = −(hold − khuyến mãi đã dùng của đúng assignment đó)`) và `wallet_commission_capture_assert` (hold CAPTURED có đúng một debit bằng `hold − promo`, hoặc không có debit khi promo phủ hết; hold chưa CAPTURED không được có promo). Các nhánh khác của cổng giữ nguyên văn bản của migration rút tiền. Không có dòng khuyến mãi (mặc định 0) thì hành vi y như trước. Down của migration trả lại đúng hai thân hàm cũ.

Bảng mới: `wallet_fee_parameters` (+ `_changes`), `shop_wallets`, `shop_wallet_ledger_entries` (`TOPUP`, `MONTH_DEBIT`, từ 17/12/2026 thêm `ARREARS_DEBIT`), `shop_wallet_arrears_payments` (migration `1800230400000_shop-wallet-arrears-payment.sql`, chỉ thêm), `shop_wallet_topup_requests`, `shop_wallet_topups` (gộp bản ghi ngân hàng, định danh `(bank, tài khoản nhận, mã giao dịch)` duy nhất), `shop_fee_accruals`, `shop_wallet_settlements`, `shipper_promo_buckets`, `shop_promo_buckets`, `driver_promo_usages`, `shipper_promo_refunds` (mục D; ràng buộc `eligible` và `refund_vnd = floor(hoa hồng × P / 100)` được DB kiểm). Khóa tháng là ngày mùng 1 theo giờ VN (`YYYY-MM-01`).

Một giao dịch ngân hàng không được ghi có cho cả hai bên: trước khi ghi có quán, `ShopWalletService` kiểm cả sổ shipper (`wallet_bank_transactions`) và sổ quán; SePay inbox đã duy nhất theo sự kiện. Mã `NAP…` trùng giữa một yêu cầu shipper và một yêu cầu quán (va chạm 40 bit) → giữ cho Admin (`AMBIGUOUS_CODE`), không tự đoán.

## 3. Thứ tự khóa (không deadlock)

Khóa ví quán là khóa **cuối cùng** của mọi đường: `confirm` (user → session → shop → **order** → ví quán), hoàn tất đơn (driver → delivery → **order** → ví quán), nạp SePay (ví quán → request). Hoàn tất của shipper lấy thêm thùng khuyến mãi shipper sau khóa driver (và trước khóa ví shipper), không khóa ví quán.

Điểm gắn: `OrderShopService.confirm` (cổng nhận đơn); `OrderDeliveryAdapter.deliveryCompleted` (điểm duy nhất chuyển đơn sang COMPLETED, ghi nợ phí); `CommissionHoldService.captureCommission` (khuyến mãi shipper).

## 4. API

Quán (`SessionAuthGuard`, danh tính chỉ từ phiên; không route sửa số dư; rút tiền ở mục 7):

- `GET /v1/shop/me/wallet` → `balance_vnd`, `arrears_vnd`, `month`, `month_fees_vnd`, `owed_vnd` (= T + F), `available_after_debt_vnd` (= V − (T + F), có thể âm), `debt_cap_vnd`, `promo_remaining_vnd`, `fee_per_order_vnd`, `fee_free_now`, `can_accept_orders` (luật mục 1.3), `topup_min_vnd` (đọc cũng tất toán lazy).
- `GET /v1/shop/me/wallet/fee-accruals?limit=&cursor=` → `{ items: [{ order_id, fee_vnd, accrued_at, month }], next_cursor }`, mới nhất trước (`created_at`, `accrual_id` giảm dần), `limit` 1–`TOPUP_LIST_MAX_LIMIT` (mặc định như các danh sách nạp), cursor do máy chủ cấp; chỉ phí của quán trong phiên (`SessionAuthGuard`, danh tính chỉ từ phiên, không nhận shop id). `month` dạng `YYYY-MM`, `accrued_at` là thời điểm ghi nợ (ISO-8601).
- `GET /v1/shop/me/wallet/topup-receiving-accounts`, `GET|POST /v1/shop/me/wallet/topup-requests` (POST: `{amount_vnd}`, `Idempotency-Key`), `GET /v1/shop/me/wallet/topup-requests/:request_id`.

Admin: `GET|POST /v1/admin/system-settings/wallet-fees` (SYSTEM sửa, ADMIN đọc; version nhóm, change log, audit, outbox, như tham số ví shipper): `shipper_monthly_promo_vnd`, `shop_monthly_promo_vnd`, `shop_fee_per_order_vnd`, `shop_topup_min_vnd`, `shipper_promo_refund_min_orders` (N, mặc định 100, ≥ 1), `shipper_promo_refund_percent` (P, mặc định 10, 0–100), `shop_debt_cap_vnd` (C, mặc định 0 = không giới hạn, 0–1.000.000.000) và từ mục 7 `shop_withdrawal_min_vnd` (mặc định 50.000, ≥ 1). POST bắt buộc gửi đủ 11 khóa (6 khóa cũ, `shop_debt_cap_vnd` và 4 khóa nhắc nợ của [mục 8](#8-nhắc-quán-nạp-tiền-theo-mốc-nợ-owner-17122026)) cùng `expected_version`; `shop_withdrawal_min_vnd` là khóa thứ 8 và vẫn tùy chọn (thiếu thì giữ giá trị hiện tại). Web Admin có dòng chỉnh `shop_debt_cap_vnd`, 4 tham số nhắc nợ và 6 tham số cũ; chưa làm giao diện app.

Lỗi mới: `SHOP_WALLET_DEBT_BLOCKED` (409), `WALLET_FEE_PARAMETER_VERSION_CONFLICT` (409).

## 5. Vận hành

- Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration (ma trận ở `render-supabase-staging.md` và `04-check-runtime-grants.sql` đã thêm 11 bảng).
- Mặc định mọi mức = 0 và `SHOP_FEE_FREE_UNTIL` không đặt → triển khai không đổi hành vi cho đến khi SYSTEM cấu hình.
- Rollback: xem `ops/runbooks/vps-safe-update.md` (down bị từ chối khi đã có dòng tiền).

- Đối soát SePay: giao dịch API không đọc được không còn làm dừng cả lượt. Nó vào inbox `NEEDS_ADMIN` lý do `PAYLOAD_INVALID` kèm JSON gốc (tối đa 2.000 ký tự, bỏ số dư tài khoản), cursor đi tiếp và lượt đó vẫn ghi/cảnh báo `PAYLOAD_INVALID`. Ngày không có trong lịch hoặc ký tự NUL trong trường text cũng là không đọc được. Mốc cursor tiến chỉ đổi khi UUID thực sự đổi; sau 72 giờ có dòng (hoặc cursor đã có UUID) mà không tiến thì lượt chạy báo `CURSOR_STALLED`. Cột không đọc được được thay bằng giá trị giữ chỗ (ngân hàng/tài khoản `UNKNOWN`, số tiền 1đ, thời điểm chạy): Admin đối chiếu theo JSON gốc, không theo cột. Mã tham chiếu chỉ nằm trong JSON để webhook đọc được của cùng giao dịch vẫn ghi có.

## 6. Giới hạn đã biết / chưa làm

- Không có UI app; rút tiền ví quán xem mục 7; không có Admin xác nhận tay topup quán (chỉ SePay tự động; giao dịch không khớp vào hàng đợi Admin sẵn có, nhưng Admin chưa ghi có cho ví quán).
- Phí chỉ áp cho **đơn 11Food hoàn tất** (đường `orders`). Gọi ship / giao ship trực tiếp (`source = DIRECT`) chỉ tính **hoa hồng shipper**, **không** phát sinh phí quán và không bị cổng nhận đơn chặn (quyết định Owner).
- Tất toán tháng đã đóng luôn chạy dưới khóa ví **trước** khi cộng tiền nạp mới (webhook đầu tháng không dùng tiền vừa nạp trả phí tháng trước). Một giao dịch ngân hàng chỉ có một chủ: `app.wallet_bank_transaction_claims` do trigger của `wallet_bank_transactions` (shipper) và `shop_wallet_topups` (quán) chiếm nguyên tử.
- Backlog (Lead đã phân loại, chưa làm): mốc thời gian hoàn tất lệch 0h giữa đếm đơn và debit; ràng buộc DB chủ thùng = chủ hold của `driver_promo_usages`.
- Yêu cầu nạp quán không có hết hạn/hủy (chỉ PENDING → CONFIRMED).
- Tháng của khuyến mãi dùng lúc tất toán muộn (quán nghỉ nhiều tháng) cấp theo mức cấu hình tại lúc tất toán.
- **Web Admin chưa có dòng chỉnh 6 tham số ở mục E** (API `GET|POST /v1/admin/system-settings/wallet-fees` đã có; màn hình dùng API này sẽ là bước sau, cần Lead xác nhận có đưa vào PR này không).
- Hoàn khuyến mãi (mục D) chỉ được ghi khi shipper có lần chạm tiền trong tháng mới; không có lần chạm thì thùng tháng đó không được dùng nên không có gì để cấp.

## 7. Rút tiền ví quán (Owner 07/12/2026)

Migration `1799280000000_shop-wallet-withdrawal.sql`. Bản chạy thử; vùng tiền, cần Codex review trước merge. Chưa có giao diện app quán; Admin Web chỉ mở rộng tối thiểu.

**Quy tắc.** Ví chính có tiền nạp thì rút được; khuyến mãi (`shop_promo_buckets`) không bao giờ rút. Quán tạo yêu cầu rút, Admin chuyển khoản tay rồi ghi "đã chi"; quán hủy được khi còn PENDING (đã PROCESSING thì không).

1. **Mức tối đa** = `số dư ví chính − (nợ tồn + phí đã ghi nợ của tháng hiện tại)`, sau khi tất toán lazy các tháng đã đóng (luật của mục 1.4); không âm. Phần đang chờ rút đã bị trừ khỏi số dư lúc tạo nên đã nằm ngoài mức này. Khuyến mãi không được tính và không mở rộng mức. Quán không rút sạch để bỏ nợ.
2. **Tối thiểu mỗi lần** = tham số `shop_withdrawal_min_vnd` (mặc định 50.000đ; shipper không có tham số rút tối thiểu vì rút shipper là toàn bộ số dư khi đóng tài khoản).
3. **Trừ ngay khi tạo, không dùng held** (lý do): sổ cái quán không có hold, và tất toán tháng chạy lazy trong giao dịch khác, lấy đúng số dư ví lúc đó. Bút toán `WITHDRAW_DEBIT` lúc tạo giữ nguyên các bất biến #560 (`balance ≥ 0`, sổ cái chỉ thêm, `balance = SUM(ledger)`) không cần cột mới, và tất toán không bao giờ chạm tiền đã hứa cho một lệnh chi. Hoàn tiền bằng `WITHDRAW_REFUND` khi quán hủy hoặc Admin giải quyết `CONFIRMED_NOT_SENT_FINAL`. PAID chỉ ghi nhận giao dịch chi (không trừ lần hai).
4. **Tài khoản ngân hàng quán** (`shop_bank_accounts`, như `driver_bank_accounts`): lưu cần OTP SMS tới số điện thoại của chính tài khoản chủ quán (cơ chế #561, purpose riêng `SHOP_BANK` từ G3 (trước đó dùng chung `DRIVER_BANK`), digest dùng miền riêng `11ship.auth.shop-bank.binding.v1` nên mã của shipper không dùng được cho quán và ngược lại), mã gắn với nội dung (ngân hàng, số, chủ tài khoản): đổi nội dung = mã mới (`BANK_OTP_MISMATCH`). Chủ tài khoản khớp tên hồ sơ của chủ quán (`customer_profiles.full_name`, cùng luật so tên của shipper) thì tự `VERIFIED`; khác, hoặc chủ quán chưa có tên hồ sơ, thì `UNVERIFIED` chờ Admin. `UNVERIFIED`/`REJECTED` không rút được. Không cho lưu khi còn yêu cầu rút chưa xong (`SHOP_WITHDRAWAL_OPEN`).
5. **Yêu cầu rút** (`shop_wallet_withdrawals`): bản chụp ngân hàng bất biến lúc tạo (DB chặn sửa); trạng thái `PENDING → PROCESSING → PAID | RECONCILIATION`, `PENDING → CANCELLED (CANCELLED_BY_SHOP)`, `RECONCILIATION → PAID | CANCELLED (CONFIRMED_NOT_SENT_FINAL)`. Admin bắt đầu xử lý bị từ chối `BANK_SNAPSHOT_STALE` nếu ngân hàng quán đã đổi sau khi tạo (quán hủy rồi tạo lại).
6. **Sổ chi, không ghi trùng**: lệnh chi nằm ở `shop_wallet_withdrawal_payouts`; định danh (ngân hàng, tài khoản hệ thống, mã giao dịch) được chiếm trong `wallet_bank_transaction_claims` với chủ `SHOP_OUT`, nên một giao dịch đã ghi cho shipper, quán nạp hay lệnh chi khác đều bị từ chối `BANK_TRANSACTION_ALREADY_RECORDED` và cả lệnh Admin rollback. Không ghi vào `wallet_bank_transactions` của shipper vì bảng đó gắn FK cứng tới `wallet_withdrawals`.

**API quán** (`SessionAuthGuard`, chỉ principal; không nhận shop id, wallet id hay trạng thái từ client; ghi cần `Idempotency-Key`): `GET /v1/shop/me/wallet/bank`, `POST .../bank/otp` (có `Idempotency-Key`), `POST .../bank/otp/verify`, `PUT .../bank`; `GET .../withdrawal-options`, `GET|POST .../withdrawals`, `GET .../withdrawals/:id`, `POST .../withdrawals/:id/cancel` (`{expected_version}`).

**API Admin** (`/v1/admin/finance`, cùng quyền `wallet.read` / `wallet.withdrawal.process|confirm|reconcile` và cùng thân yêu cầu như rút tiền shipper; hiện SYSTEM có đủ quyền): `GET shop-withdrawals`, `GET shop-withdrawals/:id`, `POST shop-withdrawals/:id/start-processing|mark-paid|report-reconciliation|reconcile`; `GET shop-bank-accounts/unverified`, `POST shop-bank-accounts/:shop_id/verify|reject` (cần `wallet.withdrawal.process`, quyết định trên đúng `version_token` đã đọc). Mỗi lệnh ghi có audit và outbox (`shop.wallet.withdrawal.changed.v1`, `shop.bank.changed.v1`).

**Lỗi mới**: `SHOP_BANK_NOT_FOUND` (404), `SHOP_WITHDRAWAL_OPEN` (409); còn lại dùng lại mã rút tiền của shipper.

**Vận hành.** Áp lại `ops/selfhosted/02-runtime-grants.sql` sau migration (4 bảng mới). Down bị từ chối khi đã có dòng bank/rút/chi. Chưa có UI app quán; Admin Web chưa có màn hình duyệt ngân hàng quán.

**Đóng/xóa tài khoản quán (Backlog ví G3, 07/12/2026)**: chủ quán KHÔNG đóng/xóa được tài khoản khi bất kỳ quán mình sở hữu còn: số dư ví, nợ tồn (`arrears_vnd`), phí tháng chưa tất toán (bản ghi `shop_fee_accruals` của tháng chưa có `shop_wallet_settlements`, kể cả tháng đang mở), yêu cầu rút chưa kết thúc (PENDING, PROCESSING, RECONCILIATION), hoặc yêu cầu nạp PENDING được tạo trong 24 giờ gần nhất. Yêu cầu nạp cũ hơn không giữ tài khoản; tiền đến cho ví mà chủ quán đã ẩn danh hoặc đang khóa vì yêu cầu xóa thì không ghi có, vào hàng đợi Admin `NEEDS_ADMIN` lý do `SHOP_OWNER_ACCOUNT_CLOSED`. Thực thi ở `AccountDeletionService` (xác nhận xóa bằng mật khẩu), `AccountErasureService` (pre-check blocker `SHOP_WALLET_OPEN` + OTP) và `AccountDeletionFinalizer` (kiểm lại dưới khóa; còn tiền thì chờ, mục `SHOP_WALLET`). Đọc dưới khóa quán rồi ví quán (ví quán khóa cuối). Lỗi mới: `SHOP_WALLET_NOT_SETTLED` (409). Tổng số mã lỗi ghim trong test: 251.

**Backlog ví G3 (một PR, không đổi nghiệp vụ)**: (2) tháng rỗng không tạo bản ghi tất toán; (3) phí đơn dùng đúng `orders.ended_at` làm mốc (không đọc đồng hồ lần hai), tháng đã tất toán thì ghi vào tháng đang mở; (4)(13) trần số dư kiểm TRƯỚC khi tất toán, hoàn vượt trần báo `TOPUP_WALLET_LIMIT_EXCEEDED`; (5) mức khuyến mãi tháng được đóng băng trong bucket, kể cả mức 0; (7) tổng quan và tạo yêu cầu nạp đọc giờ DB một lần SAU khóa ví; (9) trùng claim giao dịch ngân hàng (unique violation, mã `BANK_TRANSACTION_ALREADY_CLAIMED`) là trùng hợp lệ ở đường Admin xác nhận nạp, SePay (shipper và quán) và chi Admin; (10) `POST /v1/shop/me/wallet/bank/otp` nhận `Idempotency-Key` (cùng khóa và cùng nội dung = trả lại challenge đầu, không tạo OTP/SMS thứ hai; khóa này nay là bắt buộc); (11) OTP ngân hàng quán dùng purpose riêng `SHOP_BANK` (shipper vẫn `DRIVER_BANK`): challenge/proof không dùng chéo, yêu cầu mới của vai này không vô hiệu challenge của vai kia.

**API shipper chỉ đọc (G3 mục 14)**: `GET /v1/driver/wallet` thêm vào object `wallet`: `promo_remaining_vnd` (khuyến mãi còn lại của tháng hiện tại = bucket `granted − used`, 0 khi tháng chưa có bucket) và `promo_refund_this_month_vnd` (tiền hoàn khuyến mãi đã ghi cho tháng này trong `shipper_promo_refunds`, 0 khi chưa có). Chỉ đọc: không tạo bucket, không tính lại hoàn; tháng theo giờ Việt Nam từ đồng hồ DB.

## 8. Nhắc quán nạp tiền theo mốc nợ (Owner 17/12/2026)

Migration `1800316800000_shop-debt-reminder.sql` (chỉ thêm). Vùng tiền và thông báo: cần Codex review trước merge. Tính năng mở rộng, **mặc định TẮT**, bật ở Web Admin, không cần build lại app. Chưa có giao diện app hiển thị (gói sau).

**Tham số** (nhóm `wallet-fees`, cùng version nhóm, change log, audit, outbox như `shop_debt_cap_vnd`; POST bắt buộc đủ 4 khóa mới): `shop_debt_reminder_enabled` (0/1, mặc định 0), `shop_debt_reminder_level_1_vnd`, `shop_debt_reminder_level_2_vnd`, `shop_debt_reminder_level_3_vnd` (0 đến 1.000.000.000, mặc định 0 = mốc không dùng). Mốc lớn hơn 0 phải tăng dần nghiêm ngặt theo thứ tự 1, 2, 3; mốc 0 có thể nằm giữa. Backend và Web Admin cùng kiểm.

**Khi nào gửi.** Ký hiệu như mục 1.3: `U = max(0, T + F − V − K)`, K của thùng tháng hiện tại (chưa có thùng thì dùng mức cấu hình sẽ được cấp).
- Mức hiện tại `L(U)` là mốc cao nhất đang dùng mà `U ≥ mốc`. Bảng `shop_debt_reminder_state` (một dòng cho mỗi ví quán, tạo khi cần) giữ `last_level` (mốc đã nhắc), `notify_seq` (đếm lần nhắc, dùng làm khóa chống trùng), `last_notified_at`.
- `L > last_level`: gửi **một** push cho mốc `L` (kể cả khi vượt nhiều mốc cùng lúc, nên bật giữa tháng chỉ bắn mốc cao nhất đang vượt), ghi `last_level = L`, `notify_seq + 1`. `L = last_level`: không gửi. `L < last_level` (nạp tiền hoặc tất toán làm U giảm): chỉ hạ `last_level = L`, không gửi, nên lần vượt lại sau đó nhắc lại đúng một lần.
- Điểm gắn, tất cả trong CÙNG giao dịch với thay đổi tiền và dưới khóa ví quán (khóa cuối): sau `accrueForCompletedOrder` khi dòng phí mới được ghi (hoàn tất lặp lại không ghi, nên không nhắc), sau nạp tiền SePay (hạ mốc), và cuối tất toán lazy khi có ít nhất một tháng được tất toán. Không có điểm gắn riêng trong `confirm`; tuy vậy lần chạm đầu tiên của tháng có thể là `confirm` và tất toán lazy chạy ngay trong đó (đã vốn khóa ví), khi đó nhắc sau tất toán được ghi trong giao dịch đó.
- Sau tất toán nếu `T > 0`: một push kèm số `T` (khóa chống trùng theo ví và tháng), và `last_level` được đặt theo `L(U)` mà không gửi thêm push mốc để quán không nhận hai tin giống nhau.
- Công tắc nhắc tắt, `SHOP_FEE_ENABLED` tắt hoặc đang trong cửa sổ `SHOP_FEE_FREE_UNTIL` (kiểm bằng `ShopFeeFreeWindow.isFreeAt`): không gửi, không đọc hay ghi trạng thái nhắc, không chạm ví.

**Gửi qua hệ thống thông báo hiện có.** Dòng outbox `shop.wallet.debt_reminder.v1` ghi cùng giao dịch (`kind` `LEVEL` hoặc `SETTLEMENT`, `amount_vnd` chặn ở `9007199254740991`, `blocked` khi phí mỗi đơn > 0, `C > 0` và `U ≥ C`, cùng điều kiện với cổng nhận đơn). `NotificationEventService` tạo thông báo loại `SHOP_DEBT_REMINDER` (nhóm `WALLET_PROFILE`, đích `WALLET_TXN` là ví quán, ứng dụng FOOD) cho chủ quán và xếp push qua `NotificationPushQueue`. Khóa chống trùng: `shop-debt:LEVEL:<ví>:<notify_seq>` hoặc `shop-debt:SETTLEMENT:<ví>:<tháng>`, nên outbox gửi lại không tạo thông báo hay push thứ hai. Nội dung dùng "phí dịch vụ", nêu số tiền cần nạp (bằng `U`; với tin sau tất toán bằng `T`); khi `blocked` nêu rõ quán bị chặn nhận đơn mới. Phí mỗi đơn = 0 thì tin nhắc không có câu bị chặn vì cổng vẫn cho nhận đơn.

**Giới hạn.** Nạp tiền không đổi `U` ở phần trừ nợ tồn (T và V cùng giảm), nên số cần nạp để `U = 0` đúng bằng `U`. Rút tiền không làm `U` tăng (mức rút tối đa giữ V ≥ T + F). Tin đã vào outbox trước khi tắt công tắc vẫn được gửi. Hoàn tất đơn qua `deliveryCompleted` vẫn là điểm ghi phí duy nhất.
