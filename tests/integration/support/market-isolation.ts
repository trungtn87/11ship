import { expect } from '@jest/globals';
import { AuthApp, dataOf } from './auth-fixtures';

export const marketCases = [
  { initial: false, missingLink: false },
  { initial: true, missingLink: false },
  { initial: false, missingLink: true },
  { initial: true, missingLink: true },
];

export async function withoutMarketLinks(app: AuthApp, run: () => Promise<void>): Promise<void> {
  await app.pool.query('ALTER TABLE app.market_delivery_links RENAME TO market_links_unavailable');
  try {
    await run();
  } finally {
    await app.pool.query('ALTER TABLE app.market_links_unavailable RENAME TO market_delivery_links');
  }
}

export async function withMarketSwitch(
  app: AuthApp,
  userId: string,
  missingLink: boolean,
  run: (toggle: (enabled: boolean) => Promise<void>) => Promise<void>,
): Promise<void> {
  const original = (await app.pool.query("SELECT * FROM app.system_settings WHERE setting_key='market_enabled'")).rows[0];
  const toggle = async (enabled: boolean) => {
    await app.pool.query(
      `INSERT INTO app.system_settings(setting_key,bool_value,version,updated_by,updated_at)
       VALUES ('market_enabled',$1,1,$2,now()) ON CONFLICT (setting_key)
       DO UPDATE SET bool_value=$1,version=app.system_settings.version+1`,
      [enabled, userId],
    );
    const config = await app.call('GET', '/market/config');
    expect(config.status).toBe(200);
    expect(dataOf(config)).toEqual({ enabled: enabled && !missingLink });
  };
  try {
    if (missingLink) await withoutMarketLinks(app, () => run(toggle));
    else await run(toggle);
  } finally {
    if (original) {
      await app.pool.query(
        "UPDATE app.system_settings SET bool_value=$1, version=$2, updated_by=$3, updated_at=$4 WHERE setting_key='market_enabled'",
        [original.bool_value, original.version, original.updated_by, original.updated_at],
      );
    } else {
      await app.pool.query("DELETE FROM app.system_settings WHERE setting_key='market_enabled' AND updated_by=$1", [userId]);
    }
  }
}
