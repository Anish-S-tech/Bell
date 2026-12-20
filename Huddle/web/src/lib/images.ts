/**
 * Photos for dishes and kitchens. The API has no image field, so dishes are matched to
 * one of the bundled Wikimedia Commons photos by name (see src/data/image-credits.json).
 */
const RULES: [RegExp, string][] = [
  [/kothu/i, 'kothu-parotta'], [/parotta/i, 'parotta'], [/masala dosa/i, 'masala-dosa'], [/dosa/i, 'dosa'], [/idli/i, 'idli'],
  [/vada|bonda/i, 'medu-vada'], [/chicken 65/i, 'chicken-65'], [/mutton biryani/i, 'mutton-biryani'], [/biryani/i, 'biryani'],
  [/curd rice/i, 'curd-rice'], [/bhurji/i, 'egg-bhurji'], [/paneer (butter|masala)|paneer.*bowl/i, 'paneer'], [/rajma/i, 'rajma'],
  [/egg roll|paneer wrap|kathi|frankie/i, 'kathi-roll'], [/wrap|roll/i, 'wrap'], [/samosa/i, 'samosa'], [/puff/i, 'puff'],
  [/sandwich/i, 'sandwich'], [/chaat|sprouts|puri/i, 'chaat'], [/filter coffee/i, 'filter-coffee'], [/sukku|ginger/i, 'sukku-coffee'],
  [/cold coffee|iced coffee/i, 'cold-coffee'], [/\btea\b|chai/i, 'chai'], [/lassi/i, 'lassi'], [/rose milk|falooda|faluda/i, 'rose-milk'], [/badam|\bmilk\b/i, 'lassi'],
  [/lemon|lime|shikanji/i, 'lemon-juice'], [/fruit/i, 'fruit-bowl'], [/kulfi|shake/i, 'kulfi'],
  [/jamun/i, 'gulab-jamun'], [/chocolate/i, 'chocolate'], [/cola|soda/i, 'cola'], [/chips/i, 'chips'], [/noodle/i, 'noodles'],
  [/juice/i, 'juice'], [/coffee/i, 'filter-coffee'], [/thali|meals/i, 'thali'],
];
const BY_CATEGORY: Record<string, string> = { meal: 'thali', snack: 'samosa', drink: 'juice', dessert: 'gulab-jamun', grocery: 'chips' };

export const img = (slug: string) => `/img/food/${slug}.jpg`;

export function dishSlug(name: string, category?: string) {
  return RULES.find(([re]) => re.test(name))?.[1] ?? BY_CATEGORY[category ?? ''] ?? 'thali';
}
export const dishImage = (name: string, category?: string) => img(dishSlug(name, category));

export function kitchenImage(name: string, type?: string) {
  if (type === 'instamart' || /instamart/i.test(name)) return img('chips');
  if (/biryani/i.test(name)) return img('biryani');
  if (/tiffin/i.test(name)) return img('idli');
  if (/street/i.test(name)) return img('noodles');
  if (/bake/i.test(name)) return img('puff');
  if (/bowl/i.test(name)) return img('chicken-65');
  if (/wrap|roll/i.test(name)) return img('kathi-roll');
  if (/kulfi|shake|dessert/i.test(name)) return img('kulfi');
  if (/juice/i.test(name)) return img('juice');
  if (/hotel/i.test(name)) return img('parotta');
  if (type === 'canteen' || /canteen/i.test(name)) return img('idli');
  return img('thali');
}

/** Cover photo for a run: its featured dish, else its first dish. */
export function runCover(menu: { name: string; category: string; featured: boolean; kitchenType?: string }[] | undefined, fallback = 'thali') {
  const main = (menu ?? []).filter((x) => x.kitchenType !== 'instamart');
  const m = main.find((x) => x.featured && x.category === 'meal') ?? main.find((x) => x.category === 'meal')
    ?? main.find((x) => x.featured) ?? main[0] ?? menu?.[0];
  return m ? dishImage(m.name, m.category) : img(fallback);
}

/** Home "What's on your mind?" row. `q` searches dish and kitchen names. */
export const CATEGORIES = [
  { label: 'Biryani', q: 'biryani', slug: 'biryani' },
  { label: 'Dosa', q: 'dosa', slug: 'masala-dosa' },
  { label: 'Parotta', q: 'parotta', slug: 'kothu-parotta' },
  { label: 'Rolls', q: 'roll|wrap', slug: 'kathi-roll' },
  { label: 'Bowls', q: 'bowl', slug: 'chicken-65' },
  { label: 'Snacks', q: 'samosa|puff|vada|bonda|sandwich|chaat|chips', slug: 'samosa' },
  { label: 'Coffee & tea', q: 'coffee|tea', slug: 'filter-coffee' },
  { label: 'Juices', q: 'juice|lassi|milk', slug: 'lassi' },
  { label: 'Desserts', q: 'kulfi|jamun|chocolate', slug: 'gulab-jamun' },
];
