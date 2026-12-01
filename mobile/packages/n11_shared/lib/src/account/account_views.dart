import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import '../widgets/form_feedback.dart';

import '../brand.dart';
import '../features.dart';
import '../shell.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../m13/m13_update.dart';
import '../m13/m13_views.dart';
import '../flows/shop_controller.dart';
import '../flows/shop_views.dart';
import '../flows/reset_controller.dart';
import '../flows/reset_views.dart';
import 'models.dart';
import 'account_deletion.dart';
import 'api_client.dart';
import 'phone_verification.dart';
import 'vn_mobile.dart';
import 'otp_input.dart';
import 'session_controller.dart';
import 'registration_consent.dart';
import 'legal_links.dart';
import 'legal_policy_draft.dart';

// Account screens of both phone apps, laid out like the approved web screens (docs/ui/m01-food-web.md F04/F10/F11/F16/F17/F18 and
// docs/ui/m01-ship-web.md S05/S10/S11): guest, login, register, signed-in account, own profile and the logout dialog. They reuse
// the shell, the components and the tokens; nothing here knows a role as an authority, every value comes from [SessionController].

/// A refusal in words (Vietnamese, fixed): never the server's text.
String failureMessage(AuthFailure failure) => withRequestTrace(_failureMessage(failure), failure.requestId);

String _failureMessage(AuthFailure failure) {
  switch (failure.kind) {
    case AuthFailureKind.unknownOutcome:
      return 'Chưa nhận được phản hồi từ máy chủ. Yêu cầu có thể đã được xử lý. Nhấn "Thử lại" để gửi lại đúng yêu cầu đó.';
    case AuthFailureKind.tls:
      return 'Chứng chỉ bảo mật của máy chủ không hợp lệ. Ứng dụng không bỏ qua bước kiểm tra này.';
    case AuthFailureKind.invalidCredentials:
      return 'Số điện thoại hoặc mật khẩu không đúng. Vui lòng thử lại.';
    case AuthFailureKind.sessionEnded:
      return 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.';
    case AuthFailureKind.deviceUnsupported:
      return 'Thiết bị này chưa hỗ trợ xác thực phần cứng nên chưa dùng được tài khoản trên bản Android này. (DEVICE_PROOF_UNSUPPORTED)';
    case AuthFailureKind.deviceProofRefused:
      return 'Máy chủ chưa xác nhận được thiết bị. Hãy kiểm tra giờ của điện thoại rồi thử lại.';
    case AuthFailureKind.serverUnavailable:
      return failure.outcomeUnknown
          ? 'Máy chủ chưa xác nhận được kết quả. Nhấn "Thử lại" để gửi lại đúng yêu cầu đó.'
          : 'Máy chủ chưa sẵn sàng. Vui lòng thử lại sau.';
    case AuthFailureKind.versionConflict:
      return 'Hồ sơ đã được cập nhật ở nơi khác. Đã tải bản mới; kiểm tra rồi lưu lại nếu cần.';
    case AuthFailureKind.phoneRegistered:
      return 'Số điện thoại này đã đăng ký. Hãy đăng nhập.';
    case AuthFailureKind.notReplayable:
      return 'Không gửi lại được yêu cầu trước đó. Vui lòng thực hiện lại.';
    case AuthFailureKind.accountDisabled:
      return 'Tài khoản này đang bị khóa. Nếu bạn đã yêu cầu xóa tài khoản, hãy đăng ký lại bằng số điện thoại này để khôi phục (cần mã SMS). Nếu không, vui lòng liên hệ hỗ trợ.';
    case AuthFailureKind.accountRecoverable:
      return 'Số điện thoại này thuộc một tài khoản đã khóa theo yêu cầu xóa. Hãy khôi phục tài khoản: xác minh mã SMS và đặt mật khẩu mới.';
    case AuthFailureKind.passwordResetDisabled:
      return 'Chức năng tự đặt lại mật khẩu đang tạm khóa. Vui lòng liên hệ hỗ trợ.';
    case AuthFailureKind.verificationModeChanged:
      return 'Cách xác minh số điện thoại vừa thay đổi. Hãy tải lại màn hình đăng ký rồi thử lại.';
    case AuthFailureKind.badRequest:
      return 'Thông tin chưa hợp lệ. Kiểm tra số điện thoại, mật khẩu (8 đến 128 ký tự) và họ tên.';
    case AuthFailureKind.rateLimited:
      return rateLimitMessage(failure);
    case AuthFailureKind.verificationUnsupported:
      return 'Bước xác minh số điện thoại chưa sẵn sàng. Vui lòng thử lại sau.';
    case AuthFailureKind.badResponse:
      return 'Phản hồi của máy chủ không đúng như mong đợi.';
    case AuthFailureKind.stateConflict:
      return 'Hồ sơ đã ở trạng thái khác trên máy chủ. Hãy tải lại để xem bản hiện tại.';
    case AuthFailureKind.invalidServiceArea:
      return 'Khu vực đã chọn không còn hợp lệ. Hãy tải lại danh sách khu vực và chọn lại.';
    case AuthFailureKind.pickupOutsideArea:
      return 'Ghim vị trí lấy hàng nằm ngoài khu vực phục vụ đã chọn. Hãy chọn lại ghim trên bản đồ; thông tin bạn đã nhập được giữ nguyên.';
    case AuthFailureKind.roleNotAvailable:
      return 'Tài khoản chưa dùng được chế độ này.';
    case AuthFailureKind.otpInvalid:
      final int? left = failure.attemptsRemaining;
      return left == null
          ? 'Mã xác minh chưa đúng, hoặc tin nhắn chưa được gửi đi. Kiểm tra lại mã trong tin nhắn.'
          : 'Mã xác minh chưa đúng. Bạn còn $left lượt nhập.';
    case AuthFailureKind.otpLocked:
      return 'Bạn đã nhập sai mã quá số lần cho phép nên luồng này đã bị hủy. Hãy bắt đầu lại từ bước đầu.';
    case AuthFailureKind.invalidPhone:
      return kInvalidMobileMessage;
    case AuthFailureKind.otpExpired:
      return 'Mã xác minh đã hết hạn. Hãy gửi mã mới.';
    case AuthFailureKind.otpAlreadyUsed:
      return 'Mã xác minh này đã được dùng hoặc bị khóa. Hãy gửi mã mới.';
    case AuthFailureKind.proofInvalid:
      return 'Xác minh số điện thoại không còn hiệu lực. Hãy xác minh lại.';
  }
}

/// A send refusal in words (issue #117). The numbers are the server's: the app shows them and never invents a limit.
String rateLimitMessage(AuthFailure failure) {
  final int? wait = failure.retryAfterSeconds;
  final String when = wait == null ? 'một lát' : formatWait(wait);
  switch (failure.reason) {
    case 'COOLDOWN':
      return 'Vui lòng đợi $when rồi mới yêu cầu mã mới.';
    case 'PHONE_HOUR' || 'PHONE_DAY':
      return 'Số điện thoại này đã yêu cầu mã quá nhiều lần. Hãy thử lại sau $when.';
    case 'IP_HOUR':
      return 'Có quá nhiều yêu cầu mã từ kết nối mạng này. Hãy thử lại sau $when.';
    case 'GLOBAL_DAY':
      return 'Hệ thống tạm hết lượt gửi SMS. Hãy thử lại sau.';
    default:
      return 'Thử quá nhiều lần. Vui lòng đợi một lát rồi thử lại.';
  }
}

/// 45 giây, 3 phút, 2 giờ: a wait in the unit a person reads.
String formatWait(int seconds) {
  if (seconds < 90) {
    return '$seconds giây';
  }
  if (seconds < 5400) {
    return '${(seconds + 59) ~/ 60} phút';
  }
  return '${(seconds + 3599) ~/ 3600} giờ';
}

bool canRetryFailure(AuthFailure? failure) =>
    failure != null && failure.outcomeUnknown;

Route<void> n11Route(Widget screen) => MaterialPageRoute<void>(builder: (BuildContext context) => screen);

/// Guest login prompt card centered optically between the app bar and bottom navigation.
class AuthRequiredCard extends StatelessWidget {
  const AuthRequiredCard({
    super.key,
    required this.session,
    required this.brand,
    required this.icon,
    required this.title,
    required this.description,
    this.reset,
    this.shop,
  });

