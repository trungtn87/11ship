import { BadRequestException } from '@nestjs/common';
import { isWellFormed } from '../../accounts/auth/auth-validation';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { foldVietnamese } from '../../platform/shared/fold-vietnamese';

// Strict query parsers of the public discovery routes (M02, docs/current/M02-discovery-UI-LOCKED-20261016.md). Unknown parameters,
// repeated parameters and malformed values are the generic 400; nothing is echoed.

export const DISCOVERY_DEFAULT_LIMIT = 30;
export const DISCOVERY_MAX_LIMIT = 50;
export const DISCOVERY_MAX_OFFSET = 10_000;
export const SEARCH_MAX_LENGTH = 100;
export const RANKING_DEFAULT_LIMIT = 5;
export const RANKING_MAX_LIMIT = 30;

export interface DiscoveryQuery {
  readonly areaId: string;
  readonly categoryId: string | null;
  readonly openOnly: boolean;
  /** Folded (see foldVietnamese), '' when there is no term. */
  readonly term: string;
  readonly limit: number;
  readonly offset: number;
}

function single(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new BadRequestException();
  }
  return value;
}

export function parseDiscoveryQuery(query: unknown): DiscoveryQuery {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    throw new BadRequestException();
  }
  const record = query as Record<string, unknown>;
  const allowed = new Set(['area_id', 'category_id', 'open_only', 'q', 'limit', 'offset']);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new BadRequestException();
    }
  }
  const areaId = single(record.area_id);
  if (areaId === undefined || !isCanonicalUuid(areaId)) {
    throw new BadRequestException();
  }
  const categoryRaw = single(record.category_id);
  if (categoryRaw !== undefined && !isCanonicalUuid(categoryRaw)) {
    throw new BadRequestException();
  }
  const openRaw = single(record.open_only);
  if (openRaw !== undefined && openRaw !== 'true' && openRaw !== 'false') {
    throw new BadRequestException();
  }
  const text = single(record.q) ?? '';
  if (!isWellFormed(text) || text.includes('\u0000') || [...text].length > SEARCH_MAX_LENGTH) {
    throw new BadRequestException();
  }
  const limit = integer(single(record.limit), DISCOVERY_DEFAULT_LIMIT, 1, DISCOVERY_MAX_LIMIT);
  const offset = integer(single(record.offset), 0, 0, DISCOVERY_MAX_OFFSET);
  return { areaId, categoryId: categoryRaw ?? null, openOnly: openRaw === 'true', term: foldVietnamese(text), limit, offset };
}

function integer(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) {
    return fallback;
  }
  if (!/^\d{1,6}$/.test(raw)) {
    throw new BadRequestException();
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new BadRequestException();
  }
  return value;
}

export interface RankingQuery {
  readonly areaId: string;
  readonly limit: number;
}

/** The day ranking: `area_id` and `limit` only (5 by default, 1 to 30). Anything else is the generic 400. */
export function parseRankingQuery(query: unknown): RankingQuery {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    throw new BadRequestException();
  }
  const record = query as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'area_id' && key !== 'limit') {
      throw new BadRequestException();
    }
  }
  const areaId = single(record.area_id);
  if (areaId === undefined || !isCanonicalUuid(areaId)) {
    throw new BadRequestException();
  }
  return { areaId, limit: integer(single(record.limit), RANKING_DEFAULT_LIMIT, 1, RANKING_MAX_LIMIT) };
}

/** Coordinates only, no repeated, missing or unknown parameters. Never infer a region from its name. */
export function parseAreaPosition(query: unknown): { latitude: number; longitude: number } {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) throw new BadRequestException();
  const record = query as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== 'latitude' && key !== 'longitude')) throw new BadRequestException();
  const coordinate = (raw: unknown, max: number): number => {
    if (typeof raw !== 'string' || !/^-?\d{1,3}(?:\.\d{1,16})?$/.test(raw)) throw new BadRequestException();
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) > max) throw new BadRequestException();
    return value;
  };
  return { latitude: coordinate(record.latitude, 90), longitude: coordinate(record.longitude, 180) };
}
