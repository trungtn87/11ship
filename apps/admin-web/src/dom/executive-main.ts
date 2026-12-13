import { startBusiness } from './business-start.js';
import { ExecutiveDashboard } from './executive-dashboard.js';
const root = document.getElementById('app');
if (root) startBusiness(root, auth => new ExecutiveDashboard(auth), '/business/reset');
