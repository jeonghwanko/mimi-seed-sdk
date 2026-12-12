import type { BillingTransitiveResolver } from './types.js';

// Repository-only scans cannot fetch Maven metadata. Keep a deliberately small,
// source-verified cache for OpenIAP releases used by supported react-native-iap
// versions. Unknown releases remain unresolved instead of being guessed.
const KNOWN_OPENIAP_BILLING = new Map<string, { module: string; version: string }>([
  ['2.1.0', { module: 'com.android.billingclient:billing-ktx', version: '8.3.0' }],
  ['2.4.1', { module: 'com.android.billingclient:billing', version: '9.1.0' }],
]);

export function billingVersionFromPom(pom: string): { module: string; version: string } | null {
  for (const match of pom.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const block = match[1];
    const group = block.match(/<groupId>\s*([^<]+)\s*<\/groupId>/)?.[1]?.trim();
    const artifact = block.match(/<artifactId>\s*([^<]+)\s*<\/artifactId>/)?.[1]?.trim();
    const version = block.match(/<version>\s*([^<]+)\s*<\/version>/)?.[1]?.trim();
    if (group === 'com.android.billingclient' && /^billing(?:-ktx)?$/.test(artifact ?? '') && version) {
      return { module: `${group}:${artifact}`, version };
    }
  }
  return null;
}

/** A supplied Maven lookup takes precedence. Offline scans only use embedded metadata. */
export async function resolveOpenIap(openIapVersion: string, resolveTransitive?: BillingTransitiveResolver) {
  if (resolveTransitive) {
    try {
      const resolved = await resolveTransitive(openIapVersion);
      if (resolved) return { ...resolved, suffix: '' };
    } catch {
      // A lookup failure can still fall back to a verified version below.
    }
  }
  const known = KNOWN_OPENIAP_BILLING.get(openIapVersion);
  if (!known) return null;
  const suffix = resolveTransitive ? ' (embedded Maven metadata fallback)' : ' (embedded Maven metadata)';
  return { ...known, suffix };
}
