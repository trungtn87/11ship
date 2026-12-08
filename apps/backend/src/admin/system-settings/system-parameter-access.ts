import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';

export type ParameterAccess = 'read' | 'write';

export function assertParameterAccess(actor: AdminSystemActor, locked: LockedActor, nowMs: number, access: ParameterAccess): void {
  if (access === 'write') {
    actor.assertLive(locked, nowMs);
    return;
  }
  actor.assertSessionLive(locked, nowMs);
}
