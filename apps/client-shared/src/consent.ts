
import { OFFICIAL_PRIVACY_SECTIONS, OFFICIAL_PRIVACY_VERSION, OFFICIAL_TERMS_SECTIONS, OFFICIAL_TERMS_VERSION, OfficialLegalSection } from './legal-official.js';

export interface ConsentOffer {
  readonly termsVersion: string;
  readonly privacyVersion: string;
  readonly termsTitle: string;
  readonly termsSections: readonly OfficialLegalSection[];
  readonly privacyTitle: string;
  readonly privacySections: readonly OfficialLegalSection[];
  readonly checkboxLabel: string;
}

export const REGISTER_CONSENT: ConsentOffer = {
  termsVersion: OFFICIAL_TERMS_VERSION,
  privacyVersion: OFFICIAL_PRIVACY_VERSION,
  termsTitle: 'Điều khoản sử dụng',
  termsSections: OFFICIAL_TERMS_SECTIONS,
  privacyTitle: 'Chính sách quyền riêng tư',
  privacySections: OFFICIAL_PRIVACY_SECTIONS,
  checkboxLabel: 'Tôi đã đọc và đồng ý với Điều khoản sử dụng và Chính sách quyền riêng tư',
};
