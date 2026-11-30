/** Deterministic fallback grouping, used if Gemini's grouping is unavailable. */
const SYNONYMS: [RegExp, string][] = [
  [/\b(vegan|plant[- ]based)\b/, "vegan"],
  [/\b(veg|vegetarian|veggie|pure veg|no meat)\b/, "vegetarian"],
  [/\b(jain)\b/, "jain"],
  [/\b(gluten|celiac|coeliac)\b/, "gluten-free"],
  [/\b(nut|nuts|peanut|peanuts|tree nut)\b/, "nut allergy"],
  [/\b(dairy|lactose|milk)\b/, "dairy-free"],
  [/\b(halal)\b/, "halal"],
  [/\b(kosher)\b/, "kosher"],
  [/\b(egg|eggs|eggless)\b/, "egg-free"],
  [/\b(shellfish|seafood|prawn|fish)\b/, "seafood allergy"],
  [/\b(no (beef|pork))\b/, "no beef/pork"],
];

export function fallbackCategories(text: string): string[] {
  const parts = text
    .toLowerCase()
    .split(/[,;\n]| and | & |\//)
    .map((p) => p.trim())
    .filter(Boolean);
  const out = new Set<string>();
  for (const p of parts) {
    const hit = SYNONYMS.find(([re]) => re.test(p));
    out.add(hit ? hit[1] : p.replace(/\s+/g, " "));
  }
  return [...out];
}

export interface DietaryPerson {
  own: string | null;
  plus_ones: string | null;
  plus_one_count: number;
}

/**
 * Count one line per person per category. `map` is raw text -> categories
 * (from Gemini). Anything not in the map uses the fallback grouping.
 * Callers pass seated guests only.
 */
export function countDietary(
  people: DietaryPerson[],
  map: Record<string, string[]> = {},
): Record<string, number> {
  const counts: Record<string, number> = {};
  const cats = (t: string) => (map[t] && map[t].length ? map[t] : fallbackCategories(t));
  const add = (c: string, n: number) => {
    if (n > 0) counts[c] = (counts[c] ?? 0) + n;
  };
  for (const p of people) {
    if (p.own) for (const c of cats(p.own)) add(c.trim().toLowerCase(), 1);
    if (p.plus_ones) for (const c of cats(p.plus_ones)) add(c.trim().toLowerCase(), p.plus_one_count);
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}
