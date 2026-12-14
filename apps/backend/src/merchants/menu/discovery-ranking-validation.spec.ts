import { describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { parseRankingQuery, RANKING_DEFAULT_LIMIT, RANKING_MAX_LIMIT } from './discovery-validation';

const AREA = '11111111-1111-4111-8111-111111111111';

describe('GET discovery/rankings query validation', () => {
  it('defaults the limit to 5 and accepts 1 to 30', () => {
    expect(RANKING_DEFAULT_LIMIT).toBe(5);
    expect(RANKING_MAX_LIMIT).toBe(30);
    expect(parseRankingQuery({ area_id: AREA })).toEqual({ areaId: AREA, limit: 5 });
    expect(parseRankingQuery({ area_id: AREA, limit: '1' }).limit).toBe(1);
    expect(parseRankingQuery({ area_id: AREA, limit: '30' }).limit).toBe(30);
  });

  it.each([
    ['limit above the maximum', { area_id: AREA, limit: '31' }],
    ['limit of zero', { area_id: AREA, limit: '0' }],
    ['negative limit', { area_id: AREA, limit: '-1' }],
    ['non-numeric limit', { area_id: AREA, limit: 'abc' }],
    ['decimal limit', { area_id: AREA, limit: '5.5' }],
    ['repeated limit', { area_id: AREA, limit: ['5', '6'] }],
    ['missing area', { limit: '5' }],
    ['malformed area', { area_id: 'not-a-uuid' }],
    ['repeated area', { area_id: [AREA, AREA] }],
    ['unknown parameter', { area_id: AREA, q: 'bun' }],
    ['category filter (not a ranking input)', { area_id: AREA, category_id: AREA }],
  ])('answers 400 for %s', (_label, query) => {
    expect(() => parseRankingQuery(query)).toThrow(BadRequestException);
  });

  it('answers 400 when the query is not an object', () => {
    expect(() => parseRankingQuery(undefined)).toThrow(BadRequestException);
    expect(() => parseRankingQuery([])).toThrow(BadRequestException);
  });
});
