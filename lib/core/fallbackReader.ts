// Keyword reader used only when Gemini is unreachable. It must never stall the agent,
// and it should get the common replies right: yes/no/maybe/stop, the party size and
// the obvious dietary words. Anything it is unsure of becomes "unclear", which earns
// the guest one clarification email rather than a wrong seat count.

export interface FallbackReading {
  status: "yes" | "no" | "maybe" | "unclear" | "stop_contact";
  plus_ones: number | null;
  plus_one_basis: "stated" | "assumed" | null;
  dietary_own: string | null;
  dietary_plus_ones: string | null;
}

const WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12,
};
const NUM = String.raw`(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : WORDS[s] ?? NaN);

const PEOPLE = String.raw`(?:friends?|guests?|people|persons?|others?|more|kids?|children|sons?|daughters?|colleagues?|family members?|members?|cousins?|relatives?|plus[- ]?ones?|adults?)`;
const PARTNER = /\b(wife|husband|hubby|partner|spouse|fianc[eé]e?|girlfriend|boyfriend|plus[- ]one|my \+1)\b/;

const STOP = /\b(stop (emailing|e-mailing|contacting|sending)|unsubscribe|leave me alone|do not (email|contact)|don'?t (email|contact)|remove me)\b/;
const NO = /\b(can'?t (make|come|attend|join|do)|cannot (make|come|attend|join)|can not (make|come|attend)|won'?t (be|make|come|attend)|unable to|not (be )?(coming|attending|able)|will not (be|make|come)|have to (decline|pass)|must decline|decline|regret(fully)?|count me out|out of (town|station)|travell?ing)\b|^\s*no\b|\bno,? (thanks|thank you)\b/;
const MAYBE = /\b(maybe|might|not sure|unsure|depends|perhaps|probably|possibly|tentative(ly)?|let me check|will (confirm|let you know)|get back to you|try to)\b/;
const YES = /\b(yes|yep|yeah|yup|sure|definitely|absolutely|count (me|us) in|will be there|i'?ll be there|we'?ll be there|attending|coming|can come|can make it|will come|will attend|happy to (come|attend|join)|see you|i'?m in|we'?re in|delighted|confirm(ed)?)\b/;

const DIET = /\b(pure veg|veg(etarian)?|vegan|jain|eggetarian|pescatarian|gluten[- ]free|coeliac|celiac|nut[- ]?(free|allergy|allergic)|peanut allergy|lactose[- ]intolerant|dairy[- ]free|halal|kosher|no (pork|beef|onion|garlic|seafood|eggs?))\b/g;

function dietary(t: string): { own: string | null; pp: string | null } {
  const found = [...t.matchAll(DIET)];
  if (!found.length) return { own: null, pp: null };
  let own: string[] = [];
  let pp: string[] = [];
  for (const m of found) {
    // Look back over the clause the dietary word sits in.
    const start = Math.max(t.lastIndexOf(",", m.index!), t.lastIndexOf(".", m.index!), t.lastIndexOf(";", m.index!), 0);
    const clause = t.slice(start, m.index! + m[0].length);
    const both = /\b(both|all of us|we('re| are)|everyone|all)\b/.test(clause);
    const others = /\b(she|he|they|her|his|their|wife|husband|hubby|partner|kids?|children|son|daughter|friends?|one of them|guests?)\b/.test(clause);
    if (both) {
      own.push(m[0]);
      pp.push(m[0]);
    } else if (others && !/\b(i|i'?m|me|my(self)?)\b/.test(clause)) pp.push(m[0]);
    else own.push(m[0]);
  }
  own = [...new Set(own)];
  pp = [...new Set(pp)];
  return { own: own.length ? own.join(", ") : null, pp: pp.length ? pp.join(", ") : null };
}

function partySize(t: string): { plus: number | null; basis: "stated" | "assumed" | null } {
  if (/\b(just|only) (me|myself)\b|\bmyself only\b|\bon my own\b|\balone\b|\bsolo\b/.test(t)) return { plus: 0, basis: "stated" };
  let plus = 0;
  let found = false;
  // "6 of us", "party of 4", "we are 3", "table for 2": a total including the guest.
  const total = t.match(new RegExp(String.raw`\b${NUM} of us\b|\bparty of ${NUM}\b|\bwe(?:'re| are| will be) ${NUM}\b|\btable for ${NUM}\b|\b${NUM} (?:people|persons|adults) (?:in total|total|including me)\b`));
  if (total) {
    const n = num(total.slice(1).find((x) => x !== undefined)!);
    if (n >= 1) {
      plus += n - 1;
      found = true;
    }
  }
  // "+2", "plus 2", "bringing 2 friends", "with my 3 kids", "and 5 cousins".
  const rest = total ? t.replace(total[0], " ") : t;
  for (const m of rest.matchAll(new RegExp(String.raw`(?:\+\s*(\d{1,2})\b|\bplus ${NUM}\b(?!\s*of)|\b${NUM} (?:more |extra |other |of my |of our )?${PEOPLE})`, "g"))) {
    const n = num(m[1] ?? m[2] ?? m[3]);
    if (Number.isFinite(n)) {
      plus += n;
      found = true;
    }
  }
  if (!total && PARTNER.test(t) && !new RegExp(String.raw`\b(?:without|not) (?:my )?(?:wife|husband|hubby|partner|spouse)\b`).test(t)) {
    plus += 1;
    found = true;
  }
  if (found) return { plus, basis: "stated" };
  if (/\b(whole|entire|my) family\b|\bthe family\b|\bkids\b|\bchildren\b/.test(t)) return { plus: null, basis: null }; // size unknown
  return { plus: 0, basis: null };
}

export function fallbackRead(text: string): FallbackReading {
  const t = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  const empty = { plus_ones: null, plus_one_basis: null, dietary_own: null, dietary_plus_ones: null } as const;
  if (!t) return { status: "unclear", ...empty };
  if (STOP.test(t)) return { status: "stop_contact", ...empty, plus_ones: 0 };

  const yes = YES.test(t);
  const no = NO.test(t);
  const maybe = MAYBE.test(t);
  // "Sorry, I can't make it" is no; "sorry, I can come after all" is yes; both signals at once is unclear.
  let status: FallbackReading["status"];
  if (maybe) status = "maybe";
  else if (yes && no) status = /\bafter all\b|\bchanged my mind\b|\bactually\b/.test(t) && /\bcan (come|make it)\b|\bwill (come|be there)\b|\bcoming\b/.test(t) && !/\bcan'?t|cannot|won'?t\b/.test(t) ? "yes" : "unclear";
  else if (no) status = "no";
  else if (yes) status = "yes";
  else status = "unclear";

  if (status !== "yes") return { status, ...empty, plus_ones: status === "no" ? 0 : null };
  const size = partySize(t);
  const d = dietary(t);
  return { status, plus_ones: size.plus, plus_one_basis: size.basis, dietary_own: d.own, dietary_plus_ones: d.pp };
}
