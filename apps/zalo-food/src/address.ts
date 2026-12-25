import { resolveArea } from './api.js';
import { h } from '../../client-shared/src/dom.js';
import { banner, button, toast } from '../../client-shared/src/components.js';
import { leafletPicker } from '../../early-web/src/location-map.js';

export interface Destination {
  readonly text: string;
  readonly latitude: number | undefined;
  readonly longitude: number | undefined;
  readonly covered: boolean | undefined;
}

export interface AddressPicker {
  readonly element: HTMLElement;
  read(): Destination;
}

export function addressPicker(): AddressPicker {
  let latitude: number | undefined;
  let longitude: number | undefined;
  let covered: boolean | undefined;
  let place: ((lat: number, lng: number) => void) | undefined;
  const input = h('input', { class: 'c-input', name: 'address', type: 'text', autocomplete: 'off', maxlength: '200' });
  const status = h('div', { role: 'status' });
  const mapHost = h('div', { class: 'zf-map', hidden: true });
  let checking = 0;

  const setPosition = (lat: number, lng: number): void => {
    latitude = lat;
    longitude = lng;
    covered = undefined;
    const round = (checking += 1);
    status.replaceChildren(h('p', { class: 'c-lead' }, 'Đang kiểm tra khu vực…'));
    resolveArea(lat, lng).then(
      (area) => {
        if (round !== checking) {
          return;
        }
        covered = area !== undefined;
        status.replaceChildren(covered ? banner({ kind: 'success', text: `Trong khu vực phục vụ: ${area?.name ?? ''}` }) : banner({ kind: 'warn', text: 'Vị trí này nằm ngoài khu vực phục vụ.' }));
      },
      () => {
        if (round === checking) {
          status.replaceChildren(banner({ kind: 'warn', text: 'Chưa kiểm tra được khu vực. Bạn vẫn có thể nhập địa chỉ.' }));
        }
      },
    );
  };

  const locate = button({
    label: 'Vị trí của tôi',
    kind: 'secondary',
    compact: true,
    icon: 'locate',
    onClick: () => {
      if (!('geolocation' in navigator)) {
        toast('Thiết bị chưa hỗ trợ lấy vị trí. Hãy nhập địa chỉ hoặc chọn trên bản đồ.');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setPosition(position.coords.latitude, position.coords.longitude);
          place?.(position.coords.latitude, position.coords.longitude);
        },
        () => toast('Không lấy được vị trí. Bạn vẫn có thể nhập địa chỉ hoặc chọn trên bản đồ.'),
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
      );
    },
  });

  const openMap = button({
    label: 'Chọn trên bản đồ',
    kind: 'secondary',
    compact: true,
    icon: 'mapPin',
    onClick: () => {
      if (!mapHost.hidden) {
        mapHost.hidden = true;
        return;
      }
      mapHost.hidden = false;
      if (place !== undefined) {
        return;
      }
      leafletPicker.load().then((create) => {
        if (create === undefined) {
          mapHost.hidden = true;
          toast('Chưa tải được bản đồ. Bạn vẫn có thể nhập địa chỉ.');
          return;
        }
        const start = latitude === undefined || longitude === undefined ? undefined : { lat: latitude, lng: longitude };
        const map = create(mapHost, { start, onPick: setPosition });
        place = map.place;
      }, () => undefined);
    },
  });

  const element = h('div', { class: 'c-stack' }, h('label', { class: 'zf-field' }, 'Địa chỉ giao', input), h('div', { class: 'zf-actions' }, locate, openMap), mapHost, status);
  return {
    element,
    read: () => ({ text: input.value.trim(), latitude, longitude, covered }),
  };
}
