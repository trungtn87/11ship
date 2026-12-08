import { startLive } from '../../client-shared/src/app.js';
import { SHIP_DEFINITION } from './screens.js';

const root = document.getElementById('app');
if (root !== null) {
  startLive(root, SHIP_DEFINITION);
}
