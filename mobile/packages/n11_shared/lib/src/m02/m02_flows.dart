import '../account/session_controller.dart';
import '../flows/location.dart';
import '../flows/shop_controller.dart';
import '../m11/m11_source.dart';
import 'discovery_controller.dart';
import 'discovery_models.dart';
import 'dish_image_crop.dart';
import 'menu_controller.dart';
import 'menu_models.dart';
import 'shop_ops_controller.dart';
import 'shop_setup_controller.dart';

class M02Flows {
  M02Flows({required this.ops, required this.menu, required this.publicApi, required this.discovery, required this.setup, this.onboarding, this.cropper, this.feedback});

  final M11Source? feedback;

  final ShopOpsController ops;

  final ShopSetupController setup;
  final MenuListController menu;
  final PublicShopApi publicApi;

  final DiscoveryController discovery;

  final ShopController? onboarding;
  final DishImageCropperPort? cropper;

  void dispose() {
    ops.dispose();
    setup.dispose();
    menu.dispose();
    discovery.dispose();
  }
}

M02Flows createM02Flows({
  required SessionController session,
  required LocationProvider location,
  ShopController? onboarding,
  MenuApi menuApi = const UnwiredMenuApi(),
  PublicShopApi publicApi = const UnwiredPublicShopApi(),
  DiscoveryApi discoveryApi = const UnwiredDiscoveryApi(),
  ImagePickerPort picker = const NoImagePicker(),
  DishImageCropperPort? cropper,
  M11Source? feedback,
  Duration pollEvery = const Duration(seconds: 30),
}) {
  return M02Flows(
    ops: ShopOpsController(session: session, location: location, pollEvery: pollEvery),
    setup: ShopSetupController(session: session, pollEvery: pollEvery),
    menu: MenuListController(api: menuApi, session: session, picker: picker, cropper: cropper),
    publicApi: publicApi,
    discovery: DiscoveryController(api: discoveryApi),
    onboarding: onboarding,
    cropper: cropper,
    feedback: feedback,
  );
}
