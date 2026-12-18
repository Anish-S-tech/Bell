/** Text the Bell MCP server gives clients: the server instructions and the ordering-rules resource. */

export const SERVER_INSTRUCTIONS = `Swiggy Bell: pre-ordered campus food on a timetable.
Students order on a "run" before its order-by time, pay their own share in the Bell app, and collect a sealed bag at a known desk and time.
- Money is in paise (₹1 = 100 paise). Times are UTC ISO strings; campuses run on IST (UTC+5:30).
- Before ordering: whats_on (or snap_to_run for a time), run_menu, then quote_order. Show the person the total.
- place_order asks the person to confirm and returns a link to pay in the Bell app. Never claim an order is paid until order_status says so.
- When a tool returns an error with nextStep, follow it rather than guessing.
- Subscribe to bell://orders/{id} or bell://runs/{id} to be told when they change.
- Staff tools only show your own college. Reports carry counts, not people's names.`;

export const ORDERING_GUIDE = `# How Bell ordering works

## Runs and lanes
A **run** is one delivery slot on a campus with a fixed **order-by** time (the cut-off), a **ready** time and a short collection window.
- **L1** canteen express shelf: canteen food, collect at the shelf.
- **L2** hostel desks: food from a kitchen within a 12-minute ride, delivered in sealed hot crates and cold boxes to a hostel desk.
- **L3** restaurant counter: pre-order, walk in, eat. Tell the kitchen "leaving now" from the app.

Typical Kaveri runs: 10:30 tea break (L1), 12:45 lunch break (L1), 8:15 PM women's hostel (L2), 10:15 PM night run (L2), 12:15 AM exam run (exam weeks).

## Paying and cancelling
- You pay only for your own food and your own fee, over UPI, **in the Bell app**. An unpaid order holds its place for 10 minutes.
- Cancel for a full refund (and used credit back) until the order-by time. After that the kitchen is cooking.
- Late kitchen or a probe reading out of range earns Bell credit automatically.

## Collecting
Each bag has a bag code (like K7Q-2M4). Only the owner collects it, or a friend with the owner's one-time delegate code (made in the app).
Bags nobody collects go on the **Last-Bite** shelf at half price after the window.

## Rule errors and what to do
| Code | Meaning | What to do |
|---|---|---|
| run_closed | The run is not taking orders | whats_on / snap_to_run for the next run |
| run_full | No places left | Use nextRun, or join the waitlist on the last run of the night |
| one_kitchen | Dishes from two kitchens | One kitchen per order (Instamart add-ons ride along on L2). Split it |
| small_basket | Items under ₹40 alone | Reach ₹40, or order in a group |
| no_freezer | Frozen dish, desk has no freezer | Pick a desk with hasFreezer |
| after_curfew | The hostel gate closes before the run arrives | Another desk or an earlier run |
| bad_pickup_point | The desk does not serve this run | Choose from run_menu's pickupPoints |
| sold_out / kitchen_closed | The dish cannot be cooked for this run | Pick another dish |
| instamart_lane | Instamart add-ons ride L2 runs only | Remove the add-on |
| poor_hold | The dish does not hold heat for a run | Pick another dish |
| canteen_category | The canteen sells that category then | Order it from the canteen (L1) |
| lane_off | The college paused this lane | Another lane |
| past_cutoff | Too late to cancel | — |
`;
