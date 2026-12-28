
export const APP_ERROR_DEFINITIONS = {
  MARKET_STORAGE_UNAVAILABLE: { status: 503, message: 'Dữ liệu Chợ tạm thời chưa sẵn sàng. Vui lòng thử lại sau.' },
  MARKET_BANNED_TERM: { status: 400, message: 'Nội dung tin có từ bị cấm.' },
  MARKET_BLOCKED: { status: 409, message: 'Tin đã bị quản trị viên gỡ.' },
  MARKET_CLOSED: { status: 409, message: 'Chợ đang tạm đóng.' },
  MARKET_UNAVAILABLE: { status: 409, message: 'Tin hoặc đơn không còn khả dụng.' },
  MARKET_USE_BY: { status: 409, message: 'Thời hạn sử dụng không đủ để giao hàng.' },
  MARKET_ADDRESS: { status: 400, message: 'Chọn địa chỉ có ghim trong khu vực phục vụ.' },
  MARKET_LIMIT: { status: 429, message: 'Đã đạt giới hạn đăng tin trong ngày.' },
  BUSINESS_CHAT_RATE_LIMITED: { status: 429, message: 'Gửi tin nhắn quá nhanh. Vui lòng chờ một phút.' },
  MENU_VISIBLE_LIMIT_REACHED: { status: 409, message: 'Đã đạt giới hạn món hiển thị. Ẩn bớt món hoặc liên hệ quản trị để mở rộng thực đơn.' },
  BUSINESS_PUSH_NOT_CONFIGURED: { status: 503, message: 'Thông báo đẩy chưa được cấu hình. Vẫn có thể xem danh sách chờ.' },
  BUSINESS_REQUEST_NOT_FOUND: { status: 404, message: 'Không tìm thấy yêu cầu thanh toán.' },
  BUSINESS_REQUEST_CLOSED: { status: 409, message: 'Yêu cầu đã kết thúc. Không thể gửi thêm tin nhắn.' },
  IDEMPOTENCY_KEY_REQUIRED: { status: 400, message: 'Idempotency-Key header is required' },
  INVALID_IDEMPOTENCY_KEY: { status: 400, message: 'Idempotency-Key is invalid' },
  IDEMPOTENCY_KEY_REUSED: {
    status: 409,
    message: 'Idempotency-Key was already used with a different request',
  },
  IDEMPOTENCY_BUSY: {
    status: 409,
    message: 'A request with this Idempotency-Key is already in progress',
  },
  IDEMPOTENCY_REPLAY_EXPIRED: {
    status: 409,
    message: 'The replay window for this Idempotency-Key has expired',
  },
  IDEMPOTENCY_KEY_UNAVAILABLE: {
    status: 503,
    message: 'Idempotency protection is temporarily unavailable',
  },
  TRANSACTION_OUTCOME_UNKNOWN: {
    status: 503,
    message: 'The outcome of the operation could not be determined',
  },

  LOGIN_RATE_LIMITED: { status: 429, message: 'Too many login attempts; try again later' },
  INVALID_PHONE: { status: 400, message: 'The phone number is not valid' },
  OTP_INVALID: { status: 400, message: 'The verification code is not correct' },
  OTP_EXPIRED: { status: 400, message: 'The verification code has expired' },
  OTP_ALREADY_USED: { status: 409, message: 'The verification code was already used' },
  OTP_RATE_LIMITED: {
    status: 429,
    message: 'Too many verification requests or attempts; try again later',
  },
  OTP_LOCKED: { status: 429, message: 'Too many wrong verification codes; request a new code' },
  OTP_POLICY_VERSION_CONFLICT: { status: 409, message: 'The SMS OTP settings were changed by another request' },
  PHONE_ALREADY_REGISTERED: { status: 409, message: 'This phone number is already registered' },
  ACCOUNT_RECOVERY_AVAILABLE: { status: 409, message: 'This account can be recovered with phone verification' },
  VERIFICATION_PROOF_INVALID: { status: 400, message: 'The verification proof is not valid' },
  VERIFICATION_PROOF_USED: { status: 409, message: 'The verification proof was already used' },
  VERIFICATION_PURPOSE_MISMATCH: {
    status: 400,
    message: 'The verification was issued for a different purpose',
  },
  CURRENT_PASSWORD_INVALID: { status: 400, message: 'The current password is not correct' },
  INVALID_CREDENTIALS: { status: 401, message: 'The phone number or password is not correct' },
  ACCOUNT_DISABLED: { status: 403, message: 'This account is disabled' },
  ROLE_NOT_AVAILABLE: { status: 403, message: 'The requested role is not available' },
  ZALO_ORDERING_DISABLED: { status: 403, message: 'Ordering through Zalo is not available' },
  ZALO_NOT_CONFIGURED: { status: 503, message: 'Zalo sign-in is not configured' },
  ZALO_TOKEN_INVALID: { status: 401, message: 'The Zalo tokens are not valid' },
  ZALO_UNAVAILABLE: { status: 503, message: 'Zalo could not be reached; try again shortly' },
  ZALO_LINK_PASSWORD_REQUIRED: { status: 409, message: 'This phone number already has an account; its password is needed to link Zalo' },
  ZALO_LINK_CONFLICT: { status: 409, message: 'The Zalo account could not be linked; try again' },
  ZALO_SESSION_FORBIDDEN: { status: 403, message: 'This Zalo session cannot use this operation' },
  SESSION_INVALID: { status: 401, message: 'The session is not valid' },
  SESSION_REVOKED: { status: 401, message: 'The session was revoked' },
  SESSION_EXPIRED: { status: 401, message: 'The session has expired' },
  AUTH_REGISTRATION_UNAVAILABLE: {
    status: 503,
    message: 'Registration and phone verification are temporarily unavailable',
  },

  GATEWAY_UNAUTHORIZED: { status: 401, message: 'The gateway credential is not valid' },
  GATEWAY_JOB_NOT_FOUND: { status: 404, message: 'The job was not found for this gateway attempt' },
  GATEWAY_ACK_CONFLICT: { status: 409, message: 'The job already has a different final result' },
  GATEWAY_CLAIM_CONFLICT: { status: 409, message: 'The claim request ID was already used by a different device' },

  SHOP_ONBOARDING_EXISTS: { status: 409, message: 'A shop profile already exists for this account' },
  SHOP_PROFILE_INCOMPLETE: { status: 409, message: 'The shop profile is not ready to be completed' },
  INVALID_SERVICE_AREA: { status: 400, message: 'The service area is not valid' },
  SERVICE_AREA_NOT_FOUND: { status: 404, message: 'The service area was not found' },
  SERVICE_AREA_CODE_CONFLICT: { status: 409, message: 'A service area with this code already exists' },
  SERVICE_AREA_IMPACT_CONFIRM_REQUIRED: { status: 409, message: 'This change affects shops or open work and must be confirmed' },
  PICKUP_OUTSIDE_SERVICE_AREA: { status: 400, message: 'The pickup point is outside the selected service area' },
  VERSION_CONFLICT: { status: 409, message: 'The resource was changed by another request' },

  DRIVER_PROFILE_EXISTS: { status: 409, message: 'A driver profile already exists for this account' },
  DRIVER_PENDING_APPROVAL: { status: 403, message: 'The driver profile is waiting for approval' },

  DRIVER_NOT_FOUND: { status: 404, message: 'The Shipper was not found' },
  DRIVER_STATE_CONFLICT: { status: 409, message: 'The Shipper profile is not in a state that allows this action' },
  DRIVER_PROFILE_LOCKED: { status: 409, message: 'This part of the Shipper profile can no longer be changed here' },
  DRIVER_PROFILE_INCOMPLETE: { status: 409, message: 'The Shipper profile is missing required information' },
  BANK_OTP_MISMATCH: { status: 409, message: 'The bank account changed after the verification code was sent; request a new code' },
  DRIVER_BANK_NOT_VERIFIED: { status: 409, message: 'The bank account has not been verified' },
  DRIVER_FUNDING_REQUIRED: { status: 409, message: 'The Shipper needs the initial funding before the profile can be approved' },
  DRIVER_NOT_ACTIVE: { status: 409, message: 'The Shipper is not active' },
  DRIVER_WALLET_NOT_READY: { status: 409, message: 'The wallet does not meet the conditions to take orders' },
  DRIVER_LOCATION_NOT_READY: { status: 409, message: 'The Shipper has no current position to take orders with' },
  DRIVER_HAS_ACTIVE_WORK: { status: 409, message: 'The Shipper still has deliveries in progress' },
  DRIVER_WALLET_NOT_SETTLED: { status: 409, message: 'The wallet balance must be settled first' },
  DRIVER_SELF_ACTION_FORBIDDEN: { status: 403, message: 'An administrator cannot perform this action on their own Shipper profile' },
  ADMIN_ACCESS_NOT_FOUND: { status: 404, message: 'The administrator account to manage was not found' },
  ADMIN_ACCESS_VERSION_CONFLICT: { status: 409, message: 'The administrator was changed by another request' },
  ADMIN_ACCESS_STATE_CONFLICT: { status: 409, message: 'The administrator is not in a state that allows this action' },
  REPORT_EXPORT_LIMIT: { status: 409, message: 'Too many report exports are already waiting or running' },
  REPORT_EXPORT_NOT_FOUND: { status: 404, message: 'The report export was not found' },
  REPORT_EXPORT_NOT_READY: { status: 409, message: 'The report export is not finished or did not succeed' },
  REPORT_EXPORT_EXPIRED: { status: 409, message: 'The report export file has expired' },
  BACKUP_RUN_OPEN: { status: 409, message: 'A backup is already queued or running' },
  RESTORE_BACKUP_NOT_FOUND: { status: 404, message: 'The backup to restore from was not found' },
  RESTORE_BACKUP_NOT_USABLE: { status: 409, message: 'Only a finished, encrypted and verified backup can be restored' },
  RESTORE_REQUEST_OPEN: { status: 409, message: 'A restore request is already open' },
  RESTORE_REQUEST_NOT_FOUND: { status: 404, message: 'The restore request was not found' },
  RESTORE_REQUEST_STATE_CONFLICT: { status: 409, message: 'The restore request was changed or can no longer be cancelled' },
  FINANCE_ADMIN_NOT_FOUND: { status: 404, message: 'The administrator was not found' },
  FINANCE_GRANT_STATE_CONFLICT: { status: 409, message: 'The finance right is not in a state that allows this action' },
  FINANCE_VERSION_CONFLICT: { status: 409, message: 'The finance right was changed by another request' },
  FINANCE_BANK_ACCOUNT_EXISTS: { status: 409, message: 'This receiving account is already configured' },
  FINANCE_BANK_ACCOUNT_NOT_FOUND: { status: 404, message: 'The receiving account was not found' },
  TOPUP_ACCOUNT_NOT_RECEIVING: { status: 409, message: 'The receiving account cannot record money now' },
  BANK_TRANSACTION_ALREADY_RECORDED: { status: 409, message: 'This bank transaction was already recorded' },
  TOPUP_WALLET_LIMIT_EXCEEDED: { status: 409, message: 'The wallet balance would exceed its limit' },
  FINANCE_BANK_ACCOUNT_STATE_CONFLICT: { status: 409, message: 'The receiving account is already in that state' },
  TOPUP_AMOUNT_BELOW_MINIMUM: { status: 400, message: 'The top-up amount is below the current minimum' },
  TOPUP_RECEIVING_ACCOUNT_NOT_CONFIGURED: { status: 409, message: 'No receiving account is available for top-ups yet' },
  TOPUP_REQUEST_NOT_FOUND: { status: 404, message: 'The top-up request was not found' },
  EINVOICE_JOB_NOT_FOUND: { status: 404, message: 'The e-invoice job was not found' },
  EINVOICE_JOB_STATE_CONFLICT: { status: 409, message: 'The e-invoice job is not in a state that allows this action, or it changed meanwhile' },
  EINVOICE_NUMBER_DUPLICATE: { status: 409, message: 'An invoice with this series and number is already recorded' },
  EINVOICE_ALREADY_AT_PROVIDER: { status: 409, message: 'The invoice provider already has an invoice for this top-up' },
  EINVOICE_PROVIDER_UNREACHABLE: { status: 503, message: 'The invoice provider could not be asked; try again shortly' },
  EINVOICE_SWITCH_OFF: { status: 409, message: 'Automatic e-invoices are switched off' },
  EINVOICE_DAY_PASSED: { status: 409, message: 'The Vietnam day of the top-up has passed' },
  TOPUP_REQUEST_STATE_CONFLICT: { status: 409, message: 'The top-up request is not in a state that allows this action' },
  ORDER_PARAMETER_VERSION_CONFLICT: { status: 409, message: 'The order settings were changed by another request' },
  SHOP_WALLET_DEBT_BLOCKED: { status: 409, message: 'The shop wallet does not cover what the shop owes' },
  SHOP_BANK_NOT_FOUND: { status: 404, message: 'The shop has no bank account' },
  SHOP_WITHDRAWAL_OPEN: { status: 409, message: 'The shop has a withdrawal that is not finished' },
  SHOP_WALLET_NOT_SETTLED: { status: 409, message: 'The shop wallet still holds money, owes fees, has an unfinished withdrawal, or has a top-up request created in the last 24 hours: settle it, or wait until that request is older than 24 hours, before closing the account' },
  WALLET_FEE_PARAMETER_VERSION_CONFLICT: { status: 409, message: 'The wallet fee parameters were changed by another request' },
  WALLET_PARAMETER_VERSION_CONFLICT: { status: 409, message: 'The wallet parameters were changed by another request' },
  WITHDRAWAL_AMOUNT_BELOW_MINIMUM: { status: 400, message: 'The withdrawal amount is below the current minimum' },
  WITHDRAWAL_INSUFFICIENT_AVAILABLE: { status: 409, message: 'The available balance is not enough for this withdrawal' },
  WITHDRAWAL_ONLY_WHEN_CLOSING: { status: 409, message: 'A withdrawal can only be requested while the account is being closed' },
  TOPUP_NOT_ALLOWED_WHEN_CLOSING: { status: 409, message: 'New top-up requests are not accepted while the account is being closed' },
  WITHDRAWAL_BANK_NOT_VERIFIED: { status: 409, message: 'A verified bank account is needed to withdraw' },
  WITHDRAWAL_NOT_FOUND: { status: 404, message: 'The withdrawal was not found' },
  WITHDRAWAL_STATE_CONFLICT: { status: 409, message: 'The withdrawal is not in a state that allows this action' },
  BANK_SNAPSHOT_STALE: { status: 409, message: 'The bank account changed since the withdrawal was requested' },
  WITHDRAWAL_NOT_OWNER: { status: 403, message: 'Only the administrator who took this withdrawal can confirm it' },
  WITHDRAWAL_EVIDENCE_MISMATCH: { status: 409, message: 'The transfer evidence does not match the withdrawal; report it for reconciliation' },
  COMMISSION_POLICY_VERSION_CONFLICT: { status: 409, message: 'The commission policy was changed by another request' },

  SHIPPING_POLICY_INVALID: { status: 400, message: 'The shipping fee table is not valid' },
  SHIPPING_DRAFT_VERSION_CONFLICT: { status: 409, message: 'The shipping fee draft was changed by another request' },
  SHIPPING_DRAFT_EMPTY: { status: 409, message: 'There is no saved draft to apply' },
  SHIPPING_POLICY_UNCHANGED: { status: 409, message: 'The draft is identical to the shipping fee table in force' },
  SHIPPING_ELIGIBILITY_VERSION_CONFLICT: { status: 409, message: 'The eligibility parameters were changed by another request' },

  NOTIFICATION_NOT_FOUND: { status: 404, message: 'The notification was not found' },

  OPS_INCIDENT_NOT_FOUND: { status: 404, message: 'The incident was not found' },
  OPS_INCIDENT_STATE_CONFLICT: { status: 409, message: 'The incident is not in a state that allows this action' },
  OPS_SETTINGS_INVALID: { status: 400, message: 'The operations settings are not valid' },
  OPS_WEBHOOK_INVALID: { status: 400, message: 'The Discord webhook is not valid' },
  OPS_SECRET_UNAVAILABLE: { status: 503, message: 'Secrets cannot be stored on this server' },
  OPS_MAINTENANCE_INVALID: { status: 400, message: 'The maintenance window is not valid' },
  OPS_MAINTENANCE_NOT_FOUND: { status: 404, message: 'The maintenance window was not found' },
  OPS_RELEASE_NOT_FOUND: { status: 404, message: 'The release was not found' },
  OPS_RELEASE_CONFLICT: { status: 409, message: 'The release already exists or is not in a state that allows this action' },
  OPS_RELEASE_WITHDRAW_BLOCKED: { status: 409, message: 'Withdrawing this release would leave no downloadable build that meets the minimum the backend requires' },
  OPS_ARTIFACT_INVALID: { status: 400, message: 'The release file is not valid' },
  OPS_ARTIFACT_UNAVAILABLE: { status: 503, message: 'Release files are not available on this server' },
  OPS_INGEST_UNAUTHORIZED: { status: 401, message: 'The reporting credential is not valid' },
  OPS_DEPLOY_NOT_FOUND: { status: 404, message: 'The deployment was not found' },
  OPS_DEPLOY_STATE_CONFLICT: { status: 409, message: 'The deployment is not in a state that allows this report' },
  OPS_TARGET_NOT_FOUND: { status: 404, message: 'The target was not found' },
  OPS_UPDATE_NOT_READY: { status: 409, message: 'The device must finish its current work before it can update' },
  OPS_DISCORD_NOT_CONFIGURED: { status: 409, message: 'The Discord channel is not configured' },
  DELIVERY_NOT_FOUND: { status: 404, message: 'The delivery was not found' },
  DELIVERY_DIRECT_CREATE_DISABLED: { status: 410, message: 'A shop can no longer create a delivery request directly; deliveries come from an order' },
  DELIVERY_STATE_CONFLICT: { status: 409, message: 'The delivery is not in a state that allows this action' },
  DELIVERY_ALREADY_TAKEN: { status: 409, message: 'Another Shipper already took this delivery' },
  DELIVERY_SEARCH_EXPIRED: { status: 409, message: 'The search for a Shipper has ended' },
  DELIVERY_NOT_ELIGIBLE: { status: 409, message: 'The Shipper does not meet the conditions to take this delivery' },
  DELIVERY_INPUT_INVALID: { status: 400, message: 'The delivery details are not valid' },
  AFTER_PICKUP_NO_CANCEL: { status: 409, message: 'The goods were picked up, so the delivery can no longer be cancelled' },
  FEE_NOT_CONFIRMED: { status: 409, message: 'The delivery fee is not confirmed yet' },
  FEE_LOCKED: { status: 409, message: 'The delivery fee is fixed' },
  CANCEL_NOT_ALLOWED: { status: 403, message: 'Only the person who created the request can cancel it after the goods were picked up' },
  SHIPPER_FAIL_NOT_ALLOWED: { status: 403, message: 'A Shipper cannot report a failed delivery; contact the shop' },
  FEE_ANSWER_EXPIRED: { status: 409, message: 'The time to answer the proposed delivery fee has run out; the earlier fee stays' },
  FEE_REQUIRED: { status: 400, message: 'The delivery fee must be chosen or proposed to call a Shipper' },
  ORDER_QUOTE_CHANGED: { status: 409, message: 'The delivery quote changed; review it before placing the order' },
  ORDER_QUOTE_REQUIRED: { status: 409, message: 'Review and confirm the delivery quote before placing the order; update the app if this continues' },
  PICKUP_PIN_MISSING: { status: 400, message: 'The pickup point is missing a map pin' },
  DROPOFF_PIN_MISSING: { status: 400, message: 'The delivery point is missing a map pin' },
  ROUTE_UNAVAILABLE: { status: 503, message: 'The road route is temporarily unavailable' },
  ROUTE_TIMEOUT: { status: 503, message: 'The road route request timed out' },
  OUT_OF_PRICE_RANGE: { status: 400, message: 'The road route is outside the configured fee table' },
  POLICY_NOT_CONFIGURED: { status: 400, message: 'The shipping fee table is not configured' },
  DESTINATION_NOT_CONFIRMED: { status: 409, message: 'The drop-off point is not confirmed yet' },
  RECALL_BLOCKED_GOODS_OUT: { status: 409, message: 'The goods are not back at the shop, so the delivery cannot be requested again' },
  ADMIN_ACTION_NOT_ALLOWED: { status: 409, message: 'This action does not apply to the delivery in its current state' },

  ORDER_NOT_FOUND: { status: 404, message: 'The order was not found' },
  ANOMALY_CASE_NOT_FOUND: { status: 404, message: 'The anomaly case was not found' },
  ORDER_EDIT_LOCKED: { status: 409, message: 'The shop already confirmed this order; contact the shop to change it' },
  ORDER_STATE_CONFLICT: { status: 409, message: 'The order is not in a state that allows this action' },
  ORDER_CHAT_CLOSED: { status: 409, message: 'The order has ended; the conversation can only be read' },
  ORDER_CHAT_NOT_PARTICIPANT: { status: 409, message: 'You can no longer write in this conversation' },
  ORDER_CHAT_EXPIRED: { status: 409, message: 'The conversation history has expired; nothing is held or restored' },
  ORDER_CHAT_RATE_LIMITED: { status: 429, message: 'Too many messages; try again in a moment' },
  ORDER_RATE_LIMITED: { status: 429, message: 'Bạn đặt quá nhiều đơn trong thời gian ngắn. Vui lòng thử lại sau.' },
  ORDER_OPEN_LIMIT_REACHED: { status: 429, message: 'Bạn đang có nhiều đơn chưa hoàn tất. Vui lòng chờ một đơn kết thúc rồi đặt tiếp.' },
  ORDER_CART_CHANGED: { status: 409, message: 'A dish or a price changed; check the cart and send the order again' },
  ORDER_SHOP_NOT_OPEN: { status: 409, message: 'The shop cannot take this order now' },
  ORDER_SCHEDULE_INVALID: { status: 409, message: 'The wanted time is not possible for this shop' },
  ORDER_ADDRESS_INVALID: { status: 409, message: 'The delivery address is not available' },
  ORDER_EMPTY: { status: 409, message: 'An order without dishes cannot be confirmed' },
  ORDER_CHANGE_REASON_REQUIRED: { status: 409, message: 'The order was changed: a reason is required to confirm it' },
  ORDER_PAYMENT_LOCKED: { status: 409, message: 'The paid amount cannot change while a delivery is in progress' },
  ORDER_PAYMENT_INVALID: { status: 400, message: 'The paid amount is not valid' },
  ORDER_CART_OTHER_SHOP: { status: 409, message: 'The cart holds dishes of another shop' },
  ORDER_OWN_SHOP: { status: 409, message: 'A shop owner cannot order from their own shop' },
  ORDER_INPUT_INVALID: { status: 400, message: 'The order details are not valid' },

  SHOP_NOT_FOUND: { status: 404, message: 'No shop was found for this account' },
  SHOP_ROLE_REQUIRED: { status: 403, message: 'The shop role is required for this request' },
  SHOP_DISABLED: { status: 403, message: 'The shop is disabled' },
  SHOP_HAS_OPEN_WORK: { status: 409, message: 'The shop still has orders or deliveries that are not finished' },
  SHOP_STATE_CONFLICT: { status: 409, message: 'The shop is not in a state that allows this action' },
  INVALID_BUSINESS_HOURS: { status: 400, message: 'The business hours are not valid' },

  MENU_ITEM_NOT_FOUND: { status: 404, message: 'The dish was not found' },
  MENU_REVIEW_NOT_PENDING: { status: 409, message: 'The dish is not waiting for review' },
  MENU_TERM_NOT_FOUND: { status: 404, message: 'The moderation term was not found' },
  MENU_CATEGORY_NOT_AVAILABLE: { status: 400, message: 'The dish group cannot be chosen' },
  INVALID_SHOP_LOGO: { status: 400, message: 'The shop logo is not valid' },
  SHOP_LOGO_TOO_LARGE: { status: 413, message: 'The shop logo exceeds 1 MiB' },
  INVALID_SHOP_BANNER: { status: 400, message: 'The shop banner is not valid' },
  SHOP_BANNER_TOO_LARGE: { status: 413, message: 'The shop banner exceeds 1 MiB' },
  INVALID_MENU_IMAGE: { status: 400, message: 'The picture is not valid' },
  MENU_LIMIT_REACHED: { status: 409, message: 'The menu limit of this shop was reached' },
  MENU_IMAGE_NOT_FOUND: { status: 404, message: 'The picture was not found' },
  SHOP_UNAVAILABLE: { status: 403, message: 'The shop is not available' },
  MENU_CATEGORY_NOT_FOUND: { status: 404, message: 'The dish group was not found' },
  MENU_CATEGORY_NAME_TAKEN: { status: 409, message: 'A dish group with this name already exists' },
  MENU_CATEGORY_NAME_TAKEN_INACTIVE: { status: 409, message: 'An inactive dish group with this name already exists; activate it again instead' },
  MENU_CATEGORY_VERSION_CONFLICT: { status: 409, message: 'The dish group was changed by another request' },

  CUSTOMER_ADDRESS_NOT_FOUND: { status: 404, message: 'The address was not found' },

  ADMIN_PREAUTH_INVALID: { status: 401, message: 'The authentication step is not valid' },
  ADMIN_TOTP_INVALID: { status: 400, message: 'The authentication code is not valid' },
  ADMIN_AUTH_RATE_LIMITED: { status: 429, message: 'Too many authentication attempts; try again later' },
  ADMIN_CSRF_INVALID: { status: 403, message: 'The request could not be verified' },
  ADMIN_SESSION_INVALID: { status: 401, message: 'The administration session is not valid' },
  ADMIN_ENROLLMENT_NOT_ALLOWED: { status: 409, message: 'Authenticator setup is not available' },

  ADMIN_INPUT_INVALID: { status: 400, message: 'The administration request is not valid' },
  ADMIN_FORBIDDEN: { status: 403, message: 'This administration action is not allowed for this account' },
  ADMIN_STEP_UP_REQUIRED: { status: 403, message: 'A fresh authentication confirmation is required' },
  ADMIN_INVITATION_NOT_FOUND: { status: 404, message: 'The invitation was not found' },
  ADMIN_VERSION_CONFLICT: { status: 409, message: 'The invitation was changed by another request' },
  ADMIN_INVITATION_NOT_PENDING: { status: 409, message: 'The invitation is no longer pending' },
  ADMIN_INVITATION_NOT_REPLAYABLE: { status: 409, message: 'The invitation link can no longer be shown again' },
  ADMIN_INVITATION_PENDING_EXISTS: { status: 409, message: 'A pending invitation already exists for this phone number' },
  ADMIN_PHONE_CONFLICT: { status: 409, message: 'This phone number already belongs to an account' },

  USER_NOT_AVAILABLE: { status: 404, message: 'The account is not available' },
  USER_ACCOUNT_VERSION_CONFLICT: { status: 409, message: 'The account was changed by another request' },
  USER_ACCOUNT_ALREADY_IN_STATE: { status: 409, message: 'The account is already in the requested state' },
  USER_ACCOUNT_ANONYMIZED: { status: 409, message: 'The account was deleted and its personal data removed: it cannot be unlocked' },
  USER_ACCOUNT_HAS_ACTIVE_WORK: { status: 409, message: 'The account still has orders, deliveries or money being processed' },
  ACCOUNT_ERASURE_BLOCKED: { status: 409, message: 'The account cannot be deleted yet: see the pre-check for what must be done first' },
  ACCOUNT_ERASURE_CONSENT_REQUIRED: { status: 409, message: 'The remaining balance below the minimum withdrawal is forfeited on deletion: confirm first' },
  USER_ACCOUNT_ACTIVITY_UNVERIFIED: { status: 503, message: 'The orders, deliveries and records of the account could not be verified; nothing was changed' },
  ACCOUNT_DELETE_PENDING: { status: 409, message: 'The account is being deleted; new orders, deliveries and requests cannot be started' },
  ACCOUNT_DELETE_RATE_LIMITED: { status: 429, message: 'Too many attempts; try again later' },
  ACCOUNT_DELETE_BALANCE_REMAINS: { status: 409, message: 'Bạn còn số dư. Hãy thêm tài khoản ngân hàng và yêu cầu hoàn hết số dư trước khi xóa.' },
  USER_ACCOUNT_IMPACT_REVIEW_REQUIRED: { status: 409, message: 'This account change is not available until its business impact is reviewed' },

  INVOICE_BUYER_INVALID: { status: 400, message: 'The invoice buyer details are not valid' },
  EINVOICE_NOT_READY: { status: 409, message: 'The e-invoice connection is not ready, so the switch cannot be turned on' },
  SYSTEM_SETTING_VERSION_CONFLICT: { status: 409, message: 'The settings were changed by another request' },
  PHONE_VERIFICATION_NOT_REQUIRED: { status: 409, message: 'Phone verification is not used for this action' },
  PHONE_VERIFICATION_REQUIRED: { status: 409, message: 'Phone verification is required for this action' },
  PASSWORD_RESET_DISABLED: { status: 403, message: 'Self-service password reset is not available' },

  ADMIN_ACTIVATION_LINK_INVALID: { status: 404, message: 'The activation link is not valid' },
  ADMIN_ACTIVATION_SESSION_INVALID: { status: 401, message: 'The activation session is not valid' },
  ADMIN_ACTIVATION_STEP_INVALID: { status: 409, message: 'This activation step is not available' },

  CONSENT_VERSION_UNSUPPORTED: { status: 409, message: 'The consent versions are not supported' },
  AUTH_RESULT_NOT_REPLAYABLE: { status: 409, message: 'The authentication result can no longer be replayed' },
  DEVICE_PROOF_REQUIRED: { status: 403, message: 'A device proof is required for this request' },
  DEVICE_PROOF_INVALID: { status: 403, message: 'The device proof is not valid' },
  DEVICE_PROOF_EXPIRED: { status: 403, message: 'The device proof has expired' },
  DEVICE_PROOF_UNSUPPORTED: { status: 403, message: 'This device cannot provide the required proof' },
  DEVICE_RATE_LIMITED: { status: 429, message: 'Too many device requests; try again later' },

  REVIEW_NOT_ELIGIBLE: { status: 409, message: 'This rating is not available for the order or delivery yet' },
  REVIEW_ALREADY_EXISTS: { status: 409, message: 'This order or delivery was already rated' },
  REVIEW_NOT_FOUND: { status: 404, message: 'The rating was not found' },
  REVIEW_TARGET_NOT_FOUND: { status: 404, message: 'The order or delivery to rate was not found' },
  COMPLAINT_NOT_FOUND: { status: 404, message: 'The complaint was not found' },
  COMPLAINT_TARGET_NOT_FOUND: { status: 404, message: 'The order, delivery or rating of the complaint was not found' },
  COMPLAINT_STATE_CONFLICT: { status: 409, message: 'The complaint is not in a state that allows this action' },
  COMPLAINT_ATTACHMENT_INVALID: { status: 400, message: 'The evidence picture is not valid' },
  COMPLAINT_ATTACHMENT_NOT_FOUND: { status: 404, message: 'The evidence picture was not found' },
  COMPLAINT_ATTACHMENT_LIMIT: { status: 409, message: 'Too many evidence pictures' },
  COMPLAINT_FORBIDDEN: { status: 403, message: 'You cannot do this on this complaint' },
  RECONSIDERATION_EXPIRED: { status: 409, message: 'The period to ask for another review has ended' },
  RECONSIDERATION_NOT_AVAILABLE: { status: 409, message: 'Another review cannot be requested for this complaint' },
  ADJUSTMENT_HISTORY_REVIEW_REQUIRED: { status: 409, message: 'The whole delivery history must be reviewed before this adjustment' },
  ADDRESS_CHANGE_ALREADY_PENDING: { status: 409, message: 'Đang có yêu cầu đổi địa chỉ chờ xử lý' },
  ADDRESS_CHANGE_NOT_FOUND: { status: 404, message: 'Không tìm thấy yêu cầu đổi địa chỉ' },
  ADDRESS_CHANGE_NOT_PENDING: { status: 409, message: 'Yêu cầu đổi địa chỉ không còn ở trạng thái chờ' },
  ADDRESS_CHANGE_NOT_PERMITTED: { status: 403, message: 'Bạn không có quyền thao tác trên yêu cầu này' },
  CANNOT_CHANGE_AFTER_PICKUP: { status: 409, message: 'Không thể đổi địa chỉ sau khi hàng đã lấy' },
  ORDER_NOT_CONFIRMED: { status: 409, message: 'Đơn chưa xác nhận' },
} as const satisfies Record<string, { status: number; message: string }>;

