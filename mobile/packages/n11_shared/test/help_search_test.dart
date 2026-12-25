import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

void main() {
  group('foldVietnamese', () {
    test('drops tone marks and maps đ to d, ignoring case', () {
      expect(foldVietnamese('Đặt Món'), 'dat mon');
      expect(foldVietnamese('Quên mật khẩu'), 'quen mat khau');
      expect(foldVietnamese('ĐĂNG NHẬP'), 'dang nhap');
    });

    test('leaves plain text untouched', () {
      expect(foldVietnamese('shipper 11 gps'), 'shipper 11 gps');
    });
  });

  group('searchHelpArticles', () {
    final List<HelpArticle> articles = <HelpArticle>[
      const HelpArticle(
        id: 'order',
        title: 'Đặt món',
        group: 'Đặt món',
        keywords: <String>['giỏ hàng', 'gửi đơn'],
        intro: 'x',
        steps: <HelpStep>[HelpStep('Chọn món')],
        apps: <HelpApp>{HelpApp.food},
        roles: <HelpRole>{HelpRole.customer},
      ),
      const HelpArticle(
        id: 'password',
        title: 'Quên mật khẩu',
        group: 'Tài khoản',
        keywords: <String>['đặt lại mật khẩu'],
        intro: 'x',
        steps: <HelpStep>[HelpStep('Nhập số điện thoại')],
        apps: <HelpApp>{HelpApp.food, HelpApp.ship},
        roles: <HelpRole>{HelpRole.guest},
      ),
    ];

    test('finds an article with or without accents', () {
      expect(searchHelpArticles(articles, 'đặt món').map((HelpArticle a) => a.id), <String>['order']);
      expect(searchHelpArticles(articles, 'dat mon').map((HelpArticle a) => a.id), <String>['order']);
      expect(searchHelpArticles(articles, 'DAT MON').map((HelpArticle a) => a.id), <String>['order']);
    });

    test('matches keywords as well as titles', () {
      expect(searchHelpArticles(articles, 'gui don').map((HelpArticle a) => a.id), <String>['order']);
      expect(searchHelpArticles(articles, 'mat khau').map((HelpArticle a) => a.id), <String>['password']);
    });

    test('requires every typed word to match', () {
      expect(searchHelpArticles(articles, 'mat khau dat lai'), hasLength(1));
      expect(searchHelpArticles(articles, 'mat khau mon'), isEmpty);
    });

    test('an empty query returns all articles in their order', () {
      expect(searchHelpArticles(articles, '   ').map((HelpArticle a) => a.id), <String>['order', 'password']);
    });

    test('no match returns an empty list', () {
      expect(searchHelpArticles(articles, 'xe máy'), isEmpty);
    });
  });

  group('helpArticlesFor (app and role filter)', () {
    test('a guest in 11Food sees only the guest articles of food', () {
      final List<HelpArticle> list = helpArticlesFor(app: HelpApp.food, role: HelpRole.guest);
      expect(list, isNotEmpty);
      for (final HelpArticle a in list) {
        expect(a.apps, contains(HelpApp.food));
        expect(a.roles, contains(HelpRole.guest));
      }
      expect(list.map((HelpArticle a) => a.id), containsAll(<String>['register', 'login', 'forgot-password', 'order-food']));
      expect(list.map((HelpArticle a) => a.id), isNot(contains('view-cancel-order')), reason: 'signed-in customers only');
    });

    test('a shipper sees ship articles only, never food ones', () {
      final List<HelpArticle> list = helpArticlesFor(app: HelpApp.ship, role: HelpRole.shipper);
      expect(list.map((HelpArticle a) => a.id), containsAll(<String>['shipper-go-online', 'shipper-top-up', 'shipper-stop-withdraw']));
      expect(list.map((HelpArticle a) => a.id), contains('register'), reason: 'shared account articles also reach shippers');
      expect(list.map((HelpArticle a) => a.id), isNot(contains('order-food')));
    });

    test('a shop owner sees the shop articles and the customer articles', () {
      final List<HelpArticle> list = helpArticlesFor(app: HelpApp.food, role: HelpRole.shopOwner);
      expect(list.map((HelpArticle a) => a.id), containsAll(<String>['shop-confirm-order', 'order-food', 'view-cancel-order']));
      expect(helpArticlesFor(app: HelpApp.food, role: HelpRole.customer).map((HelpArticle a) => a.id), isNot(contains('shop-confirm-order')));
    });

    test('every article has 3 to 6 steps, none empty', () {
      for (final HelpArticle a in kHelpArticles) {
        expect(a.steps.length, inInclusiveRange(3, 6), reason: a.id);
        for (final HelpStep step in a.steps) {
          expect(step.head.trim(), isNotEmpty, reason: a.id);
        }
        expect(a.intro.trim(), isNotEmpty, reason: a.id);
      }
    });

    test('article ids are unique', () {
      final Set<String> ids = kHelpArticles.map((HelpArticle a) => a.id).toSet();
      expect(ids.length, kHelpArticles.length);
    });
  });
}
