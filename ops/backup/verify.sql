\pset tuples_only on
\pset format unaligned
SELECT to_regclass('app.pgmigrations') IS NOT NULL AS has_app_migrations \gset
SELECT to_regclass('public.pgmigrations') IS NOT NULL AS has_public_migrations \gset
\if :has_app_migrations
SELECT 'schema_version|' || COALESCE((SELECT name FROM app.pgmigrations ORDER BY id DESC LIMIT 1), 'NONE');
\elif :has_public_migrations
SELECT 'schema_version|' || COALESCE((SELECT name FROM public.pgmigrations ORDER BY id DESC LIMIT 1), 'NONE');
\else
SELECT 'schema_version|NONE';
\endif
SELECT 'users|' || count(*) FROM app.users;
SELECT 'audit_logs|' || count(*) FROM app.audit_logs;
SELECT 'wallet_ledger_entries|' || count(*) FROM app.wallet_ledger_entries;
SELECT 'wallets|' || count(*) FROM app.driver_wallets;
SELECT 'ledger_wallet_difference_vnd|' || (COALESCE((SELECT sum(delta_vnd) FROM app.wallet_ledger_entries), 0) - COALESCE((SELECT sum(balance_vnd) FROM app.driver_wallets), 0));
SELECT 'orders|' || count(*) FROM app.orders;
SELECT 'deliveries|' || count(*) FROM app.deliveries;
SELECT 'open_holds|' || count(*) FROM app.wallet_holds WHERE status = 'ACTIVE';
