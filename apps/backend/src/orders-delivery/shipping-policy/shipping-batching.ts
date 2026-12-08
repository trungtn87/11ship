import { isValidPoint, LatLng } from './shipping-eligibility';

export type BatchReason = 'LOCATION_STALE' | 'ROUTE_DATA_UNAVAILABLE' | 'BATCH_ORDER_DATA_MISSING' | 'BATCH_DELAY_EXCEEDED' | 'BATCH_BUDGET_EXCEEDED';

export interface BatchOrder {
  readonly orderId: string;
  readonly originalEtaMs: number | null;
  readonly pickedUp: boolean;
  readonly pickup: LatLng | null;
  readonly dropoff: LatLng | null;
}

export interface CandidateOrder {
  readonly orderId: string;
  readonly pickup: LatLng | null;
  readonly dropoff: LatLng | null;
}

export interface BatchParams {
  readonly maxDelaySeconds: number;
  readonly pickupServiceSeconds: number;
  readonly handoffServiceSeconds: number;
}

export interface BatchStop {
  readonly orderId: string;
  readonly kind: 'PICKUP' | 'DROPOFF';
  readonly point: LatLng;
}

export function batchStops(open: readonly BatchOrder[], candidate: CandidateOrder): BatchStop[] | undefined {
  const stops: BatchStop[] = [];
  for (const order of open) {
    if (!order.pickedUp) {
      if (!isValidPoint(order.pickup)) {
        return undefined;
      }
      stops.push({ orderId: order.orderId, kind: 'PICKUP', point: order.pickup });
    }
    if (!isValidPoint(order.dropoff)) {
      return undefined;
    }
    stops.push({ orderId: order.orderId, kind: 'DROPOFF', point: order.dropoff });
  }
  if (!isValidPoint(candidate.pickup) || !isValidPoint(candidate.dropoff)) {
    return undefined;
  }
  stops.push({ orderId: candidate.orderId, kind: 'PICKUP', point: candidate.pickup }, { orderId: candidate.orderId, kind: 'DROPOFF', point: candidate.dropoff });
  return stops;
}

export interface BatchInput {
  readonly nowMs: number;
  readonly driver: { readonly fresh: boolean; readonly valid: boolean };
  readonly open: readonly BatchOrder[];
  readonly candidate: CandidateOrder;
  readonly params: BatchParams;
  readonly matrix: readonly (readonly (number | null)[])[] | undefined;
  readonly budget: number;
}

export type BatchVerdict =
  | { readonly feasible: true; readonly applicable: boolean; readonly sequence: readonly string[]; readonly delaysSeconds: Readonly<Record<string, number>> }
  | { readonly feasible: false; readonly reason: BatchReason };

export const DEFAULT_BATCH_BUDGET = 100_000;

export function evaluateBatch(input: BatchInput): BatchVerdict {
  const { open, candidate, params } = input;
  if (open.length === 0) {
    return { feasible: true, applicable: false, sequence: [], delaysSeconds: {} };
  }
  if (!input.driver.valid || !input.driver.fresh) {
    return { feasible: false, reason: 'LOCATION_STALE' };
  }
  if (open.some((order) => order.originalEtaMs === null || !Number.isFinite(order.originalEtaMs))) {
    return { feasible: false, reason: 'BATCH_ORDER_DATA_MISSING' };
  }
  const stops = batchStops(open, candidate);
  if (stops === undefined) {
    return { feasible: false, reason: 'BATCH_ORDER_DATA_MISSING' };
  }
  const n = stops.length + 1;
  const matrix = input.matrix;
  if (matrix === undefined || matrix.length !== n || matrix.some((row) => row.length !== n)) {
    return { feasible: false, reason: 'ROUTE_DATA_UNAVAILABLE' };
  }
  const seconds = (i: number, j: number): number => (matrix[i] as readonly (number | null)[])[j] as number;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const value = (matrix[i] as readonly (number | null)[])[j];
      if (i !== j && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        return { feasible: false, reason: 'ROUTE_DATA_UNAVAILABLE' };
      }
    }
  }

  const limitMs = params.maxDelaySeconds * 1000;
  const originalEta = new Map(open.map((order) => [order.orderId, order.originalEtaMs as number]));
  const pickupIndexOf = new Map<string, number>();
  stops.forEach((stop, k) => {
    if (stop.kind === 'PICKUP') {
      pickupIndexOf.set(stop.orderId, k);
    }
  });
  const total = stops.length;
  if (total > 30) {
    return { feasible: false, reason: 'BATCH_BUDGET_EXCEEDED' };
  }
  const allDone = (1 << total) - 1;
  let steps = 0;
  let exhausted = false;
  const path: number[] = [];
  const delays: Record<string, number> = {};
  let best: { makespanMs: number; worstDelayMs: number; path: number[]; delays: Record<string, number> } | undefined;

  const dfs = (node: number, done: number, timeMs: number, worstDelayMs: number): void => {
    if (done === allDone) {
      if (best === undefined || timeMs < best.makespanMs || (timeMs === best.makespanMs && worstDelayMs < best.worstDelayMs)) {
        best = { makespanMs: timeMs, worstDelayMs, path: [...path], delays: { ...delays } };
      }
      return;
    }
    const choices: Array<{ k: number; travel: number }> = [];
    for (let k = 0; k < total; k += 1) {
      if ((done & (1 << k)) !== 0) {
        continue;
      }
      const stop = stops[k] as BatchStop;
      if (stop.kind === 'DROPOFF') {
        const pickup = pickupIndexOf.get(stop.orderId);
        if (pickup !== undefined && (done & (1 << pickup)) === 0) {
          continue;
        }
      }
      choices.push({ k, travel: node === k + 1 ? 0 : seconds(node, k + 1) });
    }
    choices.sort((a, b) => a.travel - b.travel || a.k - b.k);
    for (const { k, travel } of choices) {
      steps += 1;
      if (steps > input.budget) {
        exhausted = true;
        return;
      }
      const stop = stops[k] as BatchStop;
      const finish = timeMs + travel * 1000 + (stop.kind === 'PICKUP' ? params.pickupServiceSeconds : params.handoffServiceSeconds) * 1000;
      if (best !== undefined && finish > best.makespanMs) {
        continue;
      }
      let worst = worstDelayMs;
      const isOld = stop.kind === 'DROPOFF' && originalEta.has(stop.orderId);
      if (isOld) {
        const delay = finish - (originalEta.get(stop.orderId) as number);
        worst = Math.max(worst, delay);
        delays[stop.orderId] = Math.round(delay / 1000);
      }
      path.push(k);
      dfs(k + 1, done | (1 << k), finish, worst);
      path.pop();
      if (isOld) {
        delete delays[stop.orderId];
      }
      if (exhausted) {
        return;
      }
    }
  };

  dfs(0, 0, input.nowMs, Number.NEGATIVE_INFINITY);
  if (exhausted || best === undefined) {
    return { feasible: false, reason: 'BATCH_BUDGET_EXCEEDED' };
  }
  const plan = best as { makespanMs: number; worstDelayMs: number; path: number[]; delays: Record<string, number> };
  if (plan.worstDelayMs > limitMs) {
    return { feasible: false, reason: 'BATCH_DELAY_EXCEEDED' };
  }
  return { feasible: true, applicable: true, sequence: plan.path.map((k) => `${(stops[k] as BatchStop).kind}:${(stops[k] as BatchStop).orderId}`), delaysSeconds: plan.delays };
}
