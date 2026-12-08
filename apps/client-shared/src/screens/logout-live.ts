import { ScreenEnv } from '../screen.js';
import { STATE_COPY } from '../states.js';

export async function signOutLive(env: ScreenEnv): Promise<void> {
  if (env.signOut === undefined) {
    return;
  }
  const result = await env.signOut();
  env.toast(result.serverRevoked || !result.hadSession ? STATE_COPY.loggedOut : STATE_COPY.loggedOutUnconfirmed);
  env.go('home');
}
