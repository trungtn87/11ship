import { describe, expect, it } from '@jest/globals';
import { evaluateSubmission, foldTerm, ModerationTerms } from './menu-moderation-policy';

const term = (value: string) => ({ term: value, folded: foldTerm(value) });
const terms: ModerationTerms = { banned: [term('Cần Sa')], watch: [term('Rượu')] };

describe('lọc món trước khi hiển thị', () => {
  it('tự duyệt khi không trùng từ nào và quán chưa từng bị từ chối', () => {
    expect(evaluateSubmission({ name: 'Ốc hương hấp', description: null }, terms, false)).toEqual({ outcome: 'AUTO_APPROVE' });
  });

  it('từ cấm khớp tên hoặc mô tả, không phân biệt hoa thường và dấu, rồi tự từ chối kèm lý do', () => {
    expect(evaluateSubmission({ name: 'CAN SA nướng', description: null }, terms, false)).toEqual({ outcome: 'REJECT', reason: 'Chứa từ cấm: Cần Sa' });
    expect(evaluateSubmission({ name: 'Món ngon', description: 'có cần sa' }, terms, false).outcome).toBe('REJECT');
  });

  it('từ cấm thắng từ cần xem và quán từng bị từ chối', () => {
    expect(evaluateSubmission({ name: 'rượu cần sa', description: null }, terms, true).outcome).toBe('REJECT');
  });

  it('từ cần xem hoặc quán từng bị từ chối thì chờ Admin duyệt', () => {
    expect(evaluateSubmission({ name: 'Ruou nếp', description: null }, terms, false)).toEqual({ outcome: 'NEEDS_REVIEW', reason: 'Chứa từ cần xem: Rượu' });
    expect(evaluateSubmission({ name: 'Bún', description: null }, terms, true)).toEqual({ outcome: 'NEEDS_REVIEW', reason: 'Quán có món từng bị từ chối' });
  });

  it('danh sách từ cấm và cần xem rỗng thì chỉ còn kiểm tra quán từng bị từ chối', () => {
    const empty: ModerationTerms = { banned: [], watch: [] };
    expect(evaluateSubmission({ name: 'Cần sa', description: 'rượu' }, empty, false)).toEqual({ outcome: 'AUTO_APPROVE' });
    expect(evaluateSubmission({ name: 'Bún', description: null }, empty, true).outcome).toBe('NEEDS_REVIEW');
  });

  it('tên và mô tả rất dài vẫn được xử lý, từ khóa ở cuối mô tả vẫn bị bắt', () => {
    const description = `${'a '.repeat(2000)}cần sa`;
    expect(evaluateSubmission({ name: 'x'.repeat(120), description }, terms, false).outcome).toBe('REJECT');
    expect(evaluateSubmission({ name: 'x'.repeat(120), description: 'a '.repeat(2000) }, terms, false).outcome).toBe('AUTO_APPROVE');
  });

  it('bỏ qua từ rỗng sau khi bỏ dấu', () => {
    expect(evaluateSubmission({ name: 'Bún', description: null }, { banned: [{ term: '', folded: '' }], watch: [] }, false).outcome).toBe('AUTO_APPROVE');
  });
});
