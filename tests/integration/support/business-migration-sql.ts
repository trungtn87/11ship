import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql=readFileSync(path.resolve(__dirname,'..','..','..','..','database','migrations','1796688000000_business-dashboard.sql'),'utf8');
const next=readFileSync(path.resolve(__dirname,'..','..','..','..','database','migrations','1796860800000_shop-finance-entitlements.sql'),'utf8');
const notice=readFileSync(path.resolve(__dirname,'..','..','..','..','database','migrations','1798502400000_business-discord-notify.sql'),'utf8');
export const BUSINESS_UP_SQL=(sql.split('-- Down Migration')[0] as string).replace('-- Up Migration','')+'\n'+next.split('-- Down Migration')[0]!.replace('-- Up Migration','')+'\n'+notice.split('-- Down Migration')[0]!.replace('-- Up Migration','');
export const BUSINESS_DOWN_SQL=notice.split('-- Down Migration')[1]+'\n'+next.split('-- Down Migration')[1]+'\n'+sql.split('-- Down Migration')[1];
