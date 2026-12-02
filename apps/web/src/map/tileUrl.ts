export function cacheTileUrl(httpsUrl: string): string {
  return httpsUrl.replace(/^https:\/\//, 'lir://');
}

export function httpsTileUrl(protocolUrl: string): string {
  return protocolUrl.replace(/^lir:\/\//, 'https://');
}
