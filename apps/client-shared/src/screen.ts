import type { AuthClient, LogoutResult } from './auth/client.js';
import type { AppBrand } from './brand.js';
import type { ConnectionView } from './connection.js';
import type { FeatureId } from './features.js';
import type { ClientPorts } from './ports.js';
import type { GuardHandle, LeaveGuard } from './leave.js';
import type { RecoveryController } from './recovery-flow.js';
import type { RegisterController } from './register-flow.js';
import type { DriverController } from './driver-flow.js';
import type { ShopController } from './shop-flow.js';
import type { Access } from './router.js';

export class FlowStore {
  readonly #flows = new Map<string, unknown>();

  start(name: string, data?: unknown): void {
    this.#flows.set(name, data);
  }

  end(name: string): void {
    this.#flows.delete(name);
  }

  has(name: string): boolean {
    return this.#flows.has(name);
  }

  data<T>(name: string): T | undefined {
    return this.#flows.get(name) as T | undefined;
  }

  names(): ReadonlySet<string> {
    return new Set(this.#flows.keys());
  }

  clear(): void {
    this.#flows.clear();
  }
}

export interface AccountView {
  readonly fullName: string | null;
  readonly phoneMasked: string;
  readonly roles: readonly string[];
  readonly activeRole?: string | null;
  readonly shop?: { readonly state: 'NONE' | 'DRAFT' | 'COMPLETE'; readonly name?: string };
  readonly driver?: { readonly status: 'NONE' | 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'CLOSING' | 'CLOSED'; readonly legalName?: string; readonly plate?: string | null };
}

export interface ScreenEnv {
  readonly mode: 'live' | 'design';
  readonly brand: AppBrand;
  readonly ports: ClientPorts;
  readonly flows: FlowStore;
  readonly account: AccountView | undefined;
  go(id: string, variant?: string): void;
  back(): void;
  guard(guard: LeaveGuard): GuardHandle;
  toast(text: string): void;
  readonly dialogHost: HTMLElement | undefined;
  isWired(feature: FeatureId): boolean;
  featureReason(feature: FeatureId): string;
  readonly connection: ConnectionView;
  readonly register?: RegisterController;
  readonly recovery?: RecoveryController;
  readonly auth?: AuthClient;
  readonly shop?: ShopController;
  readonly driver?: DriverController;
  readonly signOut?: () => Promise<LogoutResult>;
  readonly testSmsNotice: boolean;
  readonly sample?: SampleData;
}

export interface VariantDef {
  readonly id: string;
  readonly label: string;
}

export interface ScreenDef {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly group: string;
  readonly path?: string;
  readonly access: Access;
  readonly flow?: string;
  readonly hideConnectionBanner?: boolean;
  readonly variants: readonly VariantDef[];
  render(env: ScreenEnv, variant: string): HTMLElement;
}

export const DEFAULT_VARIANT: VariantDef = { id: 'default', label: 'Mặc định' };

export interface SampleData {
  readonly label: string;
  readonly person: { readonly fullName: string; readonly phoneMasked: string };
  readonly shop: { readonly name: string; readonly phone: string; readonly address: string };
  readonly location: { readonly accuracy: string; readonly measured: string };
}
