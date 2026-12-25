import { authorize, getAccessToken, getPhoneNumber, getRouteParams, getShareableLink, openPhone, openShareSheet } from 'zmp-sdk/apis';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export const insideZalo = /Zalo/i.test(window.navigator.userAgent);

export function entryShopId(): string | undefined {
  const fromQuery = new URLSearchParams(window.location.search).get('shop');
  if (fromQuery !== null && UUID.test(fromQuery)) {
    return fromQuery;
  }
  const fromPath = UUID.exec(window.location.pathname)?.[0];
  if (fromPath !== undefined && window.location.pathname.includes('shop')) {
    return fromPath;
  }
  if (insideZalo) {
    try {
      const params = getRouteParams() as Record<string, string | undefined>;
      const candidate = params['shop'] ?? params['id'];
      return candidate !== undefined && UUID.test(candidate) ? candidate : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function shareShop(shopId: string, name: string, description: string): Promise<'shared' | 'copied' | 'failed'> {
  if (insideZalo) {
    try {
      const link = await getShareableLink({ title: name, description, path: `/?shop=${encodeURIComponent(shopId)}` });
      await openShareSheet({ type: 'link', data: { link, chatOnly: false } });
      return 'shared';
    } catch {
      return 'failed';
    }
  }
  const url = `${window.location.origin}${window.location.pathname}?shop=${encodeURIComponent(shopId)}`;
  try {
    await window.navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'failed';
  }
}

export async function callShop(phone: string): Promise<void> {
  if (insideZalo) {
    try {
      await openPhone({ phoneNumber: phone });
      return;
    } catch {
      window.location.href = `tel:${phone}`;
      return;
    }
  }
  window.location.href = `tel:${phone}`;
}

export interface ZaloCredentials {
  readonly accessToken: string;
  readonly phoneToken: string;
}

declare const __MOCK_BUILD__: boolean;

export async function zaloCredentials(): Promise<ZaloCredentials | undefined> {
  if (__MOCK_BUILD__) {
    return { accessToken: 'fake:mock', phoneToken: 'fake:0900000000' };
  }
  try {
    await authorize({ scopes: ['scope.userPhonenumber'] });
    const [accessToken, phone] = await Promise.all([getAccessToken(), getPhoneNumber()]);
    return typeof accessToken === 'string' && accessToken !== '' && typeof phone.token === 'string' && phone.token !== '' ? { accessToken, phoneToken: phone.token } : undefined;
  } catch {
    return undefined;
  }
}
