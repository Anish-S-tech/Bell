/**
 * "Ask Bell" (Swiggy use 10, backend/README.md) without an AI model: a student types or says "something spicy under
 * ₹150 for tonight" and Bell reads it with plain rules (budget, veg, taste, kind of food, time,
 * dish words), then ranks the dishes on runs they can still order. No AI model, no cost per
 * question, the same answer every time, and the screen shows exactly how it read the request.
 */
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad } from '../common/errors';
import { CatalogService } from './catalog.service';

export type Taste = 'spicy' | 'sweet' | 'cold' | 'warm' | 'light' | 'filling';
export type Kind = 'meal' | 'snack' | 'drink' | 'dessert';
export interface Wish {
  maxPaise: number | null;
  veg: boolean | null;
  tastes: Taste[];
  kinds: Kind[];
  /** 'now' = the soonest run; 'tonight' = runs ready from 18:00; 'HH:MM' = nearest to that time. */
  when: 'now' | 'tonight' | string | null;
  words: string[];
}

const NONVEG = ['chicken', 'mutton', 'egg', 'fish', 'prawn', 'beef', 'pork', 'keema', 'kheema'];
const TASTE_WORDS: Record<Taste, string[]> = {
  spicy: ['spicy', 'spice', 'hot and spicy', 'teekha', 'masaledar', 'chilli', 'chili', 'fiery', 'kaaram', 'karam'],
  sweet: ['sweet', 'dessert', 'something sweet', 'meetha'],
  cold: ['cold', 'chilled', 'cool', 'refreshing', 'icy'],
  warm: ['warm', 'hot food', 'something hot'],
  light: ['light', 'healthy', 'not heavy', 'small'],
  filling: ['filling', 'heavy', 'full meal', 'very hungry', 'starving', 'proper meal'],
};
const KIND_WORDS: Record<Kind, string[]> = {
  meal: ['meal', 'dinner', 'lunch', 'rice', 'full meal'],
  snack: ['snack', 'snacks', 'munch', 'bite'],
  drink: ['drink', 'juice', 'shake', 'beverage', 'coffee', 'tea', 'lassi'],
  dessert: ['dessert', 'ice cream', 'icecream', 'kulfi'],
};
/** Dish words that make a dish spicy or sweet, for the taste wishes. */
const SPICY_DISH = ['65', 'chilli', 'chili', 'pepper', 'schezwan', 'masala', 'kothu', 'chettinad', 'biryani', 'bhurji', 'vindaloo', 'tikka', 'manchurian'];
const SWEET_DISH = ['jamun', 'kulfi', 'lassi', 'shake', 'rose milk', 'chocolate', 'halwa', 'payasam', 'ice cream', 'brownie', 'mango'];
const STOP = new Set(['i', 'want', 'something', 'some', 'for', 'a', 'an', 'the', 'under', 'below', 'within', 'less', 'than', 'upto', 'up', 'to', 'rs', 'inr', 'tonight', 'now', 'today', 'please', 'me', 'get', 'give', 'order', 'and', 'or', 'with', 'veg', 'vegetarian', 'non', 'at', 'around', 'by', 'pm', 'am', 'any', 'anything', 'food', 'eat', 'hungry', 'can', 'you', 'is', 'there', 'what', 'good', 'nice', 'late', 'night', 'snack', 'meal', 'drink', 'dessert', 'cheap', 'budget', 'quick', 'asap', 'soon', 'of', 'in', 'on', 'my', 'which', 'no', 'not', 'too', 'very', 'dinner', 'lunch', 'snacks', 'beverage', 'munch', 'bite', 'rupees', 'bucks']);

/** 'HH:MM' (24-hour) in IST. */
const ist24 = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16);

