export function countsAsEligibleShipper(input: { readonly otherReasons: number; readonly availableVnd: bigint | undefined; readonly feeFree: boolean; readonly commissionVnd: bigint }): boolean {
  if (input.otherReasons > 0) {
    return false;
  }
  return input.feeFree || (input.availableVnd !== undefined && input.availableVnd >= input.commissionVnd);
}
