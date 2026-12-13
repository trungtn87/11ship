import type { LocationMap, LocationMapOptions, LocationPicker } from '../../client-shared/src/screens/shop-live.js';

const CSS_URL = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
const CSS_INTEGRITY = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=';
const SCRIPT_URL = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
const SCRIPT_INTEGRITY = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=';
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const SERVICE_BOUNDS: [[number, number], [number, number]] = [[22.43, 106.0], [22.91, 106.52]];
const PICKED_ZOOM = 17;

interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

interface LeafletMarker {
  addTo(map: LeafletMap): LeafletMarker;
  setLatLng(latlng: [number, number]): LeafletMarker;
  getLatLng(): LatLng;
  on(event: 'dragend', handler: () => void): LeafletMarker;
}

interface LeafletMap {
  fitBounds(bounds: [[number, number], [number, number]]): LeafletMap;
  setView(center: [number, number], zoom: number): LeafletMap;
  on(event: 'click', handler: (event: { latlng: LatLng }) => void): LeafletMap;
}

interface LeafletNamespace {
  map(element: HTMLElement): LeafletMap;
  tileLayer(url: string, options: { maxZoom: number; attribution: string; referrerPolicy: ReferrerPolicy }): { addTo(map: LeafletMap): unknown };
  marker(latlng: [number, number], options: { draggable: boolean; icon: unknown }): LeafletMarker;
  divIcon(options: { className: string; iconSize: [number, number]; iconAnchor: [number, number] }): unknown;
}

let leaflet: Promise<LeafletNamespace> | undefined;

function loadLeaflet(): Promise<LeafletNamespace> {
  leaflet ??= new Promise<LeafletNamespace>((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = CSS_URL;
    css.integrity = CSS_INTEGRITY;
    css.crossOrigin = '';
    css.onerror = () => reject(new Error('leaflet css'));
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.integrity = SCRIPT_INTEGRITY;
    script.crossOrigin = '';
    script.onload = () => {
      const api = (window as Window & { L?: LeafletNamespace }).L;
      if (api === undefined) {
        reject(new Error('leaflet api'));
        return;
      }
      resolve(api);
    };
    script.onerror = () => reject(new Error('leaflet script'));
    document.head.append(css, script);
  });
  return leaflet;
}

function createMap(api: LeafletNamespace, host: HTMLElement, options: LocationMapOptions): LocationMap {
  const map = api.map(host);
  api.tileLayer(TILE_URL, { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'origin' }).addTo(map);
  const start = options.start;
  if (start === undefined) {
    map.fitBounds(SERVICE_BOUNDS);
  } else {
    map.setView([start.lat, start.lng], PICKED_ZOOM);
  }
  const pin = api
    .marker(start === undefined ? [22.67, 106.26] : [start.lat, start.lng], {
      draggable: true,
      icon: api.divIcon({ className: 'early-map-pin', iconSize: [22, 22], iconAnchor: [11, 11] }),
    })
    .addTo(map);
  pin.on('dragend', () => {
    const at = pin.getLatLng();
    options.onPick(at.lat, at.lng);
  });
  map.on('click', (event) => {
    pin.setLatLng([event.latlng.lat, event.latlng.lng]);
    options.onPick(event.latlng.lat, event.latlng.lng);
  });
  return {
    place(latitude, longitude) {
      pin.setLatLng([latitude, longitude]);
      map.setView([latitude, longitude], PICKED_ZOOM);
    },
  };
}

export const leafletPicker: LocationPicker = {
  load: () => loadLeaflet().then((api) => (host: HTMLElement, options: LocationMapOptions) => createMap(api, host, options)).catch(() => undefined),
};
