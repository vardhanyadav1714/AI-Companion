import data from "../data/places.json" with { type: "json" };

export const indiaBillingStates = [
  "ANDAMAN AND NICOBAR ISLANDS", "ANDHRA PRADESH", "ARUNACHAL PRADESH", "ASSAM", "BIHAR", "CHANDIGARH",
  "CHHATTISGARH", "DADRA AND NAGAR HAVELI AND DAMAN AND DIU", "DELHI", "GOA", "GUJARAT", "HARYANA",
  "HIMACHAL PRADESH", "JAMMU AND KASHMIR", "JHARKHAND", "KARNATAKA", "KERALA", "LADAKH", "LAKSHADWEEP",
  "MADHYA PRADESH", "MAHARASHTRA", "MANIPUR", "MEGHALAYA", "MIZORAM", "NAGALAND", "ODISHA", "PUDUCHERRY",
  "PUNJAB", "RAJASTHAN", "SIKKIM", "TAMIL NADU", "TELANGANA", "TRIPURA", "UTTAR PRADESH", "UTTARAKHAND", "WEST BENGAL"
] as const;
export type Place = { id: string; label: string; city: string; state: string; countryCode: string; billingAdministrativeArea: string | null };
function normalize(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
const rows = data.map(row => {
  const candidate = row.state === "Andaman and Nicobar" ? "ANDAMAN AND NICOBAR ISLANDS" : row.state.toUpperCase();
  const place: Place = { id: row.id, city: row.name, state: row.state, countryCode: row.countryCode,
    label: [row.name, row.state, row.country].filter(Boolean).join(", "),
    billingAdministrativeArea: row.countryCode === "IN" && indiaBillingStates.includes(candidate as typeof indiaBillingStates[number]) ? candidate : null };
  return { place, names: [row.name, ...row.aliases].map(normalize), population: row.population };
});
const byId = new Map(rows.map(row => [row.place.id, row.place]));
// Prefix buckets bound autocomplete work without an external geocoder or Mongo scan.
const prefixes = new Map<string, typeof rows>();
for (const row of rows) {
  const keys = new Set(row.names.flatMap(name => name.split(" ").filter(word => word.length >= 2).map(word => word.slice(0, 2))));
  for (const key of keys) {
    const bucket = prefixes.get(key) ?? [];
    bucket.push(row);
    prefixes.set(key, bucket);
  }
}
export function resolvePlace(id: string): Place | undefined { return byId.get(id); }
export function searchPlaces(input: string): Place[] {
  const query = normalize(input);
  if (query.length < 2 || query.length > 80) return [];
  const matches = (prefixes.get(query.slice(0, 2)) ?? []).flatMap(row => {
    const score = row.names.some(name => name === query) ? 0 : row.names.some(name => name.startsWith(query)) ? 1
      : row.names.some(name => name.split(" ").some(word => word.startsWith(query))) ? 2 : null;
    return score === null ? [] : [{ ...row, score }];
  });
  return matches.sort((a, b) => a.score - b.score || b.population - a.population).slice(0, 8).map(row => row.place);
}
