import { Inject, Injectable, Optional } from '@nestjs/common';
import { M14RoutingConfig } from '../../platform/config/m14-routing-config';
import { isValidPoint, LatLng } from '../shipping-policy/shipping-eligibility';
import { RouteMatrixPort, RouteMatrixResult } from '../shipping-policy/shipping-ports';

export const M14_ROUTING = Symbol('M14_ROUTING');
export const M14_FETCH = Symbol('M14_FETCH');

export interface RouteLeg {
  readonly distanceM: number;
  readonly seconds: number;
  readonly geometry: string;
  readonly routeVersion: string;
}

export const ZERO_LENGTH_ROUTE_VERSION = 'ZERO_LENGTH';
export const MAX_SHAPE_CHARS = 60_000;
export const MAX_SHAPE_POINTS = 5000;
export const ROUTE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/+:-]{0,127}$/;

export type RouteFailureReason = 'ROUTING_NOT_CONFIGURED' | 'POINT_INVALID' | 'ROUTE_TIMEOUT' | 'ROUTE_UNAVAILABLE' | 'ROUTE_GATEWAY_OUTDATED';
export type RouteResult = { readonly status: 'ROUTE'; readonly leg: RouteLeg } | { readonly status: 'UNAVAILABLE'; readonly reason: RouteFailureReason };

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const MAX_MATRIX_LEGS = 20;
export const MATRIX_CONCURRENCY = 4;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 256;

const obj = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

export function polyline6PointCount(shape: string): number | undefined {
  if (shape.length === 0 || shape.length > MAX_SHAPE_CHARS) return undefined;
  let index = 0;
  let lat = 0;
  let lng = 0;
  let count = 0;
  const next = (): number | undefined => {
    let result = 0;
    let factor = 1;
    for (let chunks = 0; chunks < 7; chunks += 1) {
      if (index >= shape.length) return undefined;
      const code = shape.charCodeAt(index++) - 63;
      if (code < 0 || code > 63) return undefined;
      result += (code & 0x1f) * factor;
      if (code < 0x20) return result % 2 === 1 ? -(result + 1) / 2 : result / 2;
      factor *= 32;
    }
    return undefined;
  };
  while (index < shape.length) {
    const dLat = next();
    const dLng = next();
    if (dLat === undefined || dLng === undefined) return undefined;
    lat += dLat;
    lng += dLng;
    if (Math.abs(lat) > 90e6 || Math.abs(lng) > 180e6) return undefined;
    count += 1;
    if (count > MAX_SHAPE_POINTS) return undefined;
  }
  return count;
}

function encodeValue(value: number): string {
  let rest = value < 0 ? -value * 2 - 1 : value * 2;
  let out = '';
  while (rest >= 0x20) {
    out += String.fromCharCode(((rest % 32) | 0x20) + 63);
    rest = Math.floor(rest / 32);
  }
  return out + String.fromCharCode(rest + 63);
}

export function encodePolyline6(points: readonly LatLng[]): string {
  let lat = 0;
  let lng = 0;
  let out = '';
  for (const point of points) {
    const nextLat = Math.round(point.lat * 1e6);
    const nextLng = Math.round(point.lng * 1e6);
    out += encodeValue(nextLat - lat) + encodeValue(nextLng - lng);
    lat = nextLat;
    lng = nextLng;
  }
  return out;
}

export function parseLeg(body: unknown): RouteLeg | undefined {
  const root = obj(body);
  const trip = obj(root?.trip);
  const summary = obj(trip?.summary);
  const routeVersion = root?.route_version;
  const legs = trip?.legs;
  const shape = Array.isArray(legs) && legs.length === 1 ? obj(legs[0])?.shape : undefined;
  if (typeof routeVersion !== 'string' || !ROUTE_VERSION_PATTERN.test(routeVersion) || typeof shape !== 'string') return undefined;
  const points = polyline6PointCount(shape);
  if (points === undefined || points < 2) return undefined;
  const length = summary?.length;
  const time = summary?.time;
  if (typeof length !== 'number' || typeof time !== 'number' || !Number.isFinite(length) || !Number.isFinite(time) || length < 0 || time < 0 || length > 2000 || time > 172_800) {
    return undefined;
  }
  return { distanceM: Math.round(length * 1000), seconds: Math.round(time), geometry: shape, routeVersion };
}

export function isGatewayOutdated(body: unknown): boolean {
  const root = obj(body);
  const summary = obj(obj(root?.trip)?.summary);
  if (summary === undefined || typeof summary.length !== 'number' || typeof summary.time !== 'number') return false;
  const legs = obj(root?.trip)?.legs;
  const hasShape = Array.isArray(legs) && legs.length === 1 && typeof obj(legs[0])?.shape === 'string';
  return root?.route_version === undefined || !hasShape;
}

interface CacheEntry {
  readonly from: LatLng;
  readonly to: LatLng;
  readonly leg: RouteLeg;
  readonly atMs: number;
}

