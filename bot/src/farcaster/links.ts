function normalizeBaseUrl(appUrl: string): string {
  return appUrl.replace(/\/+$/, "");
}

export function buildEscrowLink(appUrl: string, eMarketplaceID: bigint): string {
  return `${normalizeBaseUrl(appUrl)}/markets/escrow/${eMarketplaceID.toString()}`;
}

export function buildMarketLink(appUrl: string, marketId: bigint): string {
  return `${normalizeBaseUrl(appUrl)}/markets/${marketId.toString()}`;
}