  final SessionController session;
  final AppBrand brand;
  final IconData icon;
  final String title;
  final String description;
  final ResetController? reset;
  final ShopController? shop;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: session,
      builder: (BuildContext context, Widget? child) {
        if (session.status == SessionStatus.signedIn) {
          return const SizedBox.shrink();
        }
        final bool ready = session.ready;
        return ColoredBox(
          color: N11Colors.yellowFaint,
          child: LayoutBuilder(
            builder: (BuildContext context, BoxConstraints constraints) {
              return SingleChildScrollView(
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    minHeight: (constraints.maxHeight - 32).clamp(0.0, double.infinity),
                  ),
                  child: Align(
                    alignment: const Alignment(0, -0.12),
                    child: Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 28),
                      decoration: BoxDecoration(
                        color: N11Colors.white,
                        borderRadius: BorderRadius.circular(20),
                        boxShadow: const <BoxShadow>[
                          BoxShadow(
                            color: Color(0x14805600),
                            blurRadius: 18,
                            offset: Offset(0, 6),
                          ),
                        ],
                      ),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.center,
                        children: <Widget>[
                          Container(
                            width: 68,
                            height: 68,
                            decoration: const BoxDecoration(
                              color: N11Colors.yellowSoft,
                              shape: BoxShape.circle,
                            ),
                            alignment: Alignment.center,
                            child: Icon(icon, size: 32, color: N11Colors.accentOrange),
                          ),
                          const SizedBox(height: 18),
                          Text(
                            title,
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              fontFamily: kFontFamily,
                              package: 'n11_shared',
                              fontSize: 19,
                              height: 1.35,
                              fontWeight: FontWeight.w700,
                              color: N11Colors.black,
                            ),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            description,
                            textAlign: TextAlign.center,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontFamily: kFontFamily,
                              package: 'n11_shared',
                              fontSize: 14,
                              height: 1.45,
                              fontWeight: FontWeight.w500,
                              color: N11Colors.ink2,
                            ),
                          ),
                          const SizedBox(height: 22),
                          if (!ready) ...<Widget>[
                            const ReasonNote(kUnavailableReason),
                            const SizedBox(height: 12),
                          ],
                          SizedBox(
                            width: double.infinity,
                            child: N11Button(
                              key: const Key('guest-login'),
                              label: 'Đăng nhập',
                              kind: ButtonKind.primary,
                              onPressed: ready
                                  ? () => Navigator.of(context).push(
                                        n11Route(LoginScreen(session: session, brand: brand, reset: reset, shop: shop)),
                                      )
                                  : null,
                            ),
                          ),
                          const SizedBox(height: 14),
                          InkWell(
                            key: const Key('guest-register'),
                            onTap: ready
                                ? () => Navigator.of(context).push(
                                      n11Route(RegisterScreen(session: session, brand: brand, shop: shop)),
                                    )
                                : null,
                            borderRadius: BorderRadius.circular(8),
                            child: ConstrainedBox(
                              constraints: const BoxConstraints(minHeight: kTapMin),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                child: Center(
                                  widthFactor: 1,
                                  child: Text.rich(
                                    TextSpan(
                                      text: 'Chưa có tài khoản? ',
                                      style: const TextStyle(
                                        fontFamily: kFontFamily,
                                        package: 'n11_shared',
                                        fontSize: 14,
                                        height: 1.4,
                                        fontWeight: FontWeight.w500,
                                        color: N11Colors.ink2,
                                      ),
                                      children: <InlineSpan>[
                                        TextSpan(
                                          text: 'Tạo tài khoản',
                                          style: TextStyle(
                                            fontWeight: FontWeight.w700,
                                            color: ready ? N11Colors.accentOrange : N11Colors.disabledInk,
                                          ),
                                        ),
                                      ],
                                    ),
                                    textAlign: TextAlign.center,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        );
      },
    );
  }
}

/// The guest prompt of Home / Orders: sends the person to the real login screen (guests open Home first, signing in is chosen in
/// Tài khoản or here).
class GuestPrompt extends StatelessWidget {
  const GuestPrompt({super.key, required this.session, required this.brand, required this.text, this.reset, this.shop});

  final SessionController session;
  final ResetController? reset;
  final ShopController? shop;
  final AppBrand brand;
  final String text;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: session,
      builder: (BuildContext context, Widget? child) {
        if (session.status == SessionStatus.signedIn) {
          return const SizedBox.shrink();
        }
        return N11Banner(
          kind: BannerKind.info,
          title: 'Bạn chưa đăng nhập',
          text: text,
          trailing: session.ready
              ? N11Button(key: const Key('guest-login'), label: 'Đăng nhập', kind: ButtonKind.secondary, compact: true, onPressed: () => Navigator.of(context).push(n11Route(LoginScreen(session: session, brand: brand, reset: reset, shop: shop))))
              : const ReasonNote(kUnavailableReason),
        );
      },
    );
  }
}

/// Tài khoản: guest, checking, unverified and signed-in states of one app. [entries] are that app's own rows (shop / driver entry,
/// help, policy), shown for guests and signed-in people alike and kept locked with their reason.
class AccountTab extends StatelessWidget {
  const AccountTab({
    super.key,
    required this.session,
    required this.brand,
    required this.actions,
    required this.entries,
    this.registerLabel = 'Tạo tài khoản',
    this.signedInEntries = const <Widget>[],
    this.signedInTitle = 'Cửa hàng',
    this.reset,
    this.shop,
    this.onOpenShopManage,
    this.onOpenShopRegister,
    this.showAccountStatus = true,
    this.showDiagnostics = true,
    this.settingsEntries = const <Widget>[],
    this.registerKind = ButtonKind.primary,
    this.footerEntries = const <Widget>[],
    this.showProfileEntry = true,
    this.guestEntries = const <Widget>[],
  });

  /// The built-in "Thông tin cá nhân" row. The shipper app passes false and offers its own "Thông tin & Hồ sơ" entry (#396).
  final bool showProfileEntry;

  /// Rows shown to a guest under the sign-in actions (the 11Food guest view has no other tool rows). Empty for the shipper app.
  final List<Widget> guestEntries;

  /// Look of the guest register action (the shipper app uses [ButtonKind.outline]). Only the button look; the form is unchanged.
  final ButtonKind registerKind;

  /// Rows placed last on the screen (after "Kiểm tra cập nhật"), for guests and signed-in people alike.
  final List<Widget> footerEntries;

  final SessionController session;
  final ResetController? reset;
  final ShopController? shop;
  final VoidCallback? onOpenShopManage;
  final VoidCallback? onOpenShopRegister;

  /// Rows shown only while signed in (the shop / driver entry), before [entries].
  final List<Widget> signedInEntries;

  /// Heading of the [signedInEntries] group.
  final String signedInTitle;
  final AppBrand brand;
  final ShellActions actions;
  final List<Widget> entries;
  final String registerLabel;
  final bool showAccountStatus;
  final bool showDiagnostics;
  final List<Widget> settingsEntries;

  Widget _foodScrollable(Widget child) {
    return LayoutBuilder(
      builder: (BuildContext context, BoxConstraints constraints) {
        if (!constraints.hasBoundedHeight) {
          return Padding(
            padding: const EdgeInsets.fromLTRB(
              N11Space.pad,
              N11Space.gap4,
              N11Space.pad,
              N11Space.gap8,
            ),
            child: child,
          );
        }
        return SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(
            N11Space.pad,
            N11Space.gap4,
            N11Space.pad,
            N11Space.gap8 + 16,
          ),
          child: child,
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge(<Listenable>[
        session,
        if (shop != null) shop!,
      ]),
      builder: (BuildContext context, Widget? child) {
        switch (session.status) {
          case SessionStatus.starting:
            final Widget startingBody = vstack(<Widget>[
              _hero(),
              const N11Banner(kind: BannerKind.info, title: 'Đang kiểm tra phiên đăng nhập…', text: 'Vui lòng chờ trong giây lát.'),
              if (brand.id != AppId.food) _tools(context, signedIn: false),
            ]);
            return brand.id == AppId.food
                ? _foodScrollable(startingBody)
                : startingBody;
          case SessionStatus.unverified:
            final Widget unverifiedBody = vstack(<Widget>[
              _hero(),
              N11Banner(
                kind: BannerKind.warn,
                title: 'Chưa kiểm tra được phiên đăng nhập',
                text: session.lastFailure == null ? 'Máy chủ chưa trả lời.' : failureMessage(session.lastFailure!),
                trailing: N11Button(key: const Key('revalidate'), label: 'Thử lại', kind: ButtonKind.secondary, compact: true, onPressed: session.revalidate),
              ),
              if (brand.id != AppId.food) _tools(context, signedIn: false),
            ]);
            return brand.id == AppId.food
                ? _foodScrollable(unverifiedBody)
                : unverifiedBody;
          case SessionStatus.guest:
            return _guest(context);
          case SessionStatus.signedIn:
            return _signedIn(context);
        }
      },
    );
  }

  /// The welcome block of the design (f-welcome / s-welcome): big logo and the approved slogan.
  Widget _hero() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(0, N11Space.gap4, 0, N11Space.gap2),
      child: Column(
        children: <Widget>[
          BrandLogo(brand: brand, height: 96),
          const SizedBox(height: 20),
          Text(brand.slogan, textAlign: TextAlign.center, style: N11Text.display),
          const SizedBox(height: 6),
          Text(brand.id == AppId.food ? 'Đặt món từ quán gần bạn.' : 'Ứng dụng dành cho shipper 11Ship.', textAlign: TextAlign.center, style: N11Text.lead),
        ],
      ),
    );
  }

  Widget _tools(BuildContext context, {required bool signedIn}) {
    if (brand.id == AppId.food && signedIn) {
      final AppUpdateController? updates = AppUpdateScope.maybeOf(context);
      final List<Widget> supportRows = <Widget>[
        ...entries,
        if (updates == null || updates.enabled) _updateRow(context),
        ...footerEntries,
      ];
      return vstack(<Widget>[
        N11List(
          title: 'Cài đặt tài khoản',
          children: <Widget>[
            if (showProfileEntry)
              N11ListItem(
                key: const Key('open-profile'),
                icon: Icons.badge_outlined,
                title: 'Thông tin cá nhân',
                sub: 'Xem và sửa họ tên',
                onTap: () => Navigator.of(context).push(n11Route(ProfileScreen(session: session))),
              ),
            ...settingsEntries,
            N11ListItem(
              key: const Key('change-password-entry'),
              icon: Icons.lock_outline,
              title: 'Đổi mật khẩu',
              onTap: () => Navigator.of(context).push(n11Route(ChangePasswordScreen(session: session))),
            ),
          ],
        ),
        if (supportRows.isNotEmpty)
          N11List(
            title: 'Hỗ trợ & Ứng dụng',
            children: supportRows,
          ),
      ]);
    }
    return N11List(title: signedIn ? 'Cài đặt' : null, children: <Widget>[
      if (signedIn && showProfileEntry)
        N11ListItem(
          key: const Key('open-profile'),
          icon: Icons.badge_outlined,
          title: 'Thông tin cá nhân',
          sub: 'Xem và sửa họ tên',
          onTap: () => Navigator.of(context).push(n11Route(ProfileScreen(session: session))),
        ),
      if (signedIn) ...settingsEntries,
      ...entries,
      _updateRow(context),
      if (showDiagnostics && brand.id != AppId.food) N11ListItem(icon: Icons.network_check, title: 'Chẩn đoán kết nối', sub: 'Kiểm tra kết nối với máy chủ', onTap: actions.openDiagnostics),
      ...footerEntries,
    ]);
  }

