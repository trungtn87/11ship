import { encodePolyline6 } from '../../../apps/backend/src/orders-delivery/delivery/m14-route-client';

export const FAKE_ROUTE_VERSION = 'valhalla-3.9.1/motorcycle-shortest/test';
const SHAPE = encodePolyline6([{ lat: 22.665, lng: 106.258 }, { lat: 22.674, lng: 106.251 }, { lat: 22.682, lng: 106.245 }]);

export function m14RouteAnswer(lengthKm: number, timeSeconds = 420): unknown {
  return { trip: { summary: { length: lengthKm, time: timeSeconds }, legs: [{ shape: SHAPE }] }, route_version: FAKE_ROUTE_VERSION };
}

export function m14HealthAnswer(): unknown {
  return { ready: true, engine: 'Valhalla 3.9.1', costing: 'motorcycle', shortest: true, routeVersion: FAKE_ROUTE_VERSION };
}
