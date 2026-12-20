/**
 * What did the student mean? Plain rules, no AI model, so the answer is instant, free and the same
 * every time. Pure: text and context in, one meaning out. The assistant then acts on it over MCP.
 * The rule that matters: an unclear message is never turned into a food search.
 */
export type Lane = 'L1' | 'L2' | 'L3';
export type Intent =
  | 'greet' | 'thanks' | 'bye' | 'howareyou' | 'help' | 'who' | 'yes' | 'no'
  | 'status' | 'cancel' | 'savings' | 'lastbite' | 'friend' | 'group' | 'late' | 'fees' | 'how' | 'now'
  | 'whatson' | 'goeswith' | 'cheaper' | 'other' | 'food' | 'unclear';
export interface Dish { id: string; name: string; category: string; pricePaise: number; isLight: boolean; lane: Lane }
export interface Context {
  /** Every dish on the runs that are open, whichever lane. */
  dishes: Dish[];
  /** What the assistant last showed, in order, so "the second one" and "cheaper" mean something. */
  shown: Dish[];
  /** True when a price is on the table, so "yes" means "place it". */
  quoted: boolean;
}
export interface Meaning {
  intent: Intent; lane: Lane | null; dish: Dish | null; /** Asked for in the same breath: "biryani and an energy drink". */ also: Dish[]; quantity: number; maxPaise: number | null;
  veg: boolean; taste: 'light' | 'spicy' | 'sweet' | 'filling' | 'awake' | null; kind: 'drink' | 'snack' | 'meal' | null;
  /** 'HH:MM' when a time was given. */
  time: string | null;
  /** The student asked to order, not just to look. */
  wantsOrder: boolean;
}

const NONVEG = /chicken|egg|mutton|fish|prawn/i;
export const isVeg = (name: string) => !NONVEG.test(name);
const SPICY = /65|kothu|masala|biryani|bhurji|chaat/i;
const SWEET = /jamun|kulfi|mysore|milk|chocolate|lassi/i;
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, couple: 2 };
const ORDINAL: [RegExp, number][] = [[/\b(first|1st)\b/, 0], [/\b(second|2nd)\b/, 1], [/\b(third|3rd)\b/, 2], [/\b(fourth|4th)\b/, 3], [/\blast (one|option)\b/, -1]];
const GENERIC = new Set(['bowl', 'rice', 'half', 'masala', 'veg', 'milk', 'hot', 'curd', 'butter', 'juice', 'fruit']);

/** One typo is forgiven in words of five letters or more ("biriyani", "samossa"). */
function near(a: string, b: string) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, miss = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++miss > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return miss + (a.length - i) + (b.length - j) <= 1;
}
const singular = (w: string) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w);

function findDish(words: string[], lane: Lane | null, ctx: Context): Dish | null {
  const ws = words.map(singular);
  let best: Dish | null = null, top = 0;
  for (const d of ctx.dishes) {
    const parts = d.name.toLowerCase().replace(/[()]/g, '').split(/\s+/).map(singular);
    let score = 0;
    for (const p of parts) if (ws.some((w) => near(w, p))) score += GENERIC.has(p) ? 1 : 3;
    if (!score || (score < 3 && parts.length > 1 && score < parts.length)) continue;
    if (lane && d.lane === lane) score += 0.5;
    if (ctx.shown.some((s) => s.id === d.id)) score += 0.25;
    if (score > top) { top = score; best = d; }
  }
  return best;
}

