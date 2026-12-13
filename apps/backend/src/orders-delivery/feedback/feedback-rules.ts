import {
  AudienceRole,
  ComplaintCategory,
  ComplaintStatus,
  CLOSED_STATUSES,
  MessageVisibility,
  PartyRole,
  RECONSIDERATION_WINDOW_MS,
} from './feedback-constants';

export interface AssignmentFact {
  readonly assignmentId: string;
  readonly driverId: string;
  readonly status: string;
}

export interface DeliveryFact {
  readonly state: string;
}

export function executingAssignment(assignments: readonly AssignmentFact[]): AssignmentFact | undefined {
  return assignments.find((a) => a.status === 'COMPLETED' || a.status === 'FAILED');
}

export function shopMayRateShipper(delivery: DeliveryFact, assignments: readonly AssignmentFact[]): AssignmentFact | undefined {
  if (delivery.state !== 'completed' && delivery.state !== 'failed') {
    return undefined;
  }
  return executingAssignment(assignments);
}

export function customerMayRateShipper(delivery: DeliveryFact, assignments: readonly AssignmentFact[]): AssignmentFact | undefined {
  if (delivery.state !== 'completed') {
    return undefined;
  }
  const executing = executingAssignment(assignments);
  return executing?.status === 'COMPLETED' ? executing : undefined;
}

export interface Summary {
  readonly average: number | null;
  readonly count: number;
  readonly distribution: { readonly '1': number; '2': number; '3': number; '4': number; '5': number };
}

export function summarize(counts: readonly [number, number, number, number, number]): Summary {
  const count = counts.reduce((a, b) => a + b, 0);
  const sum = counts.reduce((acc, n, i) => acc + n * (i + 1), 0);
  return {
    average: count === 0 ? null : Math.round((sum / count) * 10) / 10,
    count,
    distribution: { '1': counts[0], '2': counts[1], '3': counts[2], '4': counts[3], '5': counts[4] },
  };
}

export function reconsiderationOpen(status: ComplaintStatus, closedAtMs: number | null, nowMs: number): boolean {
  return CLOSED_STATUSES.includes(status) && closedAtMs !== null && nowMs < closedAtMs + RECONSIDERATION_WINDOW_MS && nowMs >= closedAtMs;
}

export interface MessageFact {
  readonly visibility: MessageVisibility;
  readonly audienceRole: AudienceRole | null;
}

export function visibleToSubmitter(m: MessageFact): boolean {
  return m.visibility === 'SUBMITTER' || m.visibility === 'PARTIES';
}

export function visibleToParty(m: MessageFact, role: AudienceRole): boolean {
  return m.visibility === 'PARTIES' || (m.visibility === 'PARTY_ONLY' && m.audienceRole === role);
}

export function partyHasDisclosure(messages: readonly MessageFact[], role: AudienceRole): boolean {
  return messages.some((m) => visibleToParty(m, role));
}

export function categoryAllowedFor(role: PartyRole, category: ComplaintCategory): boolean {
  return category === 'SHIPPER_REVIEW' ? role === 'SHIPPER' : true;
}

export function awaitingTargetValid(from: 'SUBMITTER' | AudienceRole, submitterRole: PartyRole, hasDriver: boolean): boolean {
  if (from === 'SUBMITTER') {
    return true;
  }
  if (from === 'SHIPPER') {
    return hasDriver && submitterRole !== 'SHIPPER';
  }
  return submitterRole !== 'SHOP';
}

export function correctionDiffers(originalState: string, corrected: 'DELIVERED' | 'NOT_DELIVERED'): boolean {
  return (originalState === 'completed' && corrected === 'NOT_DELIVERED') || (originalState === 'failed' && corrected === 'DELIVERED');
}
