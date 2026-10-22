// Deliberately narrow: ambiguous statements must not overwrite a known fact.
export type NamedFacts = Partial<Record<"dogName" | "catName", { value: string; sourceMessageId?: string }>>;

export function readNamedFacts(metadata: unknown): NamedFacts {
  const raw = (metadata as { namedFacts?: Record<string, unknown> } | null)?.namedFacts;
  const result: NamedFacts = {};
  for (const key of ["dogName", "catName"] as const) {
    const fact = raw?.[key] as { value?: unknown; sourceMessageId?: unknown } | undefined;
    if (typeof fact?.value === "string" && /^[\p{L}][\p{L} '-]{0,59}$/u.test(fact.value)) {
      result[key] = {value: fact.value, ...(typeof fact.sourceMessageId === "string" && /^[a-f\d]{24}$/i.test(fact.sourceMessageId) ? {sourceMessageId:fact.sourceMessageId} : {})};
    }
  }
  return result;
}

export function extractNamedFacts(content: string): NamedFacts {
  const result: NamedFacts = {};
  if (/\b(?:imagine|pretend|roleplay|fictional|hypothetical|suppose|story)\b|["\u201c\u201d]/i.test(content)) return result;
  for (const sentence of content.match(/[^.!?\n]+[.!?]?/g) ?? []) {
    if (sentence.trim().endsWith("?")) continue;
    const text = sentence.trim().replace(/[.!]$/, "");
    if (/\b(?:maybe|perhaps|probably|might|think|if|pretend|imagine|is not|shayad|or|and)\b/i.test(text)) continue;
    const match = /^(?:(?:sorry|actually|correction)[,:]?\s+)?my (dog|cat)(?:'s|s)? name is ([\p{L}][\p{L}'-]*(?: (?!not\b)[\p{L}][\p{L}'-]*){0,2})(?:,? not [\p{L} '-]+)?$/iu.exec(text)
      ?? /^(?:(?:sorry|actually|correction)[,:]?\s+)?(?:mere|mera|meri) (dog|cat) ka naam ([\p{L}][\p{L}'-]*(?: [\p{L}][\p{L}'-]*){0,2}) hai(?:,? [\p{L} '-]+ (?:nahi|nahin))?$/iu.exec(text)
      ?? /^(?:sorry|actually|correction)[,:]?\s+(dog|cat) ka naam ([\p{L}][\p{L}'-]*(?: [\p{L}][\p{L}'-]*){0,2}) hai(?:,? [\p{L} '-]+ (?:nahi|nahin))?$/iu.exec(text);
    if (match && match[2]!.length <= 60) result[match[1]!.toLowerCase() === "dog" ? "dogName" : "catName"] = { value: match[2]! };
  }
  return result;
}

export function namedFactUpdate(content: string, sourceMessageId: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(extractNamedFacts(content)).map(([key, fact]) =>
    [`metadata.namedFacts.${key}`, {...fact, sourceMessageId}]));
}