const has = (text: string, phrase: string) => new RegExp(`(^|[^a-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(text);

/** Reads a request in plain words. Pure; unit-tested. */
export function readWish(raw: string): Wish {
  const t = ` ${raw.toLowerCase().replace(/₹\s*/g, ' rs ').replace(/\s+/g, ' ').trim()} `;
  const budget = /(?:under|below|within|less than|upto|up to|max|maximum|<)\s*(?:rs\.?\s*|inr\s*)?(\d{2,4})/.exec(t) ?? /(?:rs\.?|inr)\s*(\d{2,4})\b/.exec(t) ?? /\b(\d{2,4})\s*(?:rs|rupees|bucks)\b/.exec(t);
  const nonVegAsked = /\bnon[\s-]?veg/.test(t) || NONVEG.some((w) => has(t, w));
  const vegAsked = !nonVegAsked && (/\b(veg|vegetarian|pure veg|no meat|without meat|no chicken|no egg)\b/.test(t));
  const tastes = (Object.keys(TASTE_WORDS) as Taste[]).filter((k) => TASTE_WORDS[k].some((w) => has(t, w)));
  const kinds = (Object.keys(KIND_WORDS) as Kind[]).filter((k) => KIND_WORDS[k].some((w) => has(t, w)));
  let when: Wish['when'] = null;
  const clock = /\b(?:at|around|by|before)?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/.exec(t) ?? /\b(?:at|around|by|before)\s+(\d{1,2})(?::(\d{2}))?\b/.exec(t) ?? /\b(\d{1,2}):(\d{2})\b/.exec(t);
  if (clock) {
    let h = Number(clock[1]);
    const m = Number(clock[2] ?? 0);
    const ap = clock[3];
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (!ap && h >= 1 && h <= 11 && /\b(tonight|night|evening)\b/.test(t)) h += 12;
    if (h < 24 && m < 60) when = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  if (!when && /\b(now|asap|right now|quick|soon|immediately)\b/.test(t)) when = 'now';
  if (!when && /\b(tonight|late night|night|dinner)\b/.test(t)) when = 'tonight';
  const words = t.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .filter((w) => !Object.values(TASTE_WORDS).flat().some((x) => x === w));
  return { maxPaise: budget ? Number(budget[1]) * 100 : null, veg: nonVegAsked ? false : vegAsked ? true : null, tastes, kinds, when, words: [...new Set(words)] };
}

export interface Candidate {
  menuItemId: string; name: string; category: string; temperature: string; isLight: boolean; pricePaise: number;
  kitchenName: string; runId: string; runName: string; readyAt: string; orderBy: string;
}
export const isVegDish = (name: string) => !NONVEG.some((w) => has(` ${name.toLowerCase()} `, w));

/** Ranks dishes for a wish, with the reasons shown to the student. Pure; unit-tested. */
export function rankDishes(w: Wish, list: Candidate[], max = 6) {
  const scored = [];
  for (const c of list) {
    const name = ` ${c.name.toLowerCase()} `;
    const why: string[] = [];
    let score = 0;
    if (w.maxPaise != null) { if (c.pricePaise > w.maxPaise) continue; why.push(`under ₹${w.maxPaise / 100}`); }
    const veg = isVegDish(c.name);
    if (w.veg === true) { if (!veg) continue; why.push('veg'); }
    if (w.veg === false) { if (veg) continue; why.push('non-veg'); score += 1; }
    if (w.kinds.length) {
      if (!w.kinds.includes(c.category as Kind)) continue;
      score += 1;
    }
    for (const taste of w.tastes) {
      const hit = taste === 'spicy' ? SPICY_DISH.find((x) => has(name, x))
        : taste === 'sweet' ? (c.category === 'dessert' ? 'dessert' : SWEET_DISH.find((x) => has(name, x)))
        : taste === 'cold' ? (['cold', 'frozen'].includes(c.temperature) ? 'served cold' : undefined)
        : taste === 'warm' ? (c.temperature === 'hot' ? 'served hot' : undefined)
        : taste === 'light' ? (c.isLight ? 'light' : undefined)
        : c.category === 'meal' && !c.isLight ? 'a full meal' : undefined;
      if (hit) { score += 3; why.push(taste === 'spicy' ? `spicy (${hit.trim()})` : hit); }
    }
    const words = w.words.filter((x) => has(name, x) || name.includes(x));
    score += words.length * 4;
    if (words.length) why.push(`matches "${words.join(' ')}"`);
    // Asked for tastes or dishes but nothing fits: leave it out rather than guess.
    if ((w.tastes.length || w.words.length) && score === 0) continue;
    scored.push({ ...c, score, why });
  }
  return scored.sort((a, b) => b.score - a.score || a.pricePaise - b.pricePaise).slice(0, max);
}

/** Keeps the runs that fit the wish's time. */
export function runsForWhen<T extends { readyAt: string | Date }>(when: Wish['when'], list: T[]): T[] {
  if (!list.length || !when) return list;
  if (when === 'now') return list.slice(0, 1);
  if (when === 'tonight') return list.filter((r) => ist24(new Date(r.readyAt)) >= '18:00' || ist24(new Date(r.readyAt)) < '04:00');
  const target = Number(when.slice(0, 2)) * 60 + Number(when.slice(3));
  const mins = (r: T) => { const [h, m] = ist24(new Date(r.readyAt)).split(':').map(Number); return h * 60 + m; };
  const best = Math.min(...list.map((r) => Math.abs(mins(r) - target)));
  return list.filter((r) => Math.abs(mins(r) - target) === best);
}

@Injectable()
export class SuggestService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private catalog: CatalogService) {}

  async suggest(userId: string, text: string) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u?.campusId) throw bad('no_campus', 'Join your college in Bell first.');
    const wish = readWish(text);
    const open = (await this.catalog.listRuns(u.campusId, {})).filter((r) => r.canOrder);
    const fitting = runsForWhen(wish.when, open);
    const candidates: Candidate[] = [];
    for (const r of fitting.slice(0, 4)) {
      const d = await this.catalog.runDetail(r.id);
      for (const m of d.menu) {
        if (m.unavailable || m.kitchenType === 'instamart') continue;
        candidates.push({ menuItemId: m.id, name: m.name, category: m.category, temperature: m.temperature, isLight: m.isLight, pricePaise: m.pricePaise, kitchenName: m.kitchenName, runId: r.id, runName: r.name, readyAt: String(r.readyAt instanceof Date ? r.readyAt.toISOString() : r.readyAt), orderBy: String(r.orderBy instanceof Date ? r.orderBy.toISOString() : r.orderBy) });
      }
    }
    // The same dish on two runs: keep the sooner one.
    const seen = new Set<string>();
    const unique = candidates.filter((c) => { const k = c.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    return { understood: wish, runsLookedAt: fitting.length, dishes: rankDishes(wish, unique).map(({ score: _s, ...d }) => d) };
  }
}
