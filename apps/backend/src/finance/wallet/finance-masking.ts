
export function maskName(fullName: string): string {
  return fullName
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== '')
    .map((word) => `${[...word][0] ?? ''}***`)
    .join(' ');
}

export function maskPhone(phone: string): string {
  return phone.length <= 3 ? '***' : `${'*'.repeat(Math.min(7, phone.length - 3))}${phone.slice(-3)}`;
}

export function maskAccountNumber(accountNumber: string): string {
  return `****${accountNumber.slice(-4)}`;
}
