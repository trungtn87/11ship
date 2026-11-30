-- 01-report-reader.sql — role CHỈ ĐỌC cho báo cáo cuối ngày (ops/report/report.mjs). Không chứa bí mật.
-- Owner chạy MỘT LẦN trên VPS, với tài khoản migration (chủ schema app), vào database ship11_staging:
--
--   psql "host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full sslrootcert=<ca.crt>" \
--        -v ON_ERROR_STOP=1 -f 01-report-reader.sql
--
-- Sau đó đặt mật khẩu cho role bằng lệnh psql \password (mật khẩu không nằm trong file này):
--   \password ship11_report
--
-- Chỉ SELECT trên đúng các bảng report.sql đọc. Không INSERT/UPDATE/DELETE/TRUNCATE, không sequence, không quyền trên app.pgmigrations.
-- Nếu report.sql đổi bảng, thêm dòng GRANT SELECT tương ứng ở đây trong cùng thay đổi (tests/ops-report kiểm tra điều này).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_report') THEN
    CREATE ROLE ship11_report LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
  END IF;
END
$$;

-- Mọi phiên của role này là chỉ đọc theo mặc định, có trần thời gian truy vấn.
ALTER ROLE ship11_report SET default_transaction_read_only = on;
ALTER ROLE ship11_report SET statement_timeout = '5s';

GRANT CONNECT ON DATABASE ship11_staging TO ship11_report;
GRANT USAGE ON SCHEMA app TO ship11_report;

GRANT SELECT ON app.orders TO ship11_report;
GRANT SELECT ON app.wallet_ledger_entries TO ship11_report;
GRANT SELECT ON app.wallet_topups TO ship11_report;
GRANT SELECT ON app.sepay_transfer_inbox TO ship11_report;
GRANT SELECT ON app.wallet_withdrawals TO ship11_report;
GRANT SELECT ON app.delivery_assignments TO ship11_report;
GRANT SELECT ON app.sms_jobs TO ship11_report;
GRANT SELECT ON app.sms_gateway_devices TO ship11_report;
GRANT SELECT ON app.ops_incidents TO ship11_report;
GRANT SELECT ON app.ops_backup_reports TO ship11_report;
GRANT SELECT ON app.ops_deploys TO ship11_report;
GRANT SELECT ON app.users TO ship11_report;
