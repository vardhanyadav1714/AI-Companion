import { isIP } from "node:net";

export function trustedProxySetting(raw: string, legacyTrustAll: boolean, production: boolean): false | true | string[] {
  const entries = raw.split(",").map(value => value.trim()).filter(Boolean);
  if (!entries.length) {
    if (legacyTrustAll && production) throw new Error("Use explicit TRUST_PROXY_CIDRS instead of trusting all forwarded headers in production");
    return legacyTrustAll;
  }
  for (const entry of entries) {
    const [address, prefix, extra] = entry.split("/");
    const version = isIP(address ?? "");
    if (!version || extra !== undefined || (prefix !== undefined &&
      (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > (version === 4 ? 32 : 128)))) {
      throw new Error("TRUST_PROXY_CIDRS must contain explicit IP addresses or non-global CIDRs");
    }
  }
  return entries;
}
