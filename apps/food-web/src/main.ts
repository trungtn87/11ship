import { startLive } from '../../client-shared/src/app.js';
import { FOOD_DEFINITION } from './screens.js';

const root = document.getElementById('app');
if (root !== null) {
  startLive(root, FOOD_DEFINITION);
}
