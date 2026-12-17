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
SELECT to_regclass('app.shop_wallets') IS NOT NULL AS has_shop_wallets_table, to_regclass('app.shop_wallet_ledger_entries') IS NOT NULL AS has_shop_ledger_table \gset
SELECT :'has_shop_wallets_table' <> :'has_shop_ledger_table' AS shop_tables_partial \gset
\if :shop_tables_partial
DO $$ BEGIN RAISE EXCEPTION 'SHOP_WALLET_TABLES_INCOMPLETE: only one of app.shop_wallets and app.shop_wallet_ledger_entries exists'; END $$;
\endif
SELECT :'has_shop_wallets_table' AS has_shop_wallets \gset
\if :has_shop_wallets
SELECT 'shop_wallets|' || count(*) FROM app.shop_wallets;
SELECT 'shop_wallet_ledger_entries|' || count(*) FROM app.shop_wallet_ledger_entries;
SELECT 'shop_ledger_wallet_difference_vnd|' || (COALESCE((SELECT sum(delta_vnd) FROM app.shop_wallet_ledger_entries), 0) - COALESCE((SELECT sum(balance_vnd) FROM app.shop_wallets), 0));
SELECT 'shop_wallet_balance_vs_last_ledger_row_mismatches|' || count(*) FROM app.shop_wallets w JOIN LATERAL (SELECT l.balance_after_vnd FROM app.shop_wallet_ledger_entries l WHERE l.wallet_id = w.wallet_id ORDER BY l.sequence_no DESC LIMIT 1) last_row ON true WHERE w.balance_vnd <> last_row.balance_after_vnd;
SELECT 'shop_wallet_ledger_sum_vs_balance_mismatches|' || count(*) FROM app.shop_wallets w WHERE COALESCE((SELECT sum(l.delta_vnd) FROM app.shop_wallet_ledger_entries l WHERE l.wallet_id = w.wallet_id), 0) <> w.balance_vnd;
\else
SELECT 'shop_wallets|0';
SELECT 'shop_wallet_ledger_entries|0';
SELECT 'shop_ledger_wallet_difference_vnd|0';
SELECT 'shop_wallet_balance_vs_last_ledger_row_mismatches|0';
SELECT 'shop_wallet_ledger_sum_vs_balance_mismatches|0';
\endif
SELECT 'orders|' || count(*) FROM app.orders;
SELECT 'deliveries|' || count(*) FROM app.deliveries;
SELECT 'open_holds|' || count(*) FROM app.wallet_holds WHERE status = 'ACTIVE';