export type AppErrorCode = keyof typeof APP_ERROR_DEFINITIONS;

export const APP_ERROR_CODES: readonly AppErrorCode[] = Object.freeze(
  Object.keys(APP_ERROR_DEFINITIONS) as AppErrorCode[],
);

export function isAppErrorCode(value: unknown): value is AppErrorCode {
  return typeof value === 'string' && Object.hasOwn(APP_ERROR_DEFINITIONS, value);
}

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;

  constructor(code: AppErrorCode) {
    super(APP_ERROR_DEFINITIONS[code].message);
    this.name = 'AppError';
    this.code = code;
    this.status = APP_ERROR_DEFINITIONS[code].status;
  }
}

export class AdminAuthRateLimitError extends AppError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('ADMIN_AUTH_RATE_LIMITED');
    this.name = 'AdminAuthRateLimitError';
    this.retryAfterSeconds =
      Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds >= 1 ? retryAfterSeconds : 1;
  }
}

export class OtpRefusalError extends AppError {
  readonly details: Readonly<Record<string, string | number>>;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: 'OTP_INVALID' | 'OTP_RATE_LIMITED' | 'OTP_LOCKED', details: Readonly<Record<string, string | number>>, retryAfterSeconds?: number) {
    super(code);
    this.name = 'OtpRefusalError';
    this.details = details;
    this.retryAfterSeconds =
      retryAfterSeconds === undefined ? undefined : Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds >= 1 ? retryAfterSeconds : 1;
  }
}

