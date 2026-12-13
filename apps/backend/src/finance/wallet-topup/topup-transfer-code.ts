export function topupTransferCodeOf(requestId: string): string {
  return `NAP${requestId.replace(/-/g, '').slice(0, 10).toUpperCase()}`;
}