  Widget _foodShopManageCard(BuildContext context, {required bool isOwner}) {
    final String? profileStatus = shop?.profile?.status;
    final String sub = isOwner
        ? 'Thông tin quán, thực đơn và đơn hàng'
        : profileStatus == 'INCOMPLETE'
            ? 'Hồ sơ quán chưa hoàn tất — tiếp tục đăng ký'
            : profileStatus == 'DISABLED'
                ? 'Hồ sơ quán đang tạm khóa'
                : 'Đăng ký tạo quán mới trên 11Food';
    final VoidCallback? onTap = isOwner
        ? onOpenShopManage
        : (onOpenShopRegister ??
            (shop == null
                ? null
                : () => Navigator.of(context).push(
                    n11Route(ShopStartScreen(controller: shop!)))));
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: 'Quản lý quán, $sub',
      excludeSemantics: true,
      onTap: onTap,
      child: Container(
        decoration: BoxDecoration(
          color: N11Colors.yellowFaint,
          borderRadius: BorderRadius.circular(kRadiusCard),
          border: Border.all(color: N11Colors.homeLocateBorder, width: 1.2),
          boxShadow: N11V5.warmSoftShadow,
        ),
        child: Material(
          color: Colors.transparent,
          borderRadius: BorderRadius.circular(kRadiusCard),
          child: InkWell(
            key: const Key('account-shop-manage-card'),
            onTap: onTap,
            borderRadius: BorderRadius.circular(kRadiusCard),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
              child: Row(
                children: <Widget>[
                  Container(
                    width: 44,
                    height: 44,
                    decoration: BoxDecoration(
                      color: const Color(0xFFFFE7B3),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(
                      Icons.storefront_rounded,
                      size: 23,
                      color: N11Colors.accentOrange,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        const Text(
                          'Quản lý quán',
                          style: TextStyle(
                            fontSize: 15,
                            height: 1.3,
                            fontWeight: FontWeight.w800,
                            color: N11Colors.black,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          sub,
                          key: const Key('account-shop-manage-sub'),
                          style: const TextStyle(
                            fontSize: 12.5,
                            height: 1.35,
                            fontWeight: FontWeight.w500,
                            color: N11Colors.ink2,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  const Icon(
                    Icons.chevron_right_rounded,
                    size: 24,
                    color: N11Colors.accentOrange,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// "Kiểm tra cập nhật": the manual retry of the M13 check (the same one the app makes at start), shown only when this build checks at all.
  Widget _updateRow(BuildContext context) {
    final AppUpdateController? updates = AppUpdateScope.maybeOf(context);
    if (updates == null) {
      if (brand.id != AppId.food) {
        return const SizedBox.shrink();
      }
      return const N11ListItem(
        key: Key('m13-update-check'),
        icon: Icons.system_update_outlined,
        title: 'Kiểm tra cập nhật',
        sub: 'Đã là phiên bản mới nhất',
      );
    }
    if (!updates.enabled) {
      return const SizedBox.shrink();
    }
    return ListenableBuilder(
      listenable: updates,
      builder: (BuildContext context, Widget? _) => N11ListItem(
        key: const Key('m13-update-check'),
        icon: Icons.system_update_outlined,
        title: 'Kiểm tra cập nhật',
        sub: updateCheckSummary(updates),
        onTap: updates.phase == AppUpdatePhase.checking ? null : () => updates.check(force: true),
      ),
    );
  }

  Widget _guest(BuildContext context) {
    final bool ended = session.sessionEndedNotice;
    final List<Widget> coreChildren = <Widget>[
      if (ended)
        // Session ended: the "Phiên hết hạn / thiết bị khác" state of the design, then the same sign-in actions.
        const N11StateBlock(
          key: Key('session-ended'),
          kind: StateKind.warn,
          title: 'Phiên đăng nhập đã kết thúc',
          text: 'Tài khoản có thể đã đăng nhập trên thiết bị khác hoặc phiên đã hết hạn. Vì an toàn, vui lòng đăng nhập lại.',
        )
      else
        _hero(),
      // OD-26: the account was deleted (or locked for deletion) from this device; the sign-in actions below stay available for other accounts.
      if (session.accountDeletedNotice)
        N11Banner(
          key: const Key('account-deleted'),
          kind: BannerKind.info,
          title: 'Đã xác nhận xóa tài khoản',
          text: session.accountDeletedWalletOnly
              ? 'Tài khoản đã được khóa và phiên đăng nhập trên máy này đã kết thúc. Bạn vẫn đăng nhập lại 11Ship được, chỉ để rút toàn bộ số dư ví.'
              : 'Tài khoản đã bị khóa và phiên đăng nhập trên máy này đã kết thúc. Bạn không đăng nhập lại được bằng tài khoản này. Dữ liệu được xử lý theo quy định của pháp luật.',
        ),
      // A confirmed logout shows nothing; only an unconfirmed revoke keeps a short warning.
      if (session.loggedOutNotice && session.logoutUnconfirmed)
        const N11Banner(
          key: Key('logged-out'),
          kind: BannerKind.warn,
          title: 'Đã đăng xuất trên máy này',
          text: 'Chưa xác nhận được với máy chủ rằng phiên đã bị thu hồi (không có kết nối).',
        ),
      if (!session.ready) const ReasonNote(kUnavailableReason),
      if (ended)
        N11Button(key: const Key('open-login'), label: 'Đăng nhập lại', onPressed: session.ready ? () => Navigator.of(context).push(n11Route(LoginScreen(session: session, brand: brand, reset: reset, shop: shop))) : null)
      else ...<Widget>[
        N11Button(key: const Key('open-register'), label: registerLabel, kind: registerKind, onPressed: session.ready ? () => Navigator.of(context).push(n11Route(RegisterScreen(session: session, brand: brand, shop: shop))) : null),
        N11Button(key: const Key('open-login'), label: 'Đăng nhập', kind: ButtonKind.secondary, onPressed: session.ready ? () => Navigator.of(context).push(n11Route(LoginScreen(session: session, brand: brand, reset: reset, shop: shop))) : null),
      ],
      if (guestEntries.isNotEmpty) ...<Widget>[
        const SizedBox(height: N11Space.gap4),
        N11List(title: 'Hỗ trợ', children: guestEntries),
      ],
    ];
    if (brand.id == AppId.food) {
      return LayoutBuilder(
        builder: (BuildContext context, BoxConstraints constraints) {
          if (!constraints.hasBoundedHeight) {
            return Padding(
              padding: const EdgeInsets.fromLTRB(
                N11Space.pad,
                16,
                N11Space.pad,
                32,
              ),
              child: vstack(coreChildren),
            );
          }
          final double minH =
              (constraints.maxHeight - 48).clamp(0.0, double.infinity);
          return SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(
              N11Space.pad,
              16,
              N11Space.pad,
              32,
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: minH),
              child: Center(
                child: vstack(coreChildren),
              ),
            ),
          );
        },
      );
    }
    return vstack(<Widget>[
      ...coreChildren,
      const SizedBox(height: N11Space.gap1),
      _tools(context, signedIn: false),
    ]);
  }

  Widget _signedIn(BuildContext context) {
    final Identity? identity = session.identity;
    final String name = session.profile?.fullName ?? 'Chưa có tên';
    final List<String> roles = identity?.availableRoles ?? const <String>[];
    final bool locked = identity?.lockedWalletOnly ?? false;
    final bool deletionLocked = locked && (identity?.deletionLocked ?? false);
    final Widget body = vstack(<Widget>[
      N11AvatarCard(
        name: name,
        phone: identity?.maskedPhone ?? '',
        nameKey: const Key('account-name'),
        phoneKey: const Key('account-phone'),
        chips: <Widget>[
          const N11Chip('Khách hàng'),
          if (roles.contains('SHOP_OWNER')) const N11Chip('Chủ quán', kind: ChipKind.yellow),
          if (roles.contains('DRIVER')) const N11Chip('Shipper', kind: ChipKind.dark),
        ],
      ),
      // 11Food: a shop owner switches between the customer and shop hats here too (the server decides; the app only asks).
      if (brand.id == AppId.food && roles.contains('SHOP_OWNER')) _AccountRoleSwitch(session: session),
      if (brand.id == AppId.food &&
          !locked &&
          (shop != null || onOpenShopManage != null || onOpenShopRegister != null))
        _foodShopManageCard(
          context,
          isOwner: roles.contains('SHOP_OWNER'),
        ),
      // Only what the phone knows: a live, server-checked session. It does not claim a verified phone number (an account registered while
      // SYSTEM had the registration OTP off has an unverified one).
      if (locked)
        // A locked driver keeps the wallet and nothing else (Owner decision 2026-10-14): no new orders, no other function.
        N11Banner(
          key: const Key('locked-wallet-only'),
          kind: BannerKind.warn,
          // OD-31: an account locked because its owner asked for deletion says so; every other lock keeps the general sentence.
          title: 'Tài khoản đã khóa',
          text: deletionLocked
              ? 'Tài khoản đang trong quá trình xóa. Bạn chỉ có thể rút toàn bộ số dư ví; sau đó tài khoản sẽ được đóng.'
              : 'Bạn không nhận đơn mới và không dùng các chức năng giao hàng. Bạn vẫn xem được số dư ví, lịch sử giao dịch và gửi yêu cầu rút tiền theo điều kiện hiện hành khi mục Ví mở.',
        )
      else if (showAccountStatus && brand.id != AppId.food)
        const N11List(title: 'Trạng thái', children: <Widget>[
          N11ListItem(icon: Icons.check, title: 'Trạng thái tài khoản', sub: 'Phiên đăng nhập đang hoạt động trên máy này', trailing: N11Chip('Hoạt động', kind: ChipKind.ok)),
        ]),
      if (signedInEntries.isNotEmpty && !locked) N11List(title: signedInTitle, children: signedInEntries),
      // OD-28: the "Voucher của tôi" entry is hidden (VoucherScreen stays in the package) until the screen is complete; a menu must not
      // lead to an unfinished screen.
      _tools(context, signedIn: true),
      // OD-26: the owner's own deletion comes before logout. Hidden while the account is already locked (a wallet-only lock), since its
      // session cannot start a new deletion.
      if (!locked)
        N11List(title: null, children: <Widget>[
          N11ListItem(
            key: const Key('open-delete-account'),
            icon: Icons.delete_outline,
            title: 'Xóa tài khoản',
            sub: 'Khóa tài khoản và xử lý dữ liệu theo quy định',
            onTap: () => Navigator.of(context).push(n11Route(DeleteAccountScreen(session: session))),
          ),
        ]),
      // Logout is the LAST element of the page (below delete account); the scroll padding keeps it reachable above the bottom bar.
      N11Button(key: const Key('open-logout'), label: 'Đăng xuất', kind: ButtonKind.secondary, onPressed: () => confirmLogout(context, session)),
    ]);
    return brand.id == AppId.food ? _foodScrollable(body) : body;
  }
}

// ---- Logout (F18) ----------------------------------------------------------------------------------------------------

Future<void> confirmLogout(BuildContext context, SessionController session) async {
  final bool? yes = await showDialog<bool>(
    context: context,
    builder: (BuildContext context) => AlertDialog(
      title: const Text('Đăng xuất?'),
      content: const Text('Bạn sẽ cần đăng nhập lại để dùng tài khoản. Phiên trên máy chủ sẽ được thu hồi khi có kết nối.'),
      actions: <Widget>[
        TextButton(key: const Key('logout-cancel'), onPressed: () => Navigator.of(context).pop(false), child: const Text('Huỷ')),
        TextButton(key: const Key('logout-confirm'), onPressed: () => Navigator.of(context).pop(true), child: const Text('Đăng xuất')),
      ],
    ),
  );
  if (yes == true) {
    await session.logout();
  }
}

/// 11Food "Khách hàng | Chủ quán" switch under the account card; shown only when the server lists SHOP_OWNER. It asks the server for the
/// context (`selectContext`); the server decides and the screen follows the identity it answers.
class _AccountRoleSwitch extends StatefulWidget {
  const _AccountRoleSwitch({required this.session});

  final SessionController session;

  @override
  State<_AccountRoleSwitch> createState() => _AccountRoleSwitchState();
}

class _AccountRoleSwitchState extends State<_AccountRoleSwitch> {
  bool _busy = false;
  AuthFailure? _failure;

  Future<void> _switchTo(String target) async {
    if (_busy) {
      return;
    }
    setState(() {
      _busy = true;
      _failure = null;
    });
    try {
      await widget.session.selectContext(target);
    } on AuthFailure catch (failure) {
      if (mounted) {
        setState(() => _failure = failure);
      }
    } on Object {
      if (mounted) {
        setState(() => _failure = const AuthFailure(AuthFailureKind.badResponse));
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final String selected = widget.session.identity?.activeRole == 'SHOP_OWNER' ? 'SHOP_OWNER' : 'CUSTOMER';
    return vstack(<Widget>[
      SegmentedButton<String>(
        key: const Key('account-role-switch'),
        segments: const <ButtonSegment<String>>[
          ButtonSegment<String>(value: 'CUSTOMER', label: Text('Khách hàng'), icon: Icon(Icons.person_outline)),
          ButtonSegment<String>(value: 'SHOP_OWNER', label: Text('Chủ quán'), icon: Icon(Icons.storefront_outlined)),
        ],
        selected: <String>{selected},
        showSelectedIcon: false,
        onSelectionChanged: _busy
            ? null
            : (Set<String> next) {
                if (next.first != selected) {
                  _switchTo(next.first);
                }
              },
      ),
      if (_busy) const Center(child: Text('Đang chuyển vai trò…', key: Key('account-role-busy'), style: N11Text.caption)),
      if (_failure != null)
        N11Banner(
          key: const Key('account-role-error'),
          kind: BannerKind.error,
          title: 'Chưa chuyển được vai trò',
          text: failureMessage(_failure!),
        ),
    ]);
  }
}

// ---- Forms -----------------------------------------------------------------------------------------------------------

class N11FormScaffold extends StatelessWidget {
  const N11FormScaffold({
    super.key,
    required this.title,
    required this.children,
    required this.session,
    this.background = N11Colors.formBg,
    this.usePageGradient = false,
    this.onBack,
    this.formKey,
  });

  final String title;
  final List<Widget> children;
  final SessionController? session;
  final Color background;
  final bool usePageGradient;
  final VoidCallback? onBack;
  final GlobalKey<FormState>? formKey;

  @override
  Widget build(BuildContext context) {
    final bool useGradient =
        usePageGradient && N11PageBackground.maybeOf(context) != null;
    final Widget scaffold = Form(
      key: formKey,
      child: Scaffold(
        backgroundColor: useGradient ? Colors.transparent : background,
        body: SafeArea(
          child: Column(
            children: <Widget>[
              N11AppBar(
                title: title,
                transparent: useGradient,
                backgroundColor: useGradient ? null : background,
                borderColor: N11Colors.formDivider,
                onBack: onBack ?? () => Navigator.of(context).maybePop(),
              ),
              Expanded(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(
                    N11Space.pad,
                    N11Space.gap4,
                    N11Space.pad,
                    N11Space.gap8,
                  ),
                  child: vstack(children, gap: N11Space.formFieldGap),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    return useGradient ? N11PageBackdrop(child: scaffold) : scaffold;
  }
}

/// Banner for the last failure of a form, with "Thử lại" when the outcome of the write is unknown.
Widget _failureBanner(SessionController session) {
  final AuthFailure? failure = session.lastFailure;
  if (failure == null) {
    return const SizedBox.shrink();
  }
  return N11Banner(
    key: const Key('form-error'),
    kind: BannerKind.error,
    title: failure.kind == AuthFailureKind.invalidCredentials ? 'Thông tin chưa đúng' : 'Chưa hoàn tất',
    text: failureMessage(failure) + (failure.kind != AuthFailureKind.serverUnavailable || failure.diagnostic == null ? '' : '\n${failure.diagnostic}'),
    trailing: canRetryFailure(failure) && session.pending != null
        ? Row(children: <Widget>[
            N11Button(key: const Key('retry-pending'), label: 'Thử lại', compact: true, onPressed: session.busy ? null : session.retryPending),
            const SizedBox(width: N11Space.gap3),
            N11Button(key: const Key('cancel-pending'), label: 'Bỏ qua', compact: true, kind: ButtonKind.secondary, onPressed: session.cancelPending),
          ])
        : null,
  );
}

/// Shown at the first step after the server closed the OTP challenge for too many wrong codes (issue #117).
Widget _otpLockedBanner(bool locked) => locked
    ? const N11Banner(
        key: Key('otp-locked'),
        kind: BannerKind.error,
        title: 'Đã hủy luồng xác minh',
        text: 'Bạn đã nhập sai mã quá số lần cho phép. Dữ liệu đang nhập đã được xóa; hãy bắt đầu lại. Bạn vẫn phải đợi hết thời gian chờ trước khi yêu cầu mã mới.',
      )
    : const SizedBox.shrink();

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.session, required this.brand, this.reset, this.shop});

  final SessionController session;
  final AppBrand brand;

  /// The forgotten-password flow (public, no proof). Null = not wired in this build.
  final ResetController? reset;
  final ShopController? shop;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final TextEditingController _phone = TextEditingController();
  final TextEditingController _password = TextEditingController();

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_leaveWhenSignedIn);
  }

  @override
  void dispose() {
    widget.session.removeListener(_leaveWhenSignedIn);
    widget.session.abandon();
    _phone.dispose();
    _password.dispose();
    super.dispose();
  }

  void _leaveWhenSignedIn() {
    if (widget.session.status == SessionStatus.signedIn && mounted) {
      Navigator.of(context).popUntil((Route<dynamic> route) => route.isFirst);
    }
  }


  @override
  Widget build(BuildContext context) {
    final SessionController session = widget.session;
    return ListenableBuilder(
      listenable: session,
      builder: (BuildContext context, Widget? child) {
        final bool busy = session.busy;
        final bool wrong = session.lastFailure?.kind == AuthFailureKind.invalidCredentials;
        return N11FormScaffold(
          title: 'Đăng nhập',
          session: session,
          children: <Widget>[
            N11Heading('Chào mừng trở lại', sub: widget.brand.id == AppId.food ? 'Đăng nhập để tiếp tục với 11Food.' : 'Đăng nhập tài khoản shipper.'),
            _failureBanner(session),
            N11Field(validator: phoneError, fieldKey: const Key('login-phone'), label: 'Số điện thoại', placeholder: '0912345678', controller: _phone, keyboard: TextInputType.phone, maxLength: 20, enabled: !busy, tone: wrong ? FieldTone.error : FieldTone.normal, onChanged: () => setState(() {})),
            Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                N11Field(
                  requiredInput: true,
                  fieldKey: const Key('login-password'),
                  label: 'Mật khẩu',
                  controller: _password,
                  password: true,
                  maxLength: 128,
                  enabled: !busy,
                  tone: wrong ? FieldTone.error : FieldTone.normal,
                  onChanged: () => setState(() {}),
                ),
                if (widget.reset != null)
                  Align(
                    alignment: Alignment.centerRight,
                    child: N11Link(
                      'Quên mật khẩu?',
                      key: const Key('to-reset'),
                      compact: true,
                      onPressed: busy ? null : () => Navigator.of(context).push(n11Route(ResetScreen(controller: widget.reset!, brand: widget.brand))),
                    ),
                  )
                else
                  const Padding(
                    padding: EdgeInsets.only(top: 6),
                    child: ReasonNote(kUnavailableReason),
                  ),
              ],
            ),
            N11Button(
              key: const Key('login-submit'), validate: true,
              label: busy ? 'Đang đăng nhập…' : 'Đăng nhập',
              loading: busy,
              onPressed: busy || !session.ready ? null : () => session.login(phone: _phone.text, password: _password.text),
            ),
            if (!session.ready) const ReasonNote(kUnavailableReason),
            Center(
              child: N11Link(
                'Đăng ký',
                prefix: 'Chưa có tài khoản? ',
                key: const Key('to-register'),
                onPressed: busy ? null : () {
                  // The login form's refusal must not show on the register form.
                  session.dismissNotices();
                  Navigator.of(context).pushReplacement(n11Route(RegisterScreen(session: session, brand: widget.brand, shop: widget.shop)));
                },
              ),
            ),
          ],
        );
      },
    );
  }
}

// The Account policy page and registration popup share the same official text.
const String kTermsTitle = 'Điều khoản sử dụng';
const String kPrivacyTitle = 'Chính sách quyền riêng tư';
const String kConsentLabel = 'Tôi đồng ý với Điều khoản sử dụng và Chính sách quyền riêng tư.';

/// Official policy content, available to users without registration.
class PolicyScreen extends StatelessWidget {
  const PolicyScreen({super.key, required this.session});

  final SessionController session;

  @override
  Widget build(BuildContext context) {
    return N11FormScaffold(
      title: 'Chính sách và điều khoản',
      session: session,
      children: <Widget>[
        if (legalOriginOf(session) != null)
          N11Card(
            child: LegalPageLinks(key: const Key('policy-links'), origin: legalOriginOf(session)),
          ),
        const N11Card(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(kTermsTitle, style: N11Text.bodyStrong),
              SizedBox(height: N11Space.gap2),
              LegalPolicyContent(key: Key('policy-terms'), sections: kTermsPolicySections),
              SizedBox(height: N11Space.gap3),
              Text(kPrivacyTitle, style: N11Text.bodyStrong),
              SizedBox(height: N11Space.gap2),
              LegalPolicyContent(key: Key('policy-privacy'), sections: kPrivacyPolicySections),
            ],
          ),
        ),
      ],
    );
  }
}

class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key, required this.session, required this.brand, this.shop});

  final SessionController session;
  final AppBrand brand;
  final ShopController? shop;

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final TextEditingController _phone = TextEditingController();
  final TextEditingController _name = TextEditingController();
  final TextEditingController _password = TextEditingController();
  final TextEditingController _confirm = TextEditingController();
  final FormFeedback _feedback = FormFeedback();
  bool _purposeAttempted = false;
  bool _otpPage = false;
  bool _lockHandled = false;
  bool get _ship => widget.brand.id == AppId.ship;
  final TextEditingController _code = TextEditingController();
  late final PhoneVerificationController _otp = PhoneVerificationController(transport: widget.session.api.transport);
  Timer? _tick;
  bool _agree = false;
  int _step = 0;
  bool? _owner;
  bool _leaving = false;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_leaveWhenSignedIn);
    _otp.addListener(_otpChanged);
    widget.session.loadRegistrationMode();
  }

  @override
  void dispose() {
    _tick?.cancel();
    _otp.removeListener(_otpChanged);
    _otp.dispose();
    widget.session.removeListener(_leaveWhenSignedIn);
    widget.session.abandon();
    _phone.dispose();
    _name.dispose();
    _password.dispose();
    _confirm.dispose();
    _code.dispose();
    super.dispose();
  }

  /// The server closed the challenge (too many wrong codes): back to the FIRST step with the temporary data of this flow wiped (code,
  /// password, name, purpose, consent). The number stays typed and the cooldown stays (the controller and the server keep it). No
  /// existing account is touched: nothing here reads or changes one.
  void _otpChanged() {
    if (_otp.lockedOut && !_lockHandled) {
      _lockHandled = true;
      _code.clear();
      _password.clear();
      _confirm.clear();
      _name.clear();
      _agree = false;
      _owner = null;
      _purposeAttempted = false;
      _step = 0;
      _otpPage = false;
      if (mounted) {
        setState(() {});
      }
    } else if (!_otp.lockedOut) {
      _lockHandled = false;
    }
    if (_tick == null && !_otp.canResend && _otp.step != OtpStep.verified) {
      _tick = Timer.periodic(const Duration(seconds: 1), (Timer timer) {
        if (!mounted || _otp.canResend || _otp.step == OtpStep.verified) {
          timer.cancel();
          _tick = null;
        }
        if (mounted) {
          setState(() {});
        }
      });
    }
  }

  /// The proof belongs to ONE number: editing the phone drops the challenge and the proof.
  void _phoneEdited() {
    final String? requestedFor = _otp.phone;
    if (requestedFor != null && requestedFor != _phone.text.trim()) {
      _otp.reset();
      _code.clear();
    }
    setState(() {});
  }

  Future<void> _completeOtp() async {
    if (await _otp.verify(_code.text) && mounted && _otpPage && _valid) {
      await widget.session.register(phone: _phone.text, password: _password.text, fullName: _name.text, verificationToken: _otp.token);
    }
  }

  List<Widget> _otpSection(bool busy) {
    final bool verified = _otp.step == OtpStep.verified;
    final AuthFailure? failure = _otp.failure;
    final String? note = switch (_otp.delivery) {
      OtpDelivery.failed => 'Không gửi được tin nhắn. Hãy gửi lại mã.',
      OtpDelivery.expired => 'Mã đã hết hạn hoặc chưa gửi được. Hãy gửi lại mã.',
      OtpDelivery.uncertain => 'Chưa chắc tin nhắn đã đến. Nếu bạn đã nhận được mã, hãy nhập; nếu không, hãy gửi lại.',
      OtpDelivery.closed => 'Mã này không dùng được nữa. Hãy gửi mã mới.',
      _ => null,
    };
    if (_ship) {
      return <Widget>[
        if (verified)
          const N11Banner(key: Key('otp-verified'), kind: BannerKind.success, title: 'Đã xác minh số điện thoại')
        else ...<Widget>[
          if (failure != null) N11Banner(key: const Key('otp-error'), kind: BannerKind.error, title: 'Chưa xác minh được', text: failureMessage(failure)),
          if (_otp.step == OtpStep.waiting) const N11Banner(key: Key('otp-waiting'), kind: BannerKind.info, title: 'Đang gửi tin nhắn…', text: 'Bạn có thể nhập mã khi tin nhắn đã được gửi.'),
          if (note != null) N11Banner(key: const Key('otp-note'), kind: BannerKind.warn, title: 'Lưu ý', text: note),
          RegistrationOtpInput(controller: _code, enabled: !busy && _otp.step == OtpStep.sent, onChanged: () => setState(() {})),
          N11Button(
            key: const Key('otp-verify'),
            label: _otp.step == OtpStep.verifying ? 'Đang kiểm tra…' : 'Xác nhận mã',
            loading: _otp.step == OtpStep.verifying,
            onPressed: busy || _otp.step != OtpStep.sent || _code.text.length != 6 ? null : _completeOtp,
          ),
          const Text('Không nhận được mã?', textAlign: TextAlign.center, style: N11Text.caption),
          N11Link(
            _otp.step == OtpStep.requesting ? 'Đang gửi…' : 'Gửi lại mã',
            key: const Key('otp-request'),
            onPressed: busy || !_otp.canResend ? null : () { if (_validate(phoneOnly: true)) _otp.request(_phone.text); },
          ),
          if (!_otp.canResend && _otp.resendSeconds > 0)
            Text('Gửi lại sau ${formatWait(_otp.resendSeconds)}', key: const Key('otp-resend-countdown'), textAlign: TextAlign.center, style: N11Text.caption),
        ],
      ];
    }
    return <Widget>[
      if (verified)
        const N11Banner(key: Key('otp-verified'), kind: BannerKind.success, title: 'Đã xác minh số điện thoại')
      else ...<Widget>[
        const N11Banner(key: Key('required-note'), kind: BannerKind.info, title: 'Xác minh số điện thoại', text: 'Mã gồm 6 số được gửi bằng tin nhắn SMS đến số điện thoại đăng ký.'),
        if (failure != null) N11Banner(key: const Key('otp-error'), kind: BannerKind.error, title: 'Chưa xác minh được', text: failureMessage(failure)),
        if (note != null && _otp.step == OtpStep.idle) N11Banner(key: const Key('otp-note'), kind: BannerKind.warn, title: 'Mã chưa dùng được', text: note),
        if (_otp.step == OtpStep.waiting) const N11Banner(key: Key('otp-waiting'), kind: BannerKind.info, title: 'Đang gửi tin nhắn…', text: 'Vui lòng đợi, chưa nhập mã khi tin nhắn chưa được gửi đi.'),
        if (_otp.step == OtpStep.sent && note != null) N11Banner(key: const Key('otp-note'), kind: BannerKind.warn, title: 'Lưu ý', text: note),
        N11Button(
          key: const Key('otp-request'),
          label: !_otp.canResend && !_otp.busy ? 'Gửi lại sau ${formatWait(_otp.resendSeconds)}' : _otp.step == OtpStep.requesting ? 'Đang gửi…' : (_otp.step == OtpStep.idle && _otp.phone == null ? 'Gửi mã xác minh' : 'Gửi lại mã'),
          kind: _otp.step == OtpStep.idle && _otp.phone == null ? ButtonKind.primary : ButtonKind.secondary,
          loading: _otp.step == OtpStep.requesting,
          onPressed: busy || !_otp.canResend ? null : () { if (_validate(phoneOnly: true)) _otp.request(_phone.text); },
        ),
        if (_otp.canEnterCode) ...<Widget>[
          N11Field(hint: failure == null ? null : failureMessage(failure), tone: failure == null ? FieldTone.normal : FieldTone.error, fieldKey: const Key('otp-code'), label: 'Mã xác minh', placeholder: '6 số', controller: _code, keyboard: TextInputType.number, maxLength: 6, enabled: _otp.step == OtpStep.sent, onChanged: () => setState(() {})),
          N11Button(
            key: const Key('otp-verify'),
            label: _otp.step == OtpStep.verifying ? 'Đang kiểm tra…' : 'Xác nhận mã',
            loading: _otp.step == OtpStep.verifying,
            onPressed: _otp.step != OtpStep.sent || !RegExp(r'^\d{6}$').hasMatch(_code.text.trim()) ? null : () => _otp.verify(_code.text),
          ),
        ],
      ],
    ];
  }

  /// The recovery flow: its own controller and wording, the same public routes family; OTP is always required.
  void _openRecovery(BuildContext context) {
    final ResetController recovery = ResetController(transport: widget.session.api.transport, session: widget.session, endpoints: ResetEndpoints.recover);
    Navigator.of(context).push(n11Route(ResetScreen(controller: recovery, brand: widget.brand, recovery: true)));
  }

  void _leaveWhenSignedIn() {
    if (widget.session.status == SessionStatus.signedIn && mounted && !_leaving) {
      _leaving = true;
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('Đăng ký thành công.')));
      final NavigatorState navigator = Navigator.of(context);
      navigator.popUntil((Route<dynamic> route) => route.isFirst);
      if (widget.brand.id == AppId.food && _owner == true && widget.shop != null) {
        navigator.push(n11Route(ShopStartScreen(controller: widget.shop!)));
      }
    }
  }

  void _showPolicyPopup() {
    showRegistrationPoliciesPopup(context, origin: legalOriginOf(widget.session));
  }

  Widget _registrationConsent({required bool disabled}) => KeyedSubtree(
    key: _feedback.key('consent'),
    child: RegistrationConsentCheckbox(
      value: _agree,
      onChanged: disabled ? null : (bool? value) => setState(() => _agree = value ?? false),
      onViewPolicy: _showPolicyPopup,
    ),
  );

  Map<String, String?> get _detailsErrors => <String, String?>{
    'name': textError(_name.text, 'họ và tên', 120),
    'password': passwordError(_password.text),
    'confirm': _confirm.text.isEmpty ? 'Nhập lại mật khẩu.' : _confirm.text != _password.text ? 'Mật khẩu nhập lại chưa khớp.' : null,
    'consent': _agree ? null : 'Bạn cần đồng ý với Điều khoản sử dụng và Chính sách bảo mật.',
  };

  Map<String, String?> get _errors => <String, String?>{'phone': otpPhoneError(_phone.text), ..._detailsErrors};
  bool get _valid => _errors.values.every((String? error) => error == null);
  bool get _detailsValid => _detailsErrors.values.every((String? error) => error == null);
  String? _error(String id) => _feedback.message(_errors[id]);
  bool _validate({bool detailsOnly = false, bool phoneOnly = false}) {
    final bool valid = _feedback.validate(phoneOnly ? <String, String?>{'phone': otpPhoneError(_phone.text)} : detailsOnly ? _detailsErrors : _errors);
    setState(() {});
    return valid;
  }

  Widget _foodForm(SessionController session, bool busy, bool open, bool taken) {
    final bool locked = busy || _otp.busy || session.pending != null;
    void back() {
      if (locked) return;
      if (_step > 0) { setState(() => _step--); } else { Navigator.of(context).maybePop(); }
    }
    return PopScope(
      canPop: _step == 0 && !locked,
      onPopInvokedWithResult: (bool didPop, Object? result) { if (!didPop) back(); },
      child: N11FormScaffold(
        title: 'Đăng ký · ${_step + 1}/3', session: session, onBack: back,
        children: <Widget>[
          N11Heading(<String>['Tạo tài khoản', 'Mục đích sử dụng', 'Số điện thoại & OTP'][_step]),
          if (_step == 0) _otpLockedBanner(_otp.lockedOut),
          if (session.lastFailure?.kind == AuthFailureKind.accountRecoverable || _otp.failure?.kind == AuthFailureKind.accountRecoverable)
            N11Banner(
              key: const Key('recover-account'),
              kind: BannerKind.warn,
              title: 'Tài khoản này đã khóa theo yêu cầu xóa',
              text: 'Số điện thoại này thuộc một tài khoản cũ. Bạn có thể khôi phục: xác minh mã SMS rồi đặt mật khẩu mới. Dữ liệu cũ được giữ nguyên.',
              trailing: N11Button(key: const Key('recover-open'), label: 'Khôi phục tài khoản', compact: true, onPressed: locked ? null : () => _openRecovery(context)),
            )
          else
            _failureBanner(session),
          if (_step == 2 && session.registrationMode == RegistrationMode.notRequired)
            const N11Banner(
              key: Key('not-required-note'),
              kind: BannerKind.info,
              title: 'Đăng ký không cần mã xác minh',
              text: 'Số điện thoại sẽ ở trạng thái chưa xác minh. Hãy nhập đúng số của bạn: số này dùng để đăng nhập và khôi phục tài khoản.',
            ),
          if (_step == 0) ...<Widget>[
            N11Field(key: _feedback.key('name'), hint: _error('name'), tone: _error('name') == null ? FieldTone.normal : FieldTone.error, fieldKey: const Key('register-name'), label: 'Họ và tên', placeholder: 'Nguyễn Văn An', controller: _name, maxLength: 120, enabled: !locked, onChanged: () => setState(() {})),
            N11Field(key: _feedback.key('password'), tone: _error('password') == null ? FieldTone.normal : FieldTone.error, fieldKey: const Key('register-password'), label: 'Mật khẩu', controller: _password, password: true, maxLength: 128, enabled: !locked, hint: _error('password') ?? 'Dùng từ 8 đến 128 ký tự.', onChanged: () => setState(() {})),
            N11Field(key: _feedback.key('confirm'), fieldKey: const Key('register-confirm'), label: 'Nhập lại mật khẩu', controller: _confirm, password: true, maxLength: 128, enabled: !locked, hint: _error('confirm') ?? (_confirm.text.isNotEmpty && _confirm.text != _password.text ? 'Mật khẩu chưa khớp.' : null), tone: _error('confirm') != null || (_confirm.text.isNotEmpty && _confirm.text != _password.text) ? FieldTone.error : FieldTone.normal, onChanged: () => setState(() {})),
            _registrationConsent(disabled: locked),
            if (_error('consent') != null) Text(_error('consent')!, style: const TextStyle(color: N11Colors.error)),
            N11Button(key: const Key('register-next'), label: 'Tiếp tục', onPressed: locked ? null : () { if (_validate(detailsOnly: true)) setState(() => _step = 1); }),
          ],
          if (_step == 1) ...<Widget>[
            for (final bool owner in <bool>[false, true])
              N11Card(child: Material(color: Colors.transparent, child: ListTile(key: Key(owner ? 'purpose-owner' : 'purpose-customer'), selected: _owner == owner, selectedTileColor: N11Colors.yellow.withValues(alpha: 0.2), leading: Icon(owner ? Icons.storefront_outlined : Icons.person_outline), title: Text(owner ? 'Chủ quán' : 'Khách hàng'), subtitle: Text(owner ? 'Gửi hồ sơ đăng ký quán sau khi xác minh. Chỉ bán hàng sau khi được duyệt.' : 'Tìm quán và đặt món khi tính năng sẵn sàng.'), trailing: Icon(_owner == owner ? Icons.radio_button_checked : Icons.radio_button_off), onTap: locked ? null : () => setState(() => _owner = owner)))),
            const ReasonNote('Bạn là khách hàng. Muốn mở quán, đăng ký trong mục Tài khoản.'),
            if (_purposeAttempted && _owner == null) const Text('Chọn Khách hàng hoặc Chủ quán để tiếp tục.', style: TextStyle(color: N11Colors.error)),
            N11Button(key: const Key('purpose-next'), label: 'Tiếp tục', onPressed: locked ? null : () => setState(() { _purposeAttempted = true; if (_owner != null) _step = 2; })),
          ],
          if (_step == 2) ...<Widget>[
            N11Field(key: _feedback.key('phone'), fieldKey: const Key('register-phone'), label: 'Số điện thoại', placeholder: '0912345678', controller: _phone, keyboard: TextInputType.phone, maxLength: 20, enabled: !locked && _otp.phone == null, tone: taken || _error('phone') != null ? FieldTone.error : FieldTone.normal, hint: taken ? 'Số điện thoại này đã có tài khoản.' : _error('phone'), onChanged: _phoneEdited),
            if (_otp.phone != null) N11Link('Đổi số điện thoại', key: const Key('otp-change-phone'), onPressed: locked ? null : () { _otp.reset(); _code.clear(); setState(() {}); }),
            if (session.registrationMode == RegistrationMode.required) ..._otpSection(locked),
            if (session.registrationMode == RegistrationMode.unknown) N11Banner(kind: BannerKind.warn, title: 'Chưa đọc được cấu hình đăng ký', trailing: N11Button(label: 'Thử lại', onPressed: session.loadRegistrationMode)),
            N11Button(key: const Key('register-submit'), label: busy ? 'Đang đăng ký…' : 'Hoàn tất đăng ký', loading: busy, onPressed: locked || !open || !_detailsValid || _owner == null ? null : () { if (_validate(phoneOnly: true)) session.register(phone: _phone.text, password: _password.text, fullName: _name.text, verificationToken: _otp.token); }),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final SessionController session = widget.session;
    return ListenableBuilder(
      listenable: Listenable.merge(<Listenable>[session, _otp]),
      builder: (BuildContext context, Widget? child) {
        final bool busy = session.busy;
        final RegistrationMode mode = session.registrationMode;
        // With the SMS proof the submit needs the verified code; when SYSTEM turned the registration OTP off there is no code step.
        final bool open = session.ready && ((mode == RegistrationMode.required && _otp.token != null) || mode == RegistrationMode.notRequired);
        final bool taken = session.lastFailure?.kind == AuthFailureKind.phoneRegistered;
        // A phone that belongs to an account locked at its owner's request is recovered, never registered again.
        final bool recoverable = session.lastFailure?.kind == AuthFailureKind.accountRecoverable || _otp.failure?.kind == AuthFailureKind.accountRecoverable;
        final bool food = widget.brand.id == AppId.food;
        if (_ship && _otpPage) {
          void back() => setState(() => _otpPage = false);
          return PopScope(
            canPop: false,
            onPopInvokedWithResult: (bool didPop, Object? result) {
              if (!didPop && !busy && !_otp.busy) back();
            },
            child: N11FormScaffold(
              title: 'Xác thực số điện thoại',
              background: N11Colors.white,
              session: session,
              onBack: busy || _otp.busy ? () {} : back,
              children: <Widget>[
                const Text('Bước 2/2 · Nhập mã OTP gồm 6 số được gửi qua SMS đến', textAlign: TextAlign.center, style: N11Text.lead),
                Text(_phone.text.trim(), key: const Key('register-otp-phone'), textAlign: TextAlign.center, style: N11Text.h2),
                N11Link('Sửa số điện thoại', key: const Key('register-edit-phone'), onPressed: busy || _otp.busy ? null : back),
                _failureBanner(session),
                ..._otpSection(busy),
                if (_otp.token != null)
                  N11Button(
                    key: const Key('register-submit'),
                    label: busy ? 'Đang đăng ký…' : 'Hoàn tất đăng ký',
                    loading: busy,
                    onPressed: busy || !_valid ? null : () => session.register(phone: _phone.text, password: _password.text, fullName: _name.text, verificationToken: _otp.token),
                  ),
              ],
            ),
          );
        }
        if (food) return _foodForm(session, busy, open, taken);
        return N11FormScaffold(
          title: 'Đăng ký',
          background: _ship ? N11Colors.white : N11Colors.bg,
          session: session,
          children: <Widget>[
            N11Heading(food ? 'Tạo tài khoản 11Food' : 'Đăng ký shipper', sub: food ? 'Tài khoản khách hàng dùng để đặt món.' : 'Bước 1/2 · Tạo tài khoản để bắt đầu cùng 11Ship', size: _ship ? 22 : null),
            _otpLockedBanner(_otp.lockedOut),
            if (mode == RegistrationMode.unknown && session.ready)
              N11Banner(
                key: const Key('config-unknown'),
                kind: BannerKind.warn,
                title: 'Chưa đọc được cấu hình đăng ký',
                text: 'Chưa thể đăng ký vì ứng dụng không đoán cách xác minh của máy chủ.',
                trailing: N11Button(key: const Key('reload-config'), label: 'Thử lại', compact: true, kind: ButtonKind.secondary, onPressed: session.loadRegistrationMode),
              ),
            if (mode == RegistrationMode.notRequired)
              const N11Banner(
                key: Key('not-required-note'),
                kind: BannerKind.info,
                title: 'Đăng ký không cần mã xác minh',
                text: 'Số điện thoại sẽ ở trạng thái chưa xác minh. Hãy nhập đúng số của bạn: số này dùng để đăng nhập và khôi phục tài khoản.',
              ),
            if (recoverable)
              N11Banner(
                key: const Key('recover-account'),
                kind: BannerKind.warn,
                title: 'Tài khoản này đã khóa theo yêu cầu xóa',
                text: 'Số điện thoại này thuộc một tài khoản cũ. Bạn có thể khôi phục: xác minh mã SMS rồi đặt mật khẩu mới. Dữ liệu cũ được giữ nguyên.',
                trailing: N11Button(key: const Key('recover-open'), label: 'Khôi phục tài khoản', compact: true, onPressed: busy ? null : () => _openRecovery(context)),
              )
            else
              _failureBanner(session),
            N11Field(
              key: _feedback.key('phone'),
              fieldKey: const Key('register-phone'),
              label: 'Số điện thoại',
              placeholder: '0912345678',
              controller: _phone,
              keyboard: TextInputType.phone,
              maxLength: 20,
              enabled: !busy,
              tone: taken || _error('phone') != null ? FieldTone.error : FieldTone.normal,
              hint: taken ? 'Số điện thoại này đã có tài khoản.' : _error('phone'),
              onChanged: _phoneEdited,
            ),
            if (!_ship && mode == RegistrationMode.required) ..._otpSection(busy),
            N11Field(key: _feedback.key('name'), hint: _error('name'), tone: _error('name') == null ? FieldTone.normal : FieldTone.error, fieldKey: const Key('register-name'), label: 'Họ và tên', placeholder: 'Nguyễn Văn An', controller: _name, maxLength: 120, enabled: !busy, onChanged: () => setState(() {})),
            N11Field(
              key: _feedback.key('password'),
              tone: _error('password') == null ? FieldTone.normal : FieldTone.error,
              fieldKey: const Key('register-password'),
              label: 'Mật khẩu',
              controller: _password,
              password: true,
              maxLength: 128,
              enabled: !busy,
              hint: _error('password') ?? 'Dùng từ 8 đến 128 ký tự.',
              onChanged: () => setState(() {}),
            ),
            if (_ship)
              N11Field(key: _feedback.key('confirm'), tone: _error('confirm') != null || (_confirm.text.isNotEmpty && _confirm.text != _password.text) ? FieldTone.error : FieldTone.normal, fieldKey: const Key('register-confirm-password'), label: 'Nhập lại mật khẩu', controller: _confirm, password: true, maxLength: 128, enabled: !busy, hint: _error('confirm') ?? (_confirm.text.isNotEmpty && _confirm.text != _password.text ? 'Mật khẩu nhập lại chưa khớp.' : null), onChanged: () => setState(() {})),
            _registrationConsent(disabled: busy),
            if (_error('consent') != null) Text(_error('consent')!, style: const TextStyle(color: N11Colors.error)),
            if (food) N11Banner(
              kind: BannerKind.info,
              title: food ? 'Muốn mở quán?' : 'Muốn nhận đơn giao?',
              text: food
                  ? 'Mở Quản lý cửa hàng sau khi đăng ký, trong mục Tài khoản. Bạn vẫn giữ vai trò khách hàng.'
                  : 'Gửi hồ sơ shipper sau khi đăng ký, trong mục Tài khoản. Bạn vẫn giữ vai trò khách hàng; nhận đơn chưa mở.',
            ),
            N11Button(
              key: const Key('register-submit'),
              label: busy ? 'Đang đăng ký…' : (_ship ? 'Tiếp tục' : 'Hoàn tất đăng ký'),
              loading: busy,
              onPressed: busy || (_ship ? !session.ready || mode == RegistrationMode.unknown : !open) ? null : () {
                if (!_validate()) return;
                if (_ship && mode == RegistrationMode.required) {
                  setState(() => _otpPage = true);
                  if (_otp.phone == null) _otp.request(_phone.text);
                } else {
                  session.register(phone: _phone.text, password: _password.text, fullName: _name.text, verificationToken: _otp.token);
                }
              },
            ),
            if (!session.ready) const ReasonNote(kUnavailableReason),
          ],
        );
      },
    );
  }
}

class ChangePasswordScreen extends StatefulWidget {
  const ChangePasswordScreen({super.key, required this.session});
  final SessionController session;
  @override
  State<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends State<ChangePasswordScreen> {
  final TextEditingController _current = TextEditingController();
  final TextEditingController _next = TextEditingController();
  final TextEditingController _confirm = TextEditingController();
  final GlobalKey<FormState> _form = GlobalKey<FormState>();
  bool _busy = false;
  bool _saved = false;
  AuthFailure? _failure;
  String? _pendingBody;
  String? _pendingKey;
  @override
  void initState() {
    super.initState();
    widget.session.addListener(_sessionChanged);
  }
  void _sessionChanged() {
    if (mounted && widget.session.status != SessionStatus.signedIn) {
      Navigator.of(context).popUntil((Route<dynamic> route) => route.isFirst);
    }
  }
  @override
  void dispose() {
    widget.session.removeListener(_sessionChanged);
    _current.dispose(); _next.dispose(); _confirm.dispose();
    super.dispose();
  }
  Future<void> _save() async {
    if (_busy) return;
    final String body = _pendingBody ?? jsonEncode(<String, Object?>{'current_password': _current.text, 'new_password': _next.text});
    final String key = _pendingKey ?? newIdempotencyKey();
    setState(() { _busy = true; _failure = null; _saved = false; _pendingBody = body; _pendingKey = key; });
    try {
      final ApiResponse response = await widget.session.protectedCall('POST', '/v1/client-auth/change-password', body: body, idempotencyKey: key);
      if (response.status != 200) throw failureOf(response);
      final Object? data = response.data;
      if (data is! Map<String, Object?> || data['changed'] != true) throw const AuthFailure(AuthFailureKind.badResponse);
      if (!mounted) return;
      setState(() { _saved = true; _pendingBody = null; _pendingKey = null; _current.clear(); _next.clear(); _confirm.clear(); });
      _form.currentState?.reset();
    } on AuthFailure catch (failure) {
      if (!mounted) return;
      setState(() { _failure = failure; if (!failure.outcomeUnknown) { _pendingBody = null; _pendingKey = null; } });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
  @override
  Widget build(BuildContext context) {
    final bool locked = _busy || _pendingBody != null;
    return N11FormScaffold(formKey: _form, title: 'Đổi mật khẩu', session: widget.session, children: <Widget>[
      const ReasonNote('Dùng từ 8 đến 128 ký tự. Sau khi đổi, các phiên khác sẽ được đăng xuất.'),
      if (_saved) const N11Banner(key: Key('password-saved'), kind: BannerKind.success, title: 'Đã đổi mật khẩu', text: 'Bạn có thể dùng mật khẩu mới để đăng nhập.'),
      if (_failure != null) N11Banner(key: const Key('password-error'), kind: BannerKind.error, title: 'Chưa đổi được mật khẩu', text: _failure!.kind == AuthFailureKind.invalidCredentials ? 'Mật khẩu hiện tại không đúng.' : failureMessage(_failure!)),
      N11Field(requiredInput: true, fieldKey: const Key('password-current'), label: 'Mật khẩu hiện tại', controller: _current, password: true, maxLength: 128, enabled: !locked, onChanged: () => setState(() {})),
      N11Field(validator: passwordError, fieldKey: const Key('password-new'), label: 'Mật khẩu mới', controller: _next, password: true, maxLength: 128, enabled: !locked, onChanged: () => setState(() {})),
      N11Field(validator: (String value) => confirmPasswordError(value, _next.text), fieldKey: const Key('password-confirm'), label: 'Nhập lại mật khẩu mới', controller: _confirm, password: true, maxLength: 128, enabled: !locked, hint: _confirm.text.isNotEmpty && _confirm.text != _next.text ? 'Mật khẩu chưa khớp.' : null, onChanged: () => setState(() {})),
      N11Button(key: const Key('password-submit'), validate: _pendingBody == null, label: _busy ? 'Đang lưu…' : _pendingBody != null ? 'Thử lại' : 'Đổi mật khẩu', loading: _busy, onPressed: _busy || widget.session.status != SessionStatus.signedIn ? null : _save),
    ]);
  }
}

// ---- Account deletion (OD-26, Owner order 2026-11-23) ----------------------------------------------------------------------------------------------

String _vndText(int amount) {
  final String digits = amount.toString();
  final StringBuffer out = StringBuffer();
  for (int i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 == 0) out.write('.');
    out.write(digits[i]);
  }
  return '${out.toString()} đ';
}

String _blockerText(ErasureBlocker blocker) {
  switch (blocker.code) {
    case 'ACTIVE_WORK':
      return blocker.items.isEmpty
          ? 'Còn đơn hoặc việc đang xử lý. Hãy hoàn tất hoặc chờ chúng kết thúc.'
          : 'Còn đơn hoặc việc đang xử lý (${blocker.items.join(', ')}). Hãy hoàn tất hoặc chờ chúng kết thúc.';
    case 'WALLET_HELD':
      return 'Ví đang giữ tiền chưa xử lý xong. Hãy chờ xử lý xong trước khi xóa tài khoản.';
    case 'WALLET_AT_OR_ABOVE_MINIMUM':
      return 'Số dư ví còn từ mức rút tối thiểu. Hãy rút hết số dư trước khi xóa tài khoản.';
    case 'ALREADY_LOCKED':
      return 'Tài khoản này đã bị khóa.';
    default:
      return 'Chưa thể xóa tài khoản lúc này.';
  }
}

/// The owner's own deletion of this account, started in the app: the pre-check (what blocks it), the forfeit of a small balance that the owner
/// must agree to, a one-time code by SMS, and the confirmation. The answer is the lock (this device signs out) or a failure that keeps the form.
class DeleteAccountScreen extends StatefulWidget {
  const DeleteAccountScreen({super.key, required this.session});
  final SessionController session;
  @override
  State<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

class _DeleteAccountScreenState extends State<DeleteAccountScreen> {
  final TextEditingController _otp = TextEditingController();
  final GlobalKey<FormState> _form = GlobalKey<FormState>();
  late final AccountDeletionController _controller = AccountDeletionController(session: widget.session);
  bool _agreeForfeit = false;
  bool _balanceChanged = false;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_sessionChanged);
    _controller.addListener(_changed);
    _controller.loadPrecheck();
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  void _sessionChanged() {
    // The session is gone (the deletion was confirmed, or a sign-out elsewhere): back to the Account tab, which shows the guest state.
    if (mounted && widget.session.status != SessionStatus.signedIn) {
      Navigator.of(context).popUntil((Route<dynamic> route) => route.isFirst);
    }
  }

  @override
  void dispose() {
    widget.session.removeListener(_sessionChanged);
    _controller.removeListener(_changed);
    _controller.dispose();
    _otp.dispose();
    super.dispose();
  }

  Future<void> _sendCode() async {
    final ErasurePrecheck? pre = _controller.precheck;
    if (pre == null || !pre.ready) return;
    await _controller.sendCode(acceptForfeit: pre.hasForfeit && _agreeForfeit, forfeitVnd: pre.forfeitVnd);
    await _reloadChangedBalance();
  }

  Future<void> _confirmAndSubmit() async {
    final ErasurePrecheck? pre = _controller.precheck;
    final bool? yes = await showDialog<bool>(
      context: context,
      builder: (BuildContext dialogContext) => AlertDialog(
        title: const Text('Xóa tài khoản?'),
        content: const Text('Sau khi xác nhận, bạn sẽ bị đăng xuất và không thể hủy yêu cầu này. Tài khoản sẽ được xóa trong vòng một phút.'),
        actions: <Widget>[
          TextButton(key: const Key('delete-confirm-cancel'), onPressed: () => Navigator.of(dialogContext).pop(false), child: const Text('Huỷ')),
          TextButton(key: const Key('delete-confirm-yes'), onPressed: () => Navigator.of(dialogContext).pop(true), child: const Text('Xóa tài khoản')),
        ],
      ),
    );
    if (yes == true && pre != null) {
      await _controller.confirm(otp: _otp.text, acceptForfeit: pre.hasForfeit && _agreeForfeit, forfeitVnd: pre.forfeitVnd);
      await _reloadChangedBalance();
    }
  }

  Future<void> _reloadChangedBalance() async {
    if (!mounted || _controller.failure?.code != 'ACCOUNT_ERASURE_CONSENT_REQUIRED') return;
    _otp.clear();
    setState(() {
      _agreeForfeit = false;
      _balanceChanged = true;
    });
    await _controller.loadPrecheck();
  }

  @override
  Widget build(BuildContext context) {
    final AccountDeletionController c = _controller;
    final ErasurePrecheck? pre = c.precheck;
    final bool shipper = widget.session.identity?.availableRoles.contains('DRIVER') ?? false;
    final bool finished = c.outcome != null;
    final AuthFailure? failure = c.failure;
    final bool ready = pre != null && pre.ready;
    final bool needsAgreement = pre != null && pre.ready && pre.hasForfeit;
    final bool agreed = !needsAgreement || _agreeForfeit;
    final bool canSendCode = ready && agreed && !c.busy && !finished && !c.codeSent && widget.session.status == SessionStatus.signedIn;
    final bool canConfirm = c.codeSent && _otp.text.trim().length == 6 && !c.busy && !finished;
    return N11FormScaffold(formKey: _form, title: 'Xóa tài khoản', session: widget.session, children: <Widget>[
      N11Banner(
        key: const Key('delete-explain'),
        kind: BannerKind.warn,
        title: 'Xóa tài khoản không thể hoàn tác',
        text: 'Sau khi xác nhận:\n'
            '${shipper ? '• Bạn bị đăng xuất ngay. Tài khoản được xóa trong vòng một phút.\n' : '• Bạn bị đăng xuất ngay và không đăng nhập lại được bằng tài khoản này.\n'}'
            '• Phiên đăng nhập trên mọi thiết bị bị thu hồi.\n'
            '• Thông tin cá nhân (tên, số điện thoại, email, mật khẩu, ảnh đại diện, phiên đăng nhập) được xóa. Đơn hàng và giao dịch được giữ để đối soát.',
      ),
      if (c.outcome == AccountErasureOutcome.scheduled)
        const N11Banner(
          key: Key('delete-scheduled'),
          kind: BannerKind.warn,
          title: 'Đã ghi nhận yêu cầu xóa',
          text: 'Tài khoản sẽ được xóa trong vòng một phút. Số điện thoại có thể đăng ký lại sau đó.',
        ),
      if (pre != null && !pre.ready)
        N11Banner(
          key: const Key('delete-blocked'),
          kind: BannerKind.error,
          title: 'Chưa thể xóa tài khoản',
          text: pre.blockers.map(_blockerText).join('\n'),
        ),
      if (_balanceChanged && !finished && !c.codeSent)
        const N11Banner(
          key: Key('delete-balance-changed'),
          kind: BannerKind.warn,
          title: 'Số dư đã thay đổi',
          text: 'Hãy xem lại số dư trước khi tiếp tục.',
        ),
      if (pre != null && needsAgreement)
        N11Banner(
          key: const Key('delete-forfeit'),
          kind: BannerKind.warn,
          title: 'Số dư nhỏ hơn mức rút tối thiểu',
          text: 'Số dư ${_vndText(pre.balanceVnd)} dưới mức rút tối thiểu ${_vndText(pre.withdrawMinVnd)} sẽ không được hoàn lại khi xóa tài khoản. Số tiền này được ghi vào sổ giao dịch để đối soát.',
        ),
      if (needsAgreement && !c.codeSent)
        CheckboxListTile(
          key: const Key('delete-forfeit-agree'),
          value: _agreeForfeit,
          onChanged: c.busy ? null : (bool? value) => setState(() => _agreeForfeit = value ?? false),
          title: const Text('Tôi đồng ý để số dư này không được hoàn lại'),
          controlAffinity: ListTileControlAffinity.leading,
        ),
      if (failure != null)
        N11Banner(
          key: const Key('delete-error'),
          kind: BannerKind.error,
          title: failure.kind == AuthFailureKind.otpInvalid ? 'Mã xác nhận chưa đúng' : 'Chưa xóa được tài khoản',
          text: failure.kind == AuthFailureKind.otpInvalid ? 'Mã xác nhận chưa đúng. Hãy nhập lại mã trong tin nhắn.' : failureMessage(failure),
        ),
      if (!c.codeSent)
        N11Button(
          key: const Key('delete-send-code'),
          label: 'Gửi mã xác nhận',
          loading: c.busy,
          onPressed: canSendCode ? _sendCode : null,
        ),
      if (c.codeSent && !finished) ...<Widget>[
        const N11Banner(
          key: Key('delete-code-sent'),
          kind: BannerKind.info,
          title: 'Đã gửi mã xác nhận',
          text: 'Nhập mã 6 số vừa gửi tới số điện thoại của tài khoản để xác nhận xóa.',
        ),
        N11Field(
          requiredInput: true,
          fieldKey: const Key('delete-otp'),
          label: 'Mã xác nhận',
          controller: _otp,
          maxLength: 6,
          enabled: !c.busy,
          onChanged: () => setState(() {}),
        ),
        N11Button(
          key: const Key('delete-submit'),
          label: c.busy ? 'Đang xóa…' : 'Xóa tài khoản',
          loading: c.busy,
          onPressed: canConfirm ? _confirmAndSubmit : null,
        ),
      ],
    ]);
  }
}

// ---- Own profile (F17) -----------------------------------------------------------------------------------------------

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, required this.session});

  final SessionController session;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final TextEditingController _name = TextEditingController();
  String? _message;
  bool _messageOk = false;
  bool _loading = true;
  /// The profile version this editor opened on. Saves send this, so a version the background refresh moved meanwhile gives VERSION_CONFLICT.
  int? _baseVersion;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_onSession);
    _load();
  }

  @override
  void dispose() {
    widget.session.removeListener(_onSession);
    _name.dispose();
    super.dispose();
  }

  void _onSession() {
    if (widget.session.status != SessionStatus.signedIn && mounted) {
      Navigator.of(context).popUntil((Route<dynamic> route) => route.isFirst);
    }
  }

  Future<void> _load() async {
    await widget.session.loadProfile();
    if (!mounted) {
      return;
    }
    setState(() {
      _name.text = widget.session.profile?.fullName ?? '';
      _baseVersion = widget.session.profile?.version;
      _loading = false;
    });
  }

  Future<void> _save() async {
    final int? base = _baseVersion;
    if (base == null) {
      setState(() {
        _message = 'Chưa tải được hồ sơ. Vui lòng thử lại.';
        _messageOk = false;
      });
      return;
    }
    final ProfileSave result = await widget.session.saveProfile(_name.text.trim(), expectedVersion: base);
    if (!mounted) {
      return;
    }
    setState(() {
      switch (result) {
        case ProfileSave.saved:
          _message = 'Đã lưu họ tên.';
          _messageOk = true;
          _name.text = widget.session.profile?.fullName ?? _name.text;
          _baseVersion = widget.session.profile?.version;
        case ProfileSave.conflict:
          _message = failureMessage(const AuthFailure(AuthFailureKind.versionConflict));
          _messageOk = false;
          _name.text = widget.session.profile?.fullName ?? '';
          _baseVersion = widget.session.profile?.version;
        case ProfileSave.unknown:
          _message = failureMessage(const AuthFailure(AuthFailureKind.unknownOutcome));
          _messageOk = false;
        case ProfileSave.failed:
          _message = widget.session.lastFailure == null ? 'Chưa lưu được. Vui lòng thử lại.' : failureMessage(widget.session.lastFailure!);
          _messageOk = false;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final SessionController session = widget.session;
    return ListenableBuilder(
      listenable: session,
      builder: (BuildContext context, Widget? child) {
        final bool dirty = _name.text.trim() != (session.profile?.fullName ?? '');
        return N11FormScaffold(
          title: 'Thông tin cá nhân',
          session: session,
          children: <Widget>[
            const N11Heading('Thông tin cá nhân', sub: 'Xem và sửa họ tên hiển thị trên tài khoản.'),
            if (_loading) const N11Banner(kind: BannerKind.info, title: 'Đang tải hồ sơ…'),
            if (_message != null) N11Banner(key: const Key('profile-message'), kind: _messageOk ? BannerKind.success : BannerKind.error, title: _message!),
            N11Field(requiredInput: true, fieldKey: const Key('profile-name'), label: 'Họ và tên', controller: _name, maxLength: 120, enabled: !session.busy && !_loading, onChanged: () => setState(() {})),
            Text('Số điện thoại: ${session.identity?.maskedPhone ?? ''}', key: const Key('profile-phone'), style: N11Text.caption),
            if (session.identity?.phoneUnverified ?? false)
              const N11Banner(
                key: Key('profile-phone-unverified'),
                kind: BannerKind.info,
                title: 'Số điện thoại chưa được xác minh bằng mã SMS',
                text: 'Tài khoản được tạo khi chưa yêu cầu mã xác minh. Một số chức năng có thể cần số điện thoại đã xác minh.',
              ),
            N11Button(
              key: const Key('profile-save'), validate: true,
              label: session.busy ? 'Đang lưu…' : 'Lưu',
              loading: session.busy,
              onPressed: session.busy || _loading || !dirty ? null : _save,
            ),
          ],
        );
      },
    );
  }
}

/// Empty by design: no voucher API, storage or redemption is implied.
class VoucherScreen extends StatelessWidget {
  const VoucherScreen({super.key, required this.session});
  final SessionController session;
  @override
  Widget build(BuildContext context) {
    final bool hasGradient = N11PageBackground.maybeOf(context) != null;
    return DefaultTabController(
      length: 3,
      child: N11PageBackdrop(
        child: Scaffold(
          backgroundColor: hasGradient ? Colors.transparent : N11Colors.bg,
          appBar: AppBar(
            title: const Text('Voucher của tôi'),
            bottom: const TabBar(tabs: <Widget>[
              Tab(text: 'Khả dụng'),
              Tab(text: 'Đã dùng'),
              Tab(text: 'Hết hạn'),
            ]),
          ),
          body: const TabBarView(children: <Widget>[
            EmptyState(icon: Icons.local_offer_outlined, title: 'Chưa có voucher', text: 'Tính năng voucher chưa được hỗ trợ. Chưa thể nhập hoặc áp mã.'),
            EmptyState(icon: Icons.local_offer_outlined, title: 'Chưa có voucher đã dùng', text: 'Tính năng voucher chưa được hỗ trợ.'),
            EmptyState(icon: Icons.local_offer_outlined, title: 'Chưa có voucher hết hạn', text: 'Tính năng voucher chưa được hỗ trợ.'),
          ]),
        ),
      ),
    );
  }
}
