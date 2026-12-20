import { describe, expect, it } from '@jest/globals';
import { parseDecisionBody, parseId, parsePendingListQuery, parseTermBody } from './admin-menu-moderation-validation';

const ID = '11111111-1111-4111-8111-111111111111';
const invalid = expect.objectContaining({ code: 'ADMIN_INPUT_INVALID' }) as unknown as Error;

describe('Admin kiểm duyệt món: kiểm tra đầu vào', () => {
  it('từ chối bắt buộc có lý do, duyệt thì không nhận lý do', () => {
    expect(parseDecisionBody({ expected_version: 3, reason: '  Ảnh phản cảm ' }, true)).toEqual({ expectedVersion: 3, reason: 'Ảnh phản cảm' });
    expect(() => parseDecisionBody({ expected_version: 3 }, true)).toThrow(invalid);
    expect(() => parseDecisionBody({ expected_version: 3, reason: '   ' }, true)).toThrow(invalid);
    expect(() => parseDecisionBody({ expected_version: 3, reason: 'x'.repeat(501) }, true)).toThrow(invalid);
    expect(parseDecisionBody({ expected_version: 3 }, false)).toEqual({ expectedVersion: 3, reason: null });
    expect(() => parseDecisionBody({ expected_version: 3, reason: 'x' }, false)).toThrow(invalid);
    expect(() => parseDecisionBody({ expected_version: 0 }, false)).toThrow(invalid);
    expect(() => parseDecisionBody([], false)).toThrow(invalid);
  });

  it('từ khóa chuẩn hóa chữ, bỏ dấu để so khớp, giới hạn 60 ký tự', () => {
    expect(parseTermBody({ kind: 'BANNED', term: '  Cần   Sa ' })).toEqual({ kind: 'BANNED', term: 'Cần Sa', folded: 'can sa' });
    expect(() => parseTermBody({ kind: 'OTHER', term: 'x' })).toThrow(invalid);
    expect(() => parseTermBody({ kind: 'WATCH', term: '' })).toThrow(invalid);
    expect(() => parseTermBody({ kind: 'WATCH', term: 'x'.repeat(61) })).toThrow(invalid);
    expect(() => parseTermBody({ kind: 'WATCH', term: 'a', extra: 1 })).toThrow(invalid);
  });

  it('danh sách chờ duyệt có giới hạn mặc định và chặn tham số lạ', () => {
    expect(parsePendingListQuery({})).toEqual({ limit: 20, offset: 0 });
    expect(parsePendingListQuery({ limit: '50', offset: '10' })).toEqual({ limit: 50, offset: 10 });
    expect(() => parsePendingListQuery({ limit: '51' })).toThrow(invalid);
    expect(() => parsePendingListQuery({ foo: '1' })).toThrow(invalid);
    expect(() => parseId('not-a-uuid')).toThrow(invalid);
    expect(parseId(ID)).toBe(ID);
  });
});
