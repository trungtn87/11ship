export interface QueryRows<R extends object = Record<string, unknown>> {
  readonly rows: R[];
  readonly rowCount: number | null;
  readonly command?: string;
}

export interface UniqueRecovery {
  readonly recoverUniqueConstraint: string;
  readonly recoverUniqueMessage?: string;
}

export interface TransactionContext {
  readonly isActive: boolean;
  query<R extends object = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
    options?: UniqueRecovery,
  ): Promise<QueryRows<R>>;
}