const samePoint = (a: LatLng, b: LatLng): boolean => a.lat === b.lat && a.lng === b.lng;

@Injectable()
export class M14RouteClient implements RouteMatrixPort {
  readonly #cache = new Map<string, CacheEntry>();
  #servedRouteVersion: string | undefined;
  #epoch = 0;

  constructor(
    @Optional() @Inject(M14_ROUTING) private readonly config?: M14RoutingConfig,
    @Optional() @Inject(M14_FETCH) private readonly fetcher?: Fetcher,
  ) {}

  get available(): boolean {
    return this.config !== undefined;
  }

  async route(from: LatLng, to: LatLng, nowMs: number = Date.now()): Promise<RouteLeg | undefined> {
    const result = await this.routeResult(from, to, nowMs);
    return result.status === 'ROUTE' ? result.leg : undefined;
  }

  async routeResult(from: LatLng, to: LatLng, nowMs: number = Date.now()): Promise<RouteResult> {
    const config = this.config;
    if (config === undefined) return { status: 'UNAVAILABLE', reason: 'ROUTING_NOT_CONFIGURED' };
    if (!isValidPoint(from) || !isValidPoint(to)) return { status: 'UNAVAILABLE', reason: 'POINT_INVALID' };
    if (from.lat === to.lat && from.lng === to.lng) {
      return { status: 'ROUTE', leg: { distanceM: 0, seconds: 0, geometry: encodePolyline6([from, to]), routeVersion: ZERO_LENGTH_ROUTE_VERSION } };
    }
    const key = `${from.lat.toFixed(5)},${from.lng.toFixed(5)}>${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;
    const cached = this.#cache.get(key);
    if (cached !== undefined && samePoint(cached.from, from) && samePoint(cached.to, to) && nowMs - cached.atMs < CACHE_TTL_MS) {
      return { status: 'ROUTE', leg: cached.leg };
    }
    try {
      const issuedEpoch = this.#epoch;
      const fetcher: Fetcher = this.fetcher ?? ((url, init) => fetch(url, init));
      const response = await fetcher(`${config.origin}/route`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ locations: [{ lat: from.lat, lon: from.lng }, { lat: to.lat, lon: to.lng }] }),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      if (!response.ok) {
        return { status: 'UNAVAILABLE', reason: 'ROUTE_UNAVAILABLE' };
      }
      const body = await response.json();
      const leg = parseLeg(body);
      if (leg === undefined) {
        return { status: 'UNAVAILABLE', reason: isGatewayOutdated(body) ? 'ROUTE_GATEWAY_OUTDATED' : 'ROUTE_UNAVAILABLE' };
      }
      if (issuedEpoch === this.#epoch) {
        if (this.#servedRouteVersion !== leg.routeVersion) {
          this.#epoch += 1;
          this.#cache.clear();
          this.#servedRouteVersion = leg.routeVersion;
        }
        if (this.#cache.size >= CACHE_MAX) {
          const oldest = this.#cache.keys().next();
          if (oldest.done !== true) {
            this.#cache.delete(oldest.value);
          }
        }
        this.#cache.set(key, { from, to, leg, atMs: nowMs });
      }
      return { status: 'ROUTE', leg };
    } catch (error) {
      const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
      return { status: 'UNAVAILABLE', reason: name === 'TimeoutError' || name === 'AbortError' ? 'ROUTE_TIMEOUT' : 'ROUTE_UNAVAILABLE' };
    }
  }

  async durations(points: readonly LatLng[]): Promise<RouteMatrixResult> {
    const size = points.length;
    if (this.config === undefined || size < 2 || size * (size - 1) > MAX_MATRIX_LEGS) {
      return { kind: 'unavailable' };
    }
    const seconds: (number | null)[][] = points.map(() => points.map(() => 0));
    const pairs: [number, number][] = [];
    for (let from = 0; from < size; from += 1) {
      for (let to = 0; to < size; to += 1) {
        if (from !== to) {
          pairs.push([from, to]);
        }
      }
    }
    let next = 0;
    let failed = false;
    let routeVersion: string | undefined;
    const worker = async (): Promise<void> => {
      while (!failed && next < pairs.length) {
        const [from, to] = pairs[next++] as [number, number];
        const leg = await this.route(points[from] as LatLng, points[to] as LatLng);
        if (leg === undefined) {
          failed = true;
          return;
        }
        if (leg.routeVersion !== ZERO_LENGTH_ROUTE_VERSION) {
          if (routeVersion !== undefined && routeVersion !== leg.routeVersion) {
            failed = true;
            return;
          }
          routeVersion = leg.routeVersion;
        }
        (seconds[from] as (number | null)[])[to] = leg.seconds;
      }
    };
    await Promise.all(Array.from({ length: Math.min(MATRIX_CONCURRENCY, pairs.length) }, () => worker()));
    if (failed) {
      return { kind: 'unavailable' };
    }
    return { kind: 'ok', seconds, routeVersion: routeVersion ?? ZERO_LENGTH_ROUTE_VERSION };
  }
}
