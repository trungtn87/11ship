import { AuthClient, AuthResult, ServiceAreaChoice, ShopView, SignedIn } from './auth/client.js';
import { PublicContext } from './auth/contract.js';
import { FailureCode } from './states.js';
import { isValidCoordinatePair } from './validation.js';

export interface ShopForm {
  readonly name: string;
  readonly phone: string;
  readonly address: string;
  readonly zalo: string;
  readonly facebook: string;
}

export type ShopFormField = keyof ShopForm;
export const EMPTY_SHOP_FORM: ShopForm = { name: '', phone: '', address: '', zalo: '', facebook: '' };

export interface PickupPoint {
  readonly lat: number;
  readonly lng: number;
  readonly accuracyMeters: number | null;
  readonly measuredAtMs: number | null;
}

export interface GeoFix {
  readonly lat: number;
  readonly lng: number;
  readonly accuracyMeters: number | null;
  readonly measuredAtMs: number;
}

export type GeoFailure = 'DENIED' | 'UNAVAILABLE' | 'TIMEOUT' | 'UNSUPPORTED';
export type GeoResult = { readonly kind: 'ok'; readonly fix: GeoFix } | { readonly kind: 'failure'; readonly reason: GeoFailure };

export interface GeolocationPort {
  locate(): Promise<GeoResult>;
}

export const GEO_TIMEOUT_MS = 20_000;

export function browserGeolocation(nav: { readonly geolocation?: Geolocation }): GeolocationPort {
  return {
    locate: () =>
      new Promise<GeoResult>((resolve) => {
        const geolocation = nav.geolocation;
        if (geolocation === undefined || geolocation === null) {
          resolve({ kind: 'failure', reason: 'UNSUPPORTED' });
          return;
        }
        try {
          geolocation.getCurrentPosition(
            (position) => {
              const { latitude, longitude, accuracy } = position.coords;
              if (!isValidCoordinatePair(latitude, longitude) || !Number.isFinite(position.timestamp)) {
                resolve({ kind: 'failure', reason: 'UNAVAILABLE' });
                return;
              }
              resolve({ kind: 'ok', fix: { lat: latitude, lng: longitude, accuracyMeters: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null, measuredAtMs: position.timestamp } });
            },
            (error) => resolve({ kind: 'failure', reason: error.code === 1 ? 'DENIED' : error.code === 3 ? 'TIMEOUT' : 'UNAVAILABLE' }),
            { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 0 },
          );
        } catch {
          resolve({ kind: 'failure', reason: 'UNAVAILABLE' });
        }
      }),
  };
}

export interface ShopState {
  readonly loaded: boolean;
  readonly shop: ShopView | null;
  readonly areas: readonly ServiceAreaChoice[];
  readonly form: ShopForm;
  readonly serviceAreaId: string | null;
  readonly pickup: PickupPoint | undefined;
  readonly candidate: GeoFix | undefined;
}

export type FailedStep = { readonly kind: 'failure'; readonly code: FailureCode; readonly retryAfterSeconds?: number; readonly unresolved: boolean };
export type ShopStep = { readonly kind: 'ok' } | FailedStep | { readonly kind: 'stale' };
export type LocateStep = { readonly kind: 'ok'; readonly fix: GeoFix } | { readonly kind: 'failure'; readonly reason: GeoFailure } | { readonly kind: 'busy' } | { readonly kind: 'stale' };
export type CompleteStep = { readonly kind: 'ok'; readonly identityRefreshed: boolean } | FailedStep | { readonly kind: 'stale' };

