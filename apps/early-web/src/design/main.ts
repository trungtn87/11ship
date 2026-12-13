import { start } from '../application.js';
import { previewFetch } from './fixtures.js';

const preview = previewFetch();
const early = start(document.getElementById('app')!, location.origin, preview.fetcher, {
  async locate() {
    return { kind: 'ok', fix: { lat: 22.6667, lng: 106.2560, accuracyMeters: 12, measuredAtMs: Date.now() } };
  },
}, preview.imageUrl, { load: () => Promise.resolve(undefined) });
(window as unknown as { earlySignOut: () => void }).earlySignOut = early.signOut;