export class EinvoiceNotReadyError extends AppError {
  readonly details: Readonly<Record<string, string>>;

  constructor(reason: string) {
    super('EINVOICE_NOT_READY');
    this.name = 'EinvoiceNotReadyError';
    this.details = { reason };
  }
}

export class InvoiceBuyerInvalidError extends AppError {
  readonly details: Readonly<Record<string, string>>;

  constructor(field: string) {
    super('INVOICE_BUYER_INVALID');
    this.name = 'InvoiceBuyerInvalidError';
    this.details = { field };
  }
}

export class DeviceRateLimitedError extends AppError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('DEVICE_RATE_LIMITED');
    this.name = 'DeviceRateLimitedError';
    this.retryAfterSeconds =
      Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds >= 1 ? retryAfterSeconds : 1;
  }
}

export type ActivationErrorDetails = Readonly<Record<string, string | number | boolean | null | Readonly<Record<string, string | number | boolean | null>>>>;

export class ActivationStateError extends AppError {
  readonly details: ActivationErrorDetails;

  constructor(details: ActivationErrorDetails) {
    super('ADMIN_ACTIVATION_STEP_INVALID');
    this.name = 'ActivationStateError';
    this.details = details;
  }
}

export type TechnicalErrorKind = 'unavailable' | 'internal';

export class TechnicalError extends Error {
  readonly kind: TechnicalErrorKind;

  constructor(kind: TechnicalErrorKind, message: string) {
    super(message);
    this.name = 'TechnicalError';
    this.kind = kind;
  }
}
