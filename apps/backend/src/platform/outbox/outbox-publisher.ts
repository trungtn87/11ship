import { JsonObject } from '../shared/json/json-object';

export interface OutboxPublishEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventSchemaVersion: number;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly occurredAt: string;
  readonly payload: JsonObject;
  readonly attemptCount: number;
}

export interface OutboxPublisher {
  publish(event: OutboxPublishEvent, signal: AbortSignal): Promise<void>;
}
