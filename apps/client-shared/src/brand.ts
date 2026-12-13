import { h } from './dom.js';

export type AppId = 'FOOD' | 'SHIP';

export interface AppBrand {
  readonly id: AppId;
  readonly name: string;
  readonly slogan: string;
}

export const FOOD_BRAND: AppBrand = { id: 'FOOD', name: '11Food', slogan: 'Thèm là có' };
export const SHIP_BRAND: AppBrand = { id: 'SHIP', name: '11Ship', slogan: 'Gọi là có' };

export const LOGO_ASSETS: Readonly<Record<AppId, string | undefined>> = {
  FOOD: '/brand/logo-11food-ui.png',
  SHIP: '/brand/logo-11ship-ui.png',
};

export function logo(brand: AppBrand, large = false): HTMLElement {
  const asset = LOGO_ASSETS[brand.id];
  const cls = large ? 'c-logo c-logo--large' : 'c-logo';
  if (asset !== undefined) {
    return h('img', { class: cls, src: asset, alt: brand.name });
  }
  return h('span', { class: cls, role: 'img', 'aria-label': brand.name, 'data-logo-placeholder': brand.id }, brand.name);
}
