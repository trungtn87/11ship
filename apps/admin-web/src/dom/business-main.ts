import { BusinessDashboard } from './business-view.js';
import { startBusiness } from './business-start.js';
import { startReset } from './reset-start.js';
import { WorkspaceChooser } from './workspace-chooser.js';

const path = location.pathname.replace(/\/+$/, '');
const root = document.getElementById('app');
if (path === '/business/project') {
  location.replace('/dieu-hanh/du-an');
} else if (root && path === '/business/reset') {
  startReset(root, '/business/');
} else if (root) {
  const choose = path === '/business' || path === '/business.html';
  if (choose && location.pathname !== '/business/') history.replaceState(null, '', '/business/' + location.search);
  startBusiness(root, auth => choose ? new WorkspaceChooser(auth) : new BusinessDashboard(auth), '/business/reset');
}