export function understand(raw: string, ctx: Context): Meaning {
  const t = ` ${raw.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}₹:. ]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const words = t.trim().split(' ').filter(Boolean);
  const m: Meaning = { intent: 'unclear', lane: null, dish: null, also: [], quantity: 1, maxPaise: null, veg: false, taste: null, kind: null, time: null, wantsOrder: false };
  const is = (re: RegExp) => re.test(t);
  const done = (intent: Intent) => ({ ...m, intent });

  // Details, whatever the request is.
  if (is(/\b(canteen|tea ?break|break|between classes|class|queue|college shelf|morning|breakfast)\b/)) m.lane = 'L1';
  else if (is(/\b(hostel|room|desk|tonight|night|dinner|exams?|studying)\b/)) m.lane = 'L2';
  else if (is(/\b(outside|go(ing)? out|outing|saturday|sunday|weekend|walk in|eat there|dine|takeaway|take away|restaurant)\b/)) m.lane = 'L3';
  const cap = /(?:under|below|within|less than|upto|up to|max|budget(?: of)?|for)\s*(?:₹|rs\.?)?\s*(\d{2,4})\b(?!\s*(?:pm|am|:))/.exec(t) ?? /(?:₹|rs\.?)\s*(\d{2,4})\b/.exec(t) ?? /\b(\d{2,4})\s*(?:rs|rupees|bucks)\b/.exec(t);
  if (cap) m.maxPaise = Number(cap[1]) * 100;
  m.veg = is(/\b(veg|vegetarian|no (meat|chicken|egg))\b/) && !is(/\bnon ?veg\b/);
  m.taste = is(/\b(light|healthy|not heavy|easy on)\b/) ? 'light' : is(/\b(spicy|spice|kaaram|teekha)\b/) ? 'spicy' : is(/\b(sweet|dessert)\b/) ? 'sweet' : is(/\b(filling|heavy|starving|very hungry|full meal)\b/) ? 'filling' : is(/\b(energy|caffeine|stay(ing)? awake|all ?nighter|sleepy)\b/) ? 'awake' : null;
  m.kind = is(/\b(drink|something to drink|juice|beverage)\b/) ? 'drink' : is(/\b(snacks?|munch)\b/) ? 'snack' : is(/\b(meal|dinner|lunch)\b/) ? 'meal' : null;
  const clock = /\b(?:at|by|around|for)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(t) ?? /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/.exec(t);
  if (clock && !(cap && cap[1] === clock[1])) {
    let h = Number(clock[1]);
    if (h <= 23) {
      const pm = clock[3] === 'pm' || (!clock[3] && h < 12 && m.lane !== 'L1');
      if (pm && h < 12) h += 12; else if (clock[3] === 'am' && h === 12) h = 0;
      m.time = `${String(h).padStart(2, '0')}:${clock[2] ?? '00'}`;
    }
  }
  const qty = /\b(\d|one|two|three|four|five|couple)\s+(?:of\s+)?(?:the\s+|x\s+)?[a-z]/.exec(t);
  if (qty) m.quantity = Math.max(1, NUMBERS[qty[1]] ?? Number(qty[1]));
  m.wantsOrder = is(/\b(order|get me|buy|i(ll| will)? (want|have|take)|give me|place|book|add)\b/);
  for (const [re, i] of ORDINAL) if (is(re) && ctx.shown.length) m.dish = ctx.shown.at(i) ?? null;
  const pointed = !!m.dish;
  m.dish ??= findDish(words, m.lane, ctx);
  if (pointed) { m.wantsOrder = true; m.quantity = 1; }
  // Something of another kind, from the same place, after an "and".
  if (m.dish && !pointed) for (const part of raw.toLowerCase().split(/\b(?:and|with|plus)\b|[+,&]/)) {
    const d = findDish(part.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/), m.dish.lane, ctx);
    if (d && d.lane === m.dish.lane && ![m.dish, ...m.also].some((x) => x.category === d.category)) m.also.push(d);
  }
  // The food is the order; the drink goes with it.
  const main = m.also.findIndex((x) => x.category === 'meal');
  if (m.dish && m.dish.category !== 'meal' && main >= 0) [m.dish, m.also[main]] = [m.also[main], m.dish];

  // Small talk, only when that is all the message is.
  const short = words.length <= 4 && !m.dish;
  if (short && is(/^ (hi+|hello+|hey+|yo|hii+|vanakkam|namaste|namaskaram|sup|good (morning|afternoon|evening|night))\b/)) return done('greet');
  if (short && is(/\b(how are you|hows it going|whats up|wassup)\b/)) return done('howareyou');
  if (short && is(/\b(thanks|thank you|thx|tq|nandri|great|nice|cool|awesome|super)\b/)) return done('thanks');
  if (short && is(/\b(bye|good ?night|see you|later)\b/)) return done('bye');
  if (is(/\b(who are you|are you (an? )?(ai|bot|human|real)|what are you)\b/)) return done('who');
  if (is(/\b(help|what can you do|what do you do|options|how do i use)\b/) && !m.dish) return done('help');

  // Things about the student's own order.
  if (is(/\b(cancel|refund|dont want it|remove my order)\b/)) return done('cancel');
  if (is(/\b(friend|someone|roommate|somebody)\b.*\b(collect|pick|get|take)|\b(cant come|cant collect|delegate)\b/)) return done('friend');
  if (is(/\b(wheres?|where is|track|status|my (bag|order|food)|how long|reached|arrive[ds]?|eta|is it ready|ready yet)\b/) && (!m.wantsOrder || is(/\b(wheres?|where is|track|status|my order)\b/)) && !is(/\b(add|change|place)\b/)) return done('status');
  if (is(/\b(late|delay(ed)?|not come|taking long)\b/) && !is(/\blate night\b/)) return done('late');
  if (is(/\b(saved?|savings?|credits?|balance)\b/)) return done('savings');
  if (is(/\b(last ?bite|left ?overs?|half price|unclaimed)\b/)) return done('lastbite');
  if (is(/\b(friends|group|floor|together|share link|split)\b/) && !m.dish) return done('group');

  // About Huddle (before "different" can mean "another dish").
  if (is(/\b(how (does|do)|explain|difference|different from|vs|versus|why huddle|what is (huddle|this))\b/)) return done('how');

  // A price is on the table.
  if (is(/^ (yes|yeah|yep|yup|ok|okay|sure|confirm|place( it| order| the order)?|do it|go ahead|seri|haan|order it|buy it|pay)\b/) && words.length <= 4 && !m.dish) return done('yes');
  if (is(/^ (no|nope|nah|not now|leave it|stop|venda)\b/) && words.length <= 4) return done('no');
  if (is(/\b(cheaper|less expensive|too (much|expensive|costly)|something less)\b/)) return done('cheaper');
  if (is(/\b(something else|anything else|other|another|different|more options)\b/) && !m.dish) return done('other');

  if (is(/\b(right now|immediately|asap|urgent|this minute|in \d+ min(ute)?s?|quick(ly)?|fast)\b/) && !m.dish) return done('now');
  if (is(/\b(fees?|charges?|delivery (cost|charge)|how much (is|does) (delivery|huddle))\b/)) return done('fees');

  // Food. "What goes with biryani" is about the side, not the biryani.
  if (is(/\b(goes?( well| good)? with|side for|pairs?( well)? with|along with|have with|(eat|drink) with)\b/)) return { ...done('goeswith'), dish: null };
  if (m.dish) return done('food');
  if (m.taste || m.kind || m.maxPaise || m.veg || m.time || is(/\b(hungry|eat|food|menu|suggest|recommend|craving|want something|something)\b/)) return done('food');
  if (m.lane || is(/\b(whats on|whats open|open|run|available|today|tomorrow)\b/)) return done('whatson');
  return m;
}

/** The dishes that fit, best first. */
export function matches(m: Meaning, dishes: Dish[], lane: Lane): Dish[] {
  const fit = dishes.filter((d) => d.lane === lane
    && (!m.maxPaise || d.pricePaise * m.quantity <= m.maxPaise)
    && (!m.veg || isVeg(d.name))
    && (!m.kind || (m.kind === 'drink' ? d.category === 'drink' : m.kind === 'snack' ? ['snack', 'dessert'].includes(d.category) : d.category === 'meal'))
    && (m.taste !== 'spicy' || SPICY.test(d.name)) && (m.taste !== 'sweet' || SWEET.test(d.name)) && (m.taste !== 'filling' || d.category === 'meal') && (m.taste !== 'awake' || /energy|coffee|\btea\b/i.test(d.name)));
  if (m.taste === 'light') return fit.filter((d) => d.isLight || d.pricePaise <= 6000 || d.category !== 'meal').sort((a, b) => Number(b.isLight) - Number(a.isLight) || a.pricePaise - b.pricePaise);
  if (m.taste === 'filling') return fit.sort((a, b) => b.pricePaise - a.pricePaise);
  return fit;
}
