// Run with `npm test` (Node's own test runner).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matches, understand } from '../src/host-preview/understand.ts';

const d = (id, name, lane, pricePaise, category = 'meal', isLight = false) => ({ id, name, lane, pricePaise, category, isLight });
const dishes = [
  d('roll', 'Egg roll', 'L2', 4900), d('bhurji', 'Egg bhurji bowl', 'L2', 5900), d('rajma', 'Rajma chawal bowl', 'L2', 7900), d('c65', 'Chicken 65 rice bowl', 'L2', 9900),
  d('milk', 'Hot badam milk', 'L2', 3500, 'drink'), d('samosa', 'Samosa', 'L1', 1500, 'snack'), d('tea', 'Tea', 'L1', 1000, 'drink'), d('cbir', 'Chicken biryani', 'L3', 15000),
];
const ctx = { dishes, shown: [], quoted: false };
const u = (t, c = ctx) => understand(t, c);

test('small talk is small talk, never a food search', () => {
  for (const t of ['hi', 'Hii', 'hello!', 'hey there', 'vanakkam', 'good evening']) assert.equal(u(t).intent, 'greet', t);
  assert.equal(u('thanks').intent, 'thanks');
  assert.equal(u('are you an AI?').intent, 'who');
  assert.equal(u('asdf qwerty').intent, 'unclear');
  assert.equal(u('what can you do').intent, 'help');
});
test('a greeting with a request is the request', () => {
  const m = u('hi get me an egg roll');
  assert.equal(m.intent, 'food'); assert.equal(m.dish.id, 'roll'); assert.ok(m.wantsOrder);
});
test('a dish finds its own lane', () => {
  assert.equal(u('i want biryani').dish.lane, 'L3');
  assert.equal(u('two samosas').dish.id, 'samosa'); assert.equal(u('two samosas').quantity, 2);
  assert.equal(u('biriyani please').dish.id, 'cbir', 'one typo is forgiven');
});
test('budget, veg and taste', () => {
  const m = u('something light under ₹60 before my exam');
  assert.equal(m.intent, 'food'); assert.equal(m.lane, 'L2'); assert.equal(m.maxPaise, 6000); assert.equal(m.taste, 'light');
  assert.ok(matches(m, dishes, 'L2').every((x) => x.pricePaise <= 6000));
  assert.deepEqual(matches(u('veg dinner'), dishes, 'L2').map((x) => x.id), ['rajma']);
});
test('follow-ups use what was shown', () => {
  const shown = [dishes[0], dishes[1]];
  assert.equal(u('the second one', { ...ctx, shown }).dish.id, 'bhurji');
  assert.equal(u('something cheaper', { ...ctx, shown }).intent, 'cheaper');
  assert.equal(u('yes', { ...ctx, quoted: true }).intent, 'yes');
  assert.equal(u('order it', { ...ctx, quoted: true }).intent, 'yes');
});
test('my order', () => {
  assert.equal(u("where's my bag?").intent, 'status');
  for (const t of ['where is my order', 'track my order', 'order status', 'is my food ready yet']) assert.equal(u(t).intent, 'status', t);
  assert.equal(u('any leftovers').intent, 'lastbite');
  assert.equal(u('cancel my order').intent, 'cancel');
  assert.equal(u('my friend will collect it').intent, 'friend');
  assert.equal(u('how much have I saved').intent, 'savings');
});
test('places, times and right now', () => {
  assert.equal(u('canteen').intent, 'whatson'); assert.equal(u('canteen').lane, 'L1');
  assert.equal(u('I am going out on saturday').lane, 'L3');
  assert.equal(u('food at 10 pm').time, '22:00');
  assert.equal(u('i need it right now').intent, 'now');
  assert.equal(u('how is this different from normal swiggy').intent, 'how');
});
test('what goes with it, and staying awake', () => {
  const more = { ...ctx, dishes: [...dishes, d('mon', 'Energy drink', 'L2', 8900, 'drink')] };
  assert.equal(u('what goes with biryani?', more).intent, 'goeswith');
  assert.equal(u('something to have with my biryani', more).intent, 'goeswith');
  assert.equal(u('get me an energy drink', more).dish.id, 'mon');
  const m = u('need something to stay awake', more);
  assert.equal(m.intent, 'food'); assert.deepEqual(matches(m, more.dishes, 'L2').map((x) => x.id), ['mon']);
});
test('two things in one breath are one order', () => {
  const more = { ...ctx, dishes: [d('b2', 'Chicken biryani', 'L2', 15000), ...dishes, d('mon', 'Energy drink', 'L2', 8900, 'drink')] };
  const m = u('biryani and an energy drink', more);
  assert.equal(m.intent, 'food'); assert.equal(m.dish.id, 'b2'); assert.deepEqual(m.also.map((x) => x.id), ['mon']);
  assert.deepEqual(u('chicken biryani', more).also, []);
  assert.deepEqual(u('egg roll and samosa', more).also, [], 'never from two places at once');
});
