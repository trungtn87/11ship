
GRANT EXECUTE ON FUNCTION app.purge_app_user(uuid) TO ship11_app;
GRANT EXECUTE ON FUNCTION app.anonymize_app_user(uuid, text) TO ship11_app;

GRANT EXECUTE ON FUNCTION app.next_shipper_code() TO ship11_app;

GRANT EXECUTE ON FUNCTION app.next_complaint_code() TO ship11_app;

GRANT EXECUTE ON FUNCTION app.shop_display_order(uuid) TO ship11_app;
GRANT EXECUTE ON FUNCTION app.shop_display_delivery(uuid) TO ship11_app;

GRANT EXECUTE ON FUNCTION app.next_business_message_sequence() TO ship11_app;
GRANT EXECUTE ON FUNCTION app.next_shop_entitlement_sequence() TO ship11_app;

GRANT EXECUTE ON FUNCTION app.purge_unreferenced_route_snapshots(interval) TO ship11_app;
GRANT EXECUTE ON FUNCTION app.purge_stale_shipper_locations() TO ship11_app;
GRANT EXECUTE ON FUNCTION app.purge_expired_client_device_proofs(integer) TO ship11_app;
