const VIETNAM_OFFSET_MS = 7 * 60 * 60_000;

export interface ProviderTemplate {
  readonly templateCode: string;
  readonly invoiceSeries: string;
}

export type SeriesChoice =
  | { readonly kind: 'OK'; readonly series: string }
  | { readonly kind: 'SERIES_NOT_FOUND' }
  | { readonly kind: 'SERIES_AMBIGUOUS' };

export function vietnamShortYear(ms: number): string {
  return String(new Date(ms + VIETNAM_OFFSET_MS).getUTCFullYear() % 100).padStart(2, '0');
}

export function chooseSeries(templates: readonly ProviderTemplate[], templateCode: string, ms: number): SeriesChoice {
  const prefix = `C${vietnamShortYear(ms)}`;
  const series = [...new Set(templates.filter((item) => item.templateCode === templateCode && item.invoiceSeries.startsWith(prefix)).map((item) => item.invoiceSeries))];
  if (series.length === 0) {
    return { kind: 'SERIES_NOT_FOUND' };
  }
  const only = series[0];
  return series.length === 1 && only !== undefined ? { kind: 'OK', series: only } : { kind: 'SERIES_AMBIGUOUS' };
}
