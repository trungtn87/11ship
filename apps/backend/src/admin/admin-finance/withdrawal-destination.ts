export interface DestinationRow {
  readonly state: string;
  readonly processingOwnerUserId: string | null;
}

export interface DestinationRights {
  readonly process: boolean;
  readonly confirm: boolean;
  readonly reconcile: boolean;
}

export function mayShowFullDestination(row: DestinationRow, rights: DestinationRights, userId: string): boolean {
  const isOwner = row.processingOwnerUserId === userId;
  return (row.state === 'PROCESSING' && isOwner && (rights.process || rights.confirm)) || (row.state === 'RECONCILIATION' && (rights.reconcile || (isOwner && rights.process)));
}