export interface ShopController {
  state(): ShopState;
  editable(): boolean;
  load(options?: { readonly force?: boolean }): Promise<ShopStep>;
  setField(field: ShopFormField, value: string): void;
  chooseArea(serviceAreaId: string | null): void;
  dirty(): boolean;
  completeBlocker(): string | undefined;
  save(): Promise<ShopStep>;
  complete(): Promise<CompleteStep>;
  locate(): Promise<LocateStep>;
  confirmCandidate(): boolean;
  discardCandidate(): void;
  pickOnMap(latitude: number, longitude: number): boolean;
  keepForFlow(): void;
  arrive(): void;
  flowing(): boolean;
  refreshAreas(): Promise<ShopStep>;
  discardEdits(): void;
  refreshIdentity(): Promise<AuthResult<SignedIn>>;
  selectContext(context: PublicContext): Promise<AuthResult<SignedIn>>;
  reset(): void;
}

export interface ShopControllerOptions {
  readonly auth: AuthClient;
  readonly geo: GeolocationPort;
}

const failed = (answer: Extract<AuthResult<unknown>, { kind: 'failure' }>): FailedStep =>
  answer.retryAfterSeconds === undefined ? { kind: 'failure', code: answer.code, unresolved: answer.unresolved } : { kind: 'failure', code: answer.code, unresolved: answer.unresolved, retryAfterSeconds: answer.retryAfterSeconds };

const toE164 = (phone: string): string => {
  const trimmed = phone.trim();
  return trimmed.startsWith('+84') ? trimmed : trimmed.startsWith('84') ? `+${trimmed}` : `+84${trimmed.slice(1)}`;
};

interface Baseline {
  readonly form: ShopForm;
  readonly serviceAreaId: string | null;
  readonly pickup: { readonly lat: number; readonly lng: number } | undefined;
}

const EMPTY_BASELINE: Baseline = { form: EMPTY_SHOP_FORM, serviceAreaId: null, pickup: undefined };

function baselineOf(shop: ShopView): Baseline {
  return {
    form: { name: shop.name, phone: shop.contactPhone, address: shop.addressText, zalo: shop.zalo ?? '', facebook: shop.facebook ?? '' },
    serviceAreaId: shop.serviceAreaId,
    pickup: shop.pickupLat === null || shop.pickupLng === null ? undefined : { lat: shop.pickupLat, lng: shop.pickupLng },
  };
}

