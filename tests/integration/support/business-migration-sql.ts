import { readFileSync } from 'node:fs';
import path from 'node:path';

// Dependent schema must go down before M04 topup sources and come up last.
// Callers run both migrations in an explicit transaction that is always rolled back.
// The real financial-history refusal stays active; this helper never clears data.
// The Discord notice queue (newest) depends on the finance messages: it goes down first and comes up last.
const sql=readFileSync(path.resolve(__dirname,'..','..','..','..','database','migrations','1796688000000_business-dashboard.sql'),'utf8');
const next=readFileSync(path.resolve(__dirname,'..','..','..','..','database','migrations','1796860800000_shop-finance-entitlements.sql'),'utf8');
const notice=readFileSync(path.resolve(__dirname,'..','..','..','..','database','migrations','1798502400000_business-discord-notify.sql'),'utf8');
export const BUSINESS_UP_SQL=(sql.split('-- Down Migration')[0] as string).replace('-- Up Migration','')+'\n'+next.split('-- Down Migration')[0]!.replace('-- Up Migration','')+'\n'+notice.split('-- Down Migration')[0]!.replace('-- Up Migration','');
export const BUSINESS_DOWN_SQL=notice.split('-- Down Migration')[1]+'\n'+next.split('-- Down Migration')[1]+'\n'+sql.split('-- Down Migration')[1];
