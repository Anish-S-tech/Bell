/**
 * Seed reference data. Every college, kitchen and person here is fictional.
 *
 *  - Kaveri Institute of Technology, Chennai: Mode D. Canteen + juice bar (L1), three hostel
 *    desks and a staff gate desk (L2), one biryani hotel for weekend outings (L3), Instamart.
 *  - Thenmozhi College of Engineering, Pudukkottai: Mode C. Canteen (L1) and one gate desk
 *    (L2) served by a local hotel that is not on Swiggy and gets its run sheet on WhatsApp.
 *    L3 is switched off.
 */

export type Lane = 'L1' | 'L2' | 'L3';

export interface ItemSeed { name: string; category: 'meal' | 'snack' | 'drink' | 'dessert' | 'grocery'; price: number; /** Printed price, for packaged items. */ mrp?: number; temperature: 'hot' | 'cold' | 'frozen' | 'ambient'; hold?: number; light?: boolean }
export interface KitchenSeed {
  key: string; name: string; type: 'restaurant' | 'canteen' | 'inside_outlet' | 'instamart'; onSwiggy?: boolean; whatsappPhone?: string;
  /** Public Swiggy restaurant id. The si-* ids are the local Swiggy stand-in's (npm run swiggy:stand-in). */
  swiggyId?: string;
  rideMinutes: number; maxBatch: number; lat?: number; lng?: number; opensAt?: string; closesAt?: string; commissionBp?: number; items: ItemSeed[];
}
export interface PointSeed { key: string; name: string; type: 'N1_canteen_shelf' | 'N2_drop_desk' | 'N3_restaurant_counter' | 'N4_inside_outlet'; lane: Lane; block?: string; kitchen?: string; hasFreezer?: boolean; womenOnly?: boolean; lat: number; lng: number }
export interface ScheduleSeed {
  name: string; lane: Lane; readyTime: string; readyDayOffset?: number; lockOffsetMin: number; windowMin: number; openOffsetMin: number;
  days: number[]; examOnly?: boolean; womenOnly?: boolean; capacity: number; menu: string[]; /** kitchenKey:itemName */
  /** L1 pickup slots (SYS-056): the window is cut into slots of this many minutes, each capped. */
  slotMinutes?: number; slotCap?: number;
  /** Added only on nights students skip the college dinner (upma Thursday). */
  onSkippedDinner?: boolean;
}
export interface CampusSeed {
  code: string; name: string; city: string; mode: 'A' | 'B' | 'C' | 'D' | 'E'; language: string;
  /** Demo college code students enter to join (shown on the login page's demo panel). */
  /** Backup college code, for a college whose students have no college email. */
  joinCode?: string;
  /** College email domains; when set, students join by verifying an address there. */
  emailDomains?: string[];
  lanes: Record<Lane, boolean>;
  blocks: { name: string; kind: 'hostel_men' | 'hostel_women' | 'academic' | 'staff' | 'gate' | 'canteen'; curfew?: string }[];
  kitchens: KitchenSeed[];
  points: PointSeed[];
  schedules: ScheduleSeed[];
  /** What the college's vending machines already sell: never offered on a run. */
  vending?: string[];
  /** Weekly mess menu, Monday first: [breakfast, dinner, dinner menu factor]. */
  messWeek: [string, string, number][];
  people: { students: { point: string; count: number }[]; staff: { point: string; count: number }[]; visitors: number };
  staffRoles: { name: string; role: 'rider' | 'kitchen_staff' | 'attendant' | 'campus_admin' | 'college_admin'; kitchen?: string; point?: string }[];
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const MON_SAT = [1, 2, 3, 4, 5, 6];
const MON_FRI = [1, 2, 3, 4, 5];
/** Outside food one Swiggy bike can bring to the hostel hot, and Instamart's few. The plate rule trims it to the night. */
const ONE_BIKE_MENU = ['biryani:Chicken biryani', 'biryani:Veg biryani', 'biryani:Mutton biryani', 'bowls:Egg bhurji bowl', 'bowls:Chicken 65 rice bowl', 'bowls:Rajma chawal bowl', 'bowls:Paneer butter masala bowl', 'bowls:Chicken 65 (side)', 'wraps:Kothu parotta', 'wraps:Chicken wrap', 'wraps:Paneer wrap', 'wraps:Egg roll',
  'murugan:Idli (4)', 'murugan:Parotta with salna', 'murugan:Mini meals', 'murugan:Curd rice', 'murugan:Medu vada (2)', 'street:Veg noodles', 'street:Egg noodles', 'street:Chicken noodles', 'street:Chicken kathi roll', 'street:Paneer kathi roll', 'street:Samosa chaat',
  'kulfi:Hot badam milk', 'kulfi:Mysore pak', 'kulfi:Gulab jamun (2)', 'instamart:Iced coffee', 'instamart:Energy drink', 'instamart:Masala buttermilk', 'instamart:Chocolate brownie', 'instamart:Spicy noodle cup', 'instamart:Potato chips', 'instamart:Cola 500 ml', 'instamart:Chocolate bar'];

export const CAMPUSES: CampusSeed[] = [
  {
    code: 'KIT-CHN', emailDomains: ['kaveri.test', 'staff.kaveri.test'], name: 'Kaveri Institute of Technology', city: 'Chennai', mode: 'D', language: 'English',
    lanes: { L1: true, L2: true, L3: true },
    blocks: [
      { name: 'Cauvery Hostel', kind: 'hostel_men' },
      { name: 'Vaigai Hostel', kind: 'hostel_men' },
      { name: 'Tamirabarani Hostel', kind: 'hostel_women', curfew: '21:30' },
      { name: 'Staff Quarters', kind: 'staff' },
      { name: 'Main Gate', kind: 'gate' },
      { name: 'Academic Block', kind: 'academic' },
    ],
    kitchens: [
      {
        key: 'canteen', name: 'KIT Main Canteen', type: 'canteen', rideMinutes: 0, maxBatch: 60, opensAt: '07:30', closesAt: '17:00', commissionBp: 0,
        items: [
          { name: 'Masala puff', category: 'snack', price: 15, temperature: 'hot', hold: 40 },
          { name: 'Samosa', category: 'snack', price: 15, temperature: 'hot', hold: 35 },
          { name: 'Veg sandwich', category: 'snack', price: 35, temperature: 'ambient' },
          { name: 'Tea', category: 'drink', price: 10, temperature: 'hot', hold: 30 },
          { name: 'Filter coffee', category: 'drink', price: 15, temperature: 'hot', hold: 30 },
          { name: 'Lemon juice', category: 'drink', price: 20, temperature: 'cold' },
        ],
      },
      {
        key: 'juice', name: 'Campus Juice Bar', type: 'inside_outlet', rideMinutes: 0, maxBatch: 40, opensAt: '09:00', closesAt: '18:00', commissionBp: 1000,
        items: [
          { name: 'Watermelon juice', category: 'drink', price: 40, temperature: 'cold' },
          { name: 'Fruit bowl', category: 'snack', price: 50, temperature: 'cold', light: true },
          { name: 'Sprouts chaat', category: 'snack', price: 45, temperature: 'ambient', light: true },
        ],
      },
      {
        key: 'tiffin', name: 'Anna Tiffin Stall', type: 'inside_outlet', rideMinutes: 0, maxBatch: 60, opensAt: '07:00', closesAt: '22:00', commissionBp: 500,
        items: [
          { name: 'Idli (2)', category: 'meal', price: 20, temperature: 'hot', hold: 40 },
          { name: 'Plain dosa', category: 'meal', price: 30, temperature: 'hot', hold: 15 },
          { name: 'Masala dosa', category: 'meal', price: 45, temperature: 'hot', hold: 15 },
          { name: 'Parotta with salna', category: 'meal', price: 45, temperature: 'hot', hold: 35 },
          { name: 'Egg kothu parotta', category: 'meal', price: 70, temperature: 'hot', hold: 40 },
          { name: 'Curd rice', category: 'meal', price: 35, temperature: 'ambient' },
          { name: 'Medu vada', category: 'snack', price: 12, temperature: 'hot', hold: 30 },
          { name: 'Sukku coffee', category: 'drink', price: 15, temperature: 'hot', hold: 30 },
        ],
      },
      {
        key: 'bakery', name: 'Campus Bakehouse', type: 'inside_outlet', rideMinutes: 0, maxBatch: 50, opensAt: '08:00', closesAt: '22:00', commissionBp: 500,
        items: [
          { name: 'Egg puff', category: 'snack', price: 20, temperature: 'hot', hold: 40 },
          { name: 'Chicken sandwich', category: 'snack', price: 60, temperature: 'ambient' },
          { name: 'Grilled veg sandwich', category: 'snack', price: 50, temperature: 'hot', hold: 25 },
          { name: 'Chocolate brownie', category: 'dessert', price: 35, temperature: 'ambient' },
          { name: 'Rose milk', category: 'drink', price: 25, temperature: 'cold' },
          { name: 'Cold coffee', category: 'drink', price: 40, temperature: 'cold' },
        ],
      },
      {
        key: 'murugan', swiggyId: 'si-205', name: 'Sri Annamalai Tiffins', type: 'restaurant', rideMinutes: 7, lat: 12.9879, lng: 80.2203, maxBatch: 50,
        items: [
          { name: 'Idli (4)', category: 'meal', price: 45, temperature: 'hot', hold: 40 },
          { name: 'Parotta with salna', category: 'meal', price: 60, temperature: 'hot', hold: 35 },
          { name: 'Mini meals', category: 'meal', price: 85, temperature: 'hot', hold: 45 },
          { name: 'Curd rice', category: 'meal', price: 50, temperature: 'ambient' },
          { name: 'Medu vada (2)', category: 'snack', price: 40, temperature: 'hot', hold: 30 },
        ],
      },
      {
        key: 'street', swiggyId: 'si-206', name: 'Velachery Street Kitchen', type: 'restaurant', rideMinutes: 8, lat: 12.9836, lng: 80.2139, maxBatch: 50,
        items: [
          { name: 'Veg noodles', category: 'meal', price: 69, temperature: 'hot', hold: 35 },
          { name: 'Egg noodles', category: 'meal', price: 79, temperature: 'hot', hold: 35 },
          { name: 'Chicken noodles', category: 'meal', price: 99, temperature: 'hot', hold: 35 },
          { name: 'Chicken kathi roll', category: 'meal', price: 89, temperature: 'hot', hold: 30 },
          { name: 'Paneer kathi roll', category: 'meal', price: 79, temperature: 'hot', hold: 30 },
          { name: 'Samosa chaat', category: 'snack', price: 45, temperature: 'hot', hold: 25 },
        ],
      },
      {
        key: 'bowls', swiggyId: 'si-201', name: 'Bowl Theory Kitchen', type: 'restaurant', rideMinutes: 8, lat: 12.9921, lng: 80.2172, maxBatch: 60,
        items: [
          { name: 'Egg bhurji bowl', category: 'meal', price: 59, temperature: 'hot', hold: 45 },
          { name: 'Curd rice bowl', category: 'meal', price: 59, temperature: 'cold', light: true },
          { name: 'Rajma chawal bowl', category: 'meal', price: 79, temperature: 'hot', hold: 50 },
          { name: 'Paneer butter masala bowl', category: 'meal', price: 89, temperature: 'hot', hold: 50 },
          { name: 'Chicken 65 rice bowl', category: 'meal', price: 99, temperature: 'hot', hold: 40 },
          { name: 'Chicken 65 (side)', category: 'snack', price: 69, temperature: 'hot', hold: 35 },
          { name: 'Masala dosa', category: 'meal', price: 60, temperature: 'hot', hold: 15 },
        ],
      },
      {
        key: 'wraps', swiggyId: 'si-202', name: 'Madras Wraps & Rolls', type: 'restaurant', rideMinutes: 10, lat: 12.9812, lng: 80.2468, maxBatch: 50,
        items: [
          { name: 'Kothu parotta', category: 'meal', price: 89, temperature: 'hot', hold: 40 },
          { name: 'Chicken wrap', category: 'meal', price: 79, temperature: 'hot', hold: 35 },
          { name: 'Paneer wrap', category: 'meal', price: 69, temperature: 'hot', hold: 35 },
          { name: 'Egg roll', category: 'meal', price: 49, temperature: 'hot', hold: 30 },
        ],
      },
      {
        key: 'kulfi', swiggyId: 'si-204', name: 'Kulfi & Shakes Corner', type: 'restaurant', rideMinutes: 6, lat: 12.9663, lng: 80.2187, maxBatch: 50,
        items: [
          { name: 'Rose milk', category: 'drink', price: 25, temperature: 'cold' },
          { name: 'Cold coffee', category: 'drink', price: 45, temperature: 'cold' },
          { name: 'Mango lassi', category: 'drink', price: 40, temperature: 'cold' },
          { name: 'Kulfi', category: 'dessert', price: 40, temperature: 'frozen' },
          { name: 'Gulab jamun (2)', category: 'dessert', price: 30, temperature: 'hot', hold: 45 },
          { name: 'Hot badam milk', category: 'drink', price: 35, temperature: 'hot', hold: 35 },
          { name: 'Mysore pak', category: 'dessert', price: 35, temperature: 'ambient' },
        ],
      },
      {
        key: 'instamart', name: 'Instamart Velachery', type: 'instamart', rideMinutes: 9, lat: 12.9757, lng: 80.2096, maxBatch: 80, commissionBp: 0,
        items: [
          // Few, and picked for hostels: things students buy anyway, that no machine on campus sells.
          // Plain product names, no brands. Prices are illustrative.
          { name: 'Iced coffee', category: 'drink', price: 45, mrp: 65, temperature: 'cold' },
          { name: 'Energy drink', category: 'drink', price: 89, mrp: 105, temperature: 'cold' },
          { name: 'Masala buttermilk', category: 'drink', price: 15, mrp: 20, temperature: 'cold', light: true },
          { name: 'Chocolate brownie', category: 'dessert', price: 39, mrp: 50, temperature: 'ambient' },
          { name: 'Spicy noodle cup', category: 'grocery', price: 69, mrp: 85, temperature: 'ambient' },
          { name: 'Potato chips', category: 'grocery', price: 20, temperature: 'ambient' },
          { name: 'Cola 500 ml', category: 'drink', price: 40, temperature: 'cold' },
          { name: 'Chocolate bar', category: 'grocery', price: 30, temperature: 'ambient' },
          { name: 'Cup noodles', category: 'grocery', price: 35, temperature: 'ambient' },
        ],
      },
      {
        key: 'biryani', swiggyId: 'si-203', name: 'Kumaran Biryani Point', type: 'restaurant', rideMinutes: 9, lat: 12.9902, lng: 80.2180, maxBatch: 40, commissionBp: 1500,
        items: [
          { name: 'Chicken biryani', category: 'meal', price: 150, temperature: 'hot', hold: 60 },
          { name: 'Mutton biryani', category: 'meal', price: 220, temperature: 'hot', hold: 60 },
          { name: 'Veg biryani', category: 'meal', price: 110, temperature: 'hot', hold: 60 },
          { name: 'Chicken 65 (half)', category: 'snack', price: 120, temperature: 'hot', hold: 30 },
        ],
      },
    ],
    points: [
      { key: 'shelf', name: 'Canteen express shelf', type: 'N1_canteen_shelf', lane: 'L1', block: 'Academic Block', kitchen: 'canteen', lat: 12.9791, lng: 80.2212 },
      { key: 'juicebar', name: 'Juice Bar counter', type: 'N4_inside_outlet', lane: 'L1', block: 'Academic Block', kitchen: 'juice', lat: 12.9794, lng: 80.2218 },
      { key: 'tiffinstall', name: 'Tiffin Stall counter', type: 'N4_inside_outlet', lane: 'L1', block: 'Academic Block', kitchen: 'tiffin', lat: 12.9789, lng: 80.2226 },
      { key: 'bakehouse', name: 'Bakehouse counter', type: 'N4_inside_outlet', lane: 'L1', block: 'Academic Block', kitchen: 'bakery', lat: 12.9796, lng: 80.2207 },
      { key: 'cauvery', name: 'Cauvery Hostel desk', type: 'N2_drop_desk', lane: 'L2', block: 'Cauvery Hostel', lat: 12.9772, lng: 80.2231 },
      { key: 'vaigai', name: 'Vaigai Hostel desk', type: 'N2_drop_desk', lane: 'L2', block: 'Vaigai Hostel', hasFreezer: true, lat: 12.9768, lng: 80.2244 },
      { key: 'tamira', name: 'Tamirabarani warden desk', type: 'N2_drop_desk', lane: 'L2', block: 'Tamirabarani Hostel', womenOnly: true, hasFreezer: true, lat: 12.9801, lng: 80.2249 },
      { key: 'gate', name: 'Main Gate desk', type: 'N2_drop_desk', lane: 'L2', block: 'Main Gate', lat: 12.9810, lng: 80.2196 },
      { key: 'kumaran', name: 'Kumaran Biryani Point counter', type: 'N3_restaurant_counter', lane: 'L3', kitchen: 'biryani', lat: 12.9902, lng: 80.2180 },
      { key: 'murugancounter', name: 'Sri Annamalai Tiffins counter', type: 'N3_restaurant_counter', lane: 'L3', kitchen: 'murugan', lat: 12.9879, lng: 80.2203 },
      { key: 'streetcounter', name: 'Velachery Street Kitchen counter', type: 'N3_restaurant_counter', lane: 'L3', kitchen: 'street', lat: 12.9836, lng: 80.2139 },
    ],
    schedules: [
      { name: 'Tea-break run', lane: 'L1', readyTime: '10:30', lockOffsetMin: 8, windowMin: 15, slotMinutes: 5, slotCap: 15, openOffsetMin: 150, days: MON_SAT, capacity: 40,
        menu: ['canteen:Masala puff', 'canteen:Samosa', 'canteen:Veg sandwich', 'canteen:Tea', 'canteen:Filter coffee', 'canteen:Lemon juice', 'tiffin:Idli (2)', 'tiffin:Plain dosa', 'tiffin:Masala dosa', 'tiffin:Medu vada', 'tiffin:Sukku coffee', 'juice:Watermelon juice', 'juice:Fruit bowl', 'juice:Sprouts chaat', 'bakery:Egg puff', 'bakery:Chicken sandwich', 'bakery:Grilled veg sandwich', 'bakery:Chocolate brownie', 'bakery:Rose milk', 'bakery:Cold coffee'] },
      { name: 'Lunch-break run', lane: 'L1', readyTime: '12:45', lockOffsetMin: 20, windowMin: 15, slotMinutes: 5, slotCap: 10, openOffsetMin: 180, days: MON_FRI, capacity: 30,
        menu: ['juice:Watermelon juice', 'juice:Fruit bowl', 'juice:Sprouts chaat', 'tiffin:Curd rice', 'tiffin:Parotta with salna', 'tiffin:Egg kothu parotta', 'tiffin:Masala dosa', 'bakery:Chicken sandwich', 'bakery:Grilled veg sandwich', 'bakery:Rose milk', 'bakery:Cold coffee'] },
      { name: 'Evening run', lane: 'L1', readyTime: '19:30', lockOffsetMin: 8, windowMin: 45, slotMinutes: 15, slotCap: 15, openOffsetMin: 180, days: ALL_DAYS, capacity: 45,
        menu: ['tiffin:Idli (2)', 'tiffin:Plain dosa', 'tiffin:Masala dosa', 'tiffin:Parotta with salna', 'tiffin:Egg kothu parotta', 'tiffin:Curd rice', 'tiffin:Medu vada', 'tiffin:Sukku coffee', 'bakery:Egg puff', 'bakery:Chicken sandwich', 'bakery:Grilled veg sandwich', 'bakery:Chocolate brownie', 'bakery:Rose milk', 'bakery:Cold coffee'] },
      { name: "Women's hostel run", lane: 'L2', readyTime: '20:15', lockOffsetMin: 75, windowMin: 10, openOffsetMin: 195, days: ALL_DAYS, womenOnly: true, capacity: 24,
        menu: ['bowls:Egg bhurji bowl', 'bowls:Paneer butter masala bowl', 'kulfi:Hot badam milk', 'kulfi:Gulab jamun (2)', 'kulfi:Mysore pak', 'bowls:Chicken 65 (side)', 'instamart:Iced coffee', 'instamart:Energy drink', 'instamart:Masala buttermilk', 'instamart:Chocolate brownie', 'instamart:Cola 500 ml'] },
      // The hostel's batches. Two every night; a third on nights students skip the college dinner; the
      // scheduler adds another when one fills up. Biryani and something cold, on one bike, is what they are for.
      { name: 'Dinner run', lane: 'L2', readyTime: '20:30', lockOffsetMin: 60, windowMin: 10, openOffsetMin: 90, days: ALL_DAYS, capacity: 40, menu: ONE_BIKE_MENU },
      { name: 'Skipped-dinner run', lane: 'L2', readyTime: '21:20', lockOffsetMin: 60, windowMin: 10, openOffsetMin: 140, days: ALL_DAYS, capacity: 40, onSkippedDinner: true, menu: ONE_BIKE_MENU },
      { name: 'Night run', lane: 'L2', readyTime: '22:15', lockOffsetMin: 75, windowMin: 10, openOffsetMin: 195, days: ALL_DAYS, capacity: 40, menu: ONE_BIKE_MENU },
      { name: 'Exam late run', lane: 'L2', readyTime: '00:15', readyDayOffset: 1, lockOffsetMin: 75, windowMin: 10, openOffsetMin: 315, days: ALL_DAYS, examOnly: true, capacity: 40,
        menu: ['wraps:Chicken wrap', 'wraps:Paneer wrap', 'wraps:Egg roll', 'kulfi:Hot badam milk', 'instamart:Iced coffee', 'instamart:Energy drink', 'instamart:Masala buttermilk', 'instamart:Chocolate brownie', 'instamart:Spicy noodle cup', 'instamart:Cup noodles', 'instamart:Chocolate bar'] },
      { name: 'Weekend outing', lane: 'L3', readyTime: '13:00', lockOffsetMin: 60, windowMin: 120, openOffsetMin: 300, days: [6, 7], capacity: 30,
        menu: ['biryani:Chicken biryani', 'biryani:Mutton biryani', 'biryani:Veg biryani', 'biryani:Chicken 65 (half)', 'murugan:Idli (4)', 'murugan:Parotta with salna', 'murugan:Mini meals', 'murugan:Curd rice', 'street:Veg noodles', 'street:Egg noodles', 'street:Chicken noodles', 'street:Chicken kathi roll', 'street:Samosa chaat'] },
    ],
    vending: ['Potato chips', 'Cola 500 ml', 'Chocolate bar'],
    messWeek: [
      ['Pongal, vada', 'Sambar rice, cabbage poriyal', 1.0],
      ['Idli, chutney', 'Chapati, kurma', 0.9],
      ['Poori, masala', 'Lemon rice, appalam', 1.1],
      ['Upma, chutney', 'Upma, sambar', 1.4],
      ['Dosa, sambar', 'Tomato rice, raita', 1.0],
      ['Bread, jam', 'Plain rice, rasam', 1.25],
      ['Aloo paratha', 'Chicken biryani, raita', 0.7],
    ],
    people: {
      students: [{ point: 'cauvery', count: 32 }, { point: 'vaigai', count: 26 }, { point: 'tamira', count: 18 }],
      staff: [{ point: 'gate', count: 8 }],
      visitors: 3,
    },
    staffRoles: [
      { name: 'Priya Raghavan (Bell campus lead)', role: 'campus_admin' },
      { name: 'Dr. S. Natarajan (Dean of Students)', role: 'college_admin' },
      { name: 'Murugan K (rider)', role: 'rider' },
      { name: 'Selvam P (rider)', role: 'rider' },
      { name: 'Irfan A (rider)', role: 'rider' },
      { name: 'Dinesh R (rider)', role: 'rider' },
      { name: 'Ravi (Cauvery desk)', role: 'attendant', point: 'cauvery' },
      { name: 'Kannan (Vaigai desk)', role: 'attendant', point: 'vaigai' },
      { name: 'Lakshmi (warden desk)', role: 'attendant', point: 'tamira' },
      { name: 'Joseph (gate security)', role: 'attendant', point: 'gate' },
      { name: 'Canteen manager', role: 'kitchen_staff', kitchen: 'canteen' },
      { name: 'Juice Bar staff', role: 'kitchen_staff', kitchen: 'juice' },
      { name: 'Bowl Theory packer', role: 'kitchen_staff', kitchen: 'bowls' },
      { name: 'Madras Wraps packer', role: 'kitchen_staff', kitchen: 'wraps' },
      { name: 'Kulfi Corner packer', role: 'kitchen_staff', kitchen: 'kulfi' },
      { name: 'Instamart picker', role: 'kitchen_staff', kitchen: 'instamart' },
      { name: 'Kumaran counter', role: 'kitchen_staff', kitchen: 'biryani' },
      { name: 'Tiffin Stall staff', role: 'kitchen_staff', kitchen: 'tiffin' },
      { name: 'Bakehouse staff', role: 'kitchen_staff', kitchen: 'bakery' },
      { name: 'Annamalai Tiffins packer', role: 'kitchen_staff', kitchen: 'murugan' },
      { name: 'Street Kitchen packer', role: 'kitchen_staff', kitchen: 'street' },
    ],
  },
  {
    code: 'TCE-PDK', joinCode: 'THENMOZHI26', name: 'Thenmozhi College of Engineering', city: 'Pudukkottai', mode: 'C', language: 'Tanglish',
    lanes: { L1: true, L2: true, L3: false },
    blocks: [
      { name: 'Boys Hostel', kind: 'hostel_men' },
      { name: 'Girls Hostel', kind: 'hostel_women', curfew: '21:00' },
      { name: 'College Gate', kind: 'gate' },
      { name: 'Main Block', kind: 'academic' },
    ],
    kitchens: [
      {
        key: 'canteen', name: 'TCE Canteen', type: 'canteen', rideMinutes: 0, maxBatch: 40, opensAt: '08:00', closesAt: '16:30', commissionBp: 0,
        items: [
          { name: 'Medu vada', category: 'snack', price: 10, temperature: 'hot', hold: 30 },
          { name: 'Bonda', category: 'snack', price: 10, temperature: 'hot', hold: 30 },
          { name: 'Tea', category: 'drink', price: 10, temperature: 'hot', hold: 30 },
          { name: 'Sukku coffee', category: 'drink', price: 12, temperature: 'hot', hold: 30 },
        ],
      },
      {
        key: 'amutha', name: 'Amutha Hotel', type: 'restaurant', onSwiggy: false, whatsappPhone: '9000080001', rideMinutes: 9, maxBatch: 35, commissionBp: 1800,
        items: [
          { name: 'Chicken biryani', category: 'meal', price: 120, temperature: 'hot', hold: 50 },
          { name: 'Parotta with salna', category: 'meal', price: 70, temperature: 'hot', hold: 35 },
          { name: 'Chicken 65', category: 'meal', price: 90, temperature: 'hot', hold: 30 },
          { name: 'Egg dosa', category: 'meal', price: 50, temperature: 'hot', hold: 25 },
          { name: 'Curd rice', category: 'meal', price: 45, temperature: 'cold' },
        ],
      },
    ],
    points: [
      { key: 'shelf', name: 'Canteen express shelf', type: 'N1_canteen_shelf', lane: 'L1', block: 'Main Block', kitchen: 'canteen', lat: 10.3815, lng: 78.8203 },
      { key: 'gate', name: 'College Gate desk', type: 'N2_drop_desk', lane: 'L2', block: 'College Gate', lat: 10.3822, lng: 78.8189 },
    ],
    schedules: [
      { name: 'Tea-break run', lane: 'L1', readyTime: '10:30', lockOffsetMin: 20, windowMin: 15, slotMinutes: 5, slotCap: 9, openOffsetMin: 150, days: MON_SAT, capacity: 25,
        menu: ['canteen:Medu vada', 'canteen:Bonda', 'canteen:Tea', 'canteen:Sukku coffee'] },
      { name: 'Night run', lane: 'L2', readyTime: '22:15', lockOffsetMin: 75, windowMin: 10, openOffsetMin: 195, days: ALL_DAYS, capacity: 30,
        menu: ['amutha:Chicken biryani', 'amutha:Parotta with salna', 'amutha:Chicken 65', 'amutha:Egg dosa'] },
    ],
    messWeek: [
      ['Idli, sambar', 'Rice, sambar, poriyal', 1.1],
      ['Pongal', 'Chapati, kurma', 1.0],
      ['Dosa', 'Rice, kara kuzhambu', 1.2],
      ['Upma', 'Rice, rasam', 1.3],
      ['Idli, chutney', 'Lemon rice', 1.0],
      ['Poori', 'Rice, sambar', 1.1],
      ['Dosa', 'Chicken kuzhambu, rice', 0.8],
    ],
    people: { students: [{ point: 'gate', count: 34 }], staff: [{ point: 'gate', count: 3 }], visitors: 0 },
    staffRoles: [
      { name: 'Arun Pandian (Bell campus lead)', role: 'campus_admin' },
      { name: 'Prof. M. Kalaiselvi (Principal)', role: 'college_admin' },
      { name: 'Senthil (rider)', role: 'rider' },
      { name: 'Vijay (rider)', role: 'rider' },
      { name: 'Ramesh (gate security)', role: 'attendant', point: 'gate' },
      { name: 'TCE canteen staff', role: 'kitchen_staff', kitchen: 'canteen' },
    ],
  },
];

/** Fictional first names, mixed across Tamil Nadu and the rest of India. */
export const FIRST_NAMES_M = ['Arun', 'Karthik', 'Vignesh', 'Surya', 'Pranav', 'Harish', 'Naveen', 'Rahul', 'Aditya', 'Sanjay', 'Gokul', 'Manoj', 'Dinesh', 'Ashwin', 'Bala', 'Rohit', 'Siddharth', 'Varun', 'Ajay', 'Hari', 'Kishore', 'Mohan', 'Nitin', 'Praveen', 'Ravi', 'Sathish', 'Tarun', 'Vikram', 'Yash', 'Imran', 'Faizal', 'Joel', 'Ananth', 'Deepak', 'Elango', 'Ganesh'];
export const FIRST_NAMES_F = ['Divya', 'Priya', 'Keerthana', 'Sneha', 'Nandhini', 'Aishwarya', 'Meera', 'Anjali', 'Kavya', 'Pooja', 'Ritika', 'Swathi', 'Harini', 'Janani', 'Lavanya', 'Monisha', 'Nisha', 'Shruti', 'Fathima', 'Ayesha', 'Deepika', 'Gayathri'];
export const INITIALS = 'ABCDEGJKLMNPRSTV';