export function createShopController(options: ShopControllerOptions): ShopController {
  const { auth, geo } = options;
  let epoch = 0;
  let loaded = false;
  let shop: ShopView | null = null;
  let areas: readonly ServiceAreaChoice[] = [];
  let form: ShopForm = EMPTY_SHOP_FORM;
  let serviceAreaId: string | null = null;
  let pickup: PickupPoint | undefined;
  let candidate: GeoFix | undefined;
  let baseline: Baseline = EMPTY_BASELINE;
  let inFlow = false;
  let loadRun: Promise<ShopStep> | undefined;
  let locateRun: Promise<LocateStep> | undefined;

  const adopt = (next: ShopView | null): void => {
    shop = next;
    baseline = next === null ? EMPTY_BASELINE : baselineOf(next);
    form = baseline.form;
    serviceAreaId = baseline.serviceAreaId;
    pickup = baseline.pickup === undefined ? undefined : { ...baseline.pickup, accuracyMeters: null, measuredAtMs: null };
    candidate = undefined;
  };

  const editable = (): boolean => shop === null || shop.status === 'INCOMPLETE';

  const dirty = (): boolean =>
    form.name !== baseline.form.name ||
    form.phone !== baseline.form.phone ||
    form.address !== baseline.form.address ||
    form.zalo !== baseline.form.zalo ||
    form.facebook !== baseline.form.facebook ||
    serviceAreaId !== baseline.serviceAreaId ||
    (pickup?.lat ?? null) !== (baseline.pickup?.lat ?? null) ||
    (pickup?.lng ?? null) !== (baseline.pickup?.lng ?? null);

  const reset = (): void => {
    epoch += 1;
    loaded = false;
    shop = null;
    areas = [];
    form = EMPTY_SHOP_FORM;
    serviceAreaId = null;
    pickup = undefined;
    candidate = undefined;
    baseline = EMPTY_BASELINE;
    inFlow = false;
    loadRun = undefined;
    locateRun = undefined;
  };

  let owner = auth.session.identity()?.userId;
  auth.session.subscribe(() => {
    const now = auth.session.identity()?.userId;
    if (now !== owner) {
      owner = now;
      reset();
    }
  });

  function load(loadOptions: { readonly force?: boolean } = {}): Promise<ShopStep> {
    if (loaded && loadOptions.force !== true) {
      return Promise.resolve({ kind: 'ok' });
    }
    if (loadRun !== undefined) {
      return loadRun;
    }
    const mine = epoch;
    const run: Promise<ShopStep> = (async (): Promise<ShopStep> => {
      const [shopAnswer, areaAnswer] = await Promise.all([auth.readShop(), auth.readServiceAreas()]);
      if (mine !== epoch || shopAnswer.kind === 'stale' || areaAnswer.kind === 'stale') {
        return { kind: 'stale' };
      }
      if (shopAnswer.kind === 'failure') {
        return failed(shopAnswer);
      }
      if (areaAnswer.kind === 'failure') {
        return failed(areaAnswer);
      }
      areas = areaAnswer.value;
      adopt(shopAnswer.value);
      loaded = true;
      return { kind: 'ok' };
    })().finally(() => {
      if (loadRun === run) {
        loadRun = undefined;
      }
    });
    loadRun = run;
    return run;
  }

  function areaInList(): boolean {
    return serviceAreaId !== null && areas.some((area) => area.serviceAreaId === serviceAreaId);
  }

  function completeBlocker(): string | undefined {
    if (shop === null) {
      return 'Lưu hồ sơ trước, rồi mới hoàn tất được.';
    }
    if (shop.status !== 'INCOMPLETE') {
      return 'Hồ sơ này đã hoàn tất.';
    }
    if (dirty()) {
      return 'Có thay đổi chưa lưu. Hãy lưu hồ sơ trước khi hoàn tất.';
    }
    if (shop.pickupLat === null || shop.pickupLng === null) {
      return 'Cần lấy và xác nhận vị trí thật tại quán, rồi lưu hồ sơ.';
    }
    if (shop.serviceAreaId === null) {
      return areas.length === 0 ? 'Chưa có khu vực hoạt động để chọn, nên chưa hoàn tất được.' : 'Cần chọn khu vực phục vụ rồi lưu hồ sơ.';
    }
    if (!areaInList()) {
      return 'Khu vực đã lưu không còn hoạt động. Hãy chọn lại khu vực rồi lưu hồ sơ.';
    }
    return undefined;
  }

  async function save(): Promise<ShopStep> {
    if (!editable()) {
      return { kind: 'failure', code: 'SHOP_EXISTS', unresolved: false };
    }
    const mine = epoch;
    const sent = { form, serviceAreaId, pickup };
    const answer = await auth.saveShop({
      name: sent.form.name,
      contactPhone: sent.form.phone,
      addressText: sent.form.address,
      zalo: sent.form.zalo.trim() === '' ? null : sent.form.zalo,
      facebook: sent.form.facebook.trim() === '' ? null : sent.form.facebook,
      pickup: sent.pickup === undefined ? null : { lat: sent.pickup.lat, lng: sent.pickup.lng },
      serviceAreaId: sent.serviceAreaId,
      expectedVersion: shop === null ? null : shop.version,
    });
    if (mine !== epoch || answer.kind === 'stale') {
      return { kind: 'stale' };
    }
    if (answer.kind === 'failure') {
      return failed(answer);
    }
    shop = {
      shopId: answer.value.shopId,
      name: sent.form.name.trim(),
      contactPhone: toE164(sent.form.phone),
      zalo: sent.form.zalo.trim() === '' ? null : sent.form.zalo.trim(),
      facebook: sent.form.facebook.trim() === '' ? null : sent.form.facebook.trim(),
      addressText: sent.form.address.trim(),
      pickupLat: sent.pickup?.lat ?? null,
      pickupLng: sent.pickup?.lng ?? null,
      serviceAreaId: sent.serviceAreaId,
      status: 'INCOMPLETE',
      acceptingOrders: false,
      version: answer.value.version,
    };
    baseline = { form: sent.form, serviceAreaId: sent.serviceAreaId, pickup: sent.pickup === undefined ? undefined : { lat: sent.pickup.lat, lng: sent.pickup.lng } };
    return { kind: 'ok' };
  }

  async function complete(): Promise<CompleteStep> {
    if (completeBlocker() !== undefined || shop === null) {
      return { kind: 'failure', code: 'SHOP_INCOMPLETE', unresolved: false };
    }
    const mine = epoch;
    const answer = await auth.completeShop({ expectedVersion: shop.version });
    if (mine !== epoch || answer.kind === 'stale') {
      return { kind: 'stale' };
    }
    if (answer.kind === 'failure') {
      return failed(answer);
    }
    shop = { ...shop, status: 'ACTIVE', acceptingOrders: false, version: answer.value.version };
    baseline = baselineOf(shop);
    const refreshed = await auth.me();
    return { kind: 'ok', identityRefreshed: refreshed.kind === 'ok' };
  }

  function locate(): Promise<LocateStep> {
    if (locateRun !== undefined) {
      return Promise.resolve({ kind: 'busy' });
    }
    const mine = epoch;
    const run: Promise<LocateStep> = (async (): Promise<LocateStep> => {
      const result = await geo.locate();
      if (mine !== epoch) {
        return { kind: 'stale' };
      }
      if (result.kind === 'failure') {
        candidate = undefined;
        return result;
      }
      candidate = result.fix;
      return { kind: 'ok', fix: result.fix };
    })().finally(() => {
      if (locateRun === run) {
        locateRun = undefined;
      }
    });
    locateRun = run;
    return run;
  }

  return {
    state: () => ({ loaded, shop, areas, form, serviceAreaId, pickup, candidate }),
    editable,
    load,
    setField(field, value) {
      if (editable()) {
        form = { ...form, [field]: value };
      }
    },
    chooseArea(next) {
      if (editable()) {
        serviceAreaId = next;
      }
    },
    dirty,
    completeBlocker,
    save,
    complete,
    locate,
    confirmCandidate() {
      if (candidate === undefined || !editable()) {
        return false;
      }
      pickup = { lat: candidate.lat, lng: candidate.lng, accuracyMeters: candidate.accuracyMeters, measuredAtMs: candidate.measuredAtMs };
      candidate = undefined;
      return true;
    },
    discardCandidate() {
      candidate = undefined;
    },
    pickOnMap(latitude, longitude) {
      if (!editable() || !isValidCoordinatePair(latitude, longitude)) {
        return false;
      }
      candidate = { lat: latitude, lng: longitude, accuracyMeters: null, measuredAtMs: Date.now() };
      return true;
    },
    keepForFlow() {
      inFlow = true;
    },
    arrive() {
      inFlow = false;
    },
    flowing: () => inFlow,
    async refreshAreas() {
      const mine = epoch;
      const answer = await auth.readServiceAreas();
      if (mine !== epoch || answer.kind === 'stale') {
        return { kind: 'stale' };
      }
      if (answer.kind === 'failure') {
        return failed(answer);
      }
      areas = answer.value;
      return { kind: 'ok' };
    },
    discardEdits() {
      if (inFlow) {
        return;
      }
      candidate = undefined;
      if (loaded) {
        form = baseline.form;
        serviceAreaId = baseline.serviceAreaId;
        pickup = baseline.pickup === undefined ? undefined : { ...baseline.pickup, accuracyMeters: null, measuredAtMs: null };
        loaded = false;
      }
    },
    refreshIdentity: () => auth.me(),
    selectContext: (context) => auth.selectContext(context),
    reset,
  };
}
