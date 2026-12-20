/** Text the Bell MCP server gives clients: the server instructions and the ordering-rules resource. */

export const SERVER_INSTRUCTIONS = `Swiggy Huddle: pre-ordered campus food on a timetable.
Students order on a "run" before its order-by time, pay their own share in the Swiggy app, and collect a sealed bag at a known desk and time.
- Money is in paise (₹1 = 100 paise). Times are UTC ISO strings; campuses run on IST (UTC+5:30).
- Before ordering: whats_on (or snap_to_run for a time), run_menu, then quote_order. Show the person the total.
- place_order asks the person to confirm and returns a link to pay in the Swiggy app. Never claim an order is paid until order_status says so.
- When a tool returns an error with nextStep, follow it rather than guessing.
- Subscribe to bell://orders/{id} or bell://runs/{id} to be told when they change.
- Staff tools only show your own college. Reports carry counts, not people's names.`;

export const ORDERING_GUIDE = `# How Huddle ordering works

## Runs and lanes
A **run** is one delivery slot on a campus with a fixed **order-by** time (the cut-off), a **ready** time and a short collection window.
- **L1** inside the college: the canteen and the stalls and bakery on campus. No rider; collect at that counter in your **pickup slot** (5 minutes; each slot is capped so pre-orders never jam the counter).
- **L2** hostel desks: food from a kitchen within a 12-minute ride. Each order is sealed by the restaurant and brought by a **Swiggy delivery partner** in their usual insulated bag to the hostel's security or warden desk. Night runs carry hot and ambient food only; chilled drinks come from Instamart on the same run.
- **L3** restaurant counter: pre-order, walk in, eat. Tell the kitchen "leaving now" from the app.

Typical Kaveri runs: 10:30 tea break, 12:45 lunch break and 7:30 PM evening (L1); 8:15 PM women's hostel, 8:30 PM dinner run and 10:15 PM night run (L2); 12:15 AM exam run (exam weeks).

Hostel batches: the times above are fixed. Nights when students skip the college dinner get one more (9:20 PM). When a batch is 80% full and no later one has room, another opens 25 minutes behind it. A group of eight or more can have a bike of its own, sooner, from the app; a smaller one rides with the hostel's batch.

## Paying and cancelling
- You pay only for your own food and your own fee, over UPI, **in the Swiggy app**. An unpaid order holds its place for 10 minutes.
- Cancel for a full refund (and used credit back) until the order-by time. After that the kitchen is cooking.
- A late kitchen, or food reaching the desk more than 45 minutes after it was packed, earns Huddle credit automatically.

## Collecting
Each bag has a bag code (like K7Q-2M4) and a QR on its order sticker. Nothing else is on the bag. Only the owner collects it, or a friend with the owner's one-time delegate code (made in the app).
Bags nobody collects go on the **Last-Bite** shelf at half price after the window.

## Rule errors and what to do
| Code | Meaning | What to do |
|---|---|---|
| run_closed | The run is not taking orders | whats_on / snap_to_run for the next run |
| run_full | No places left | Use nextRun, or join the waitlist on the last run of the night |
| one_kitchen | Dishes from two kitchens | One kitchen per order. On L2, Instamart items ride along, or can be ordered on their own. Split it |
| small_basket | Items under ₹40 alone | Reach ₹40, or order in a group |
| needs_cold_chain | Chilled or frozen dish on a night run | Drop it, or add a chilled drink from Instamart |
| no_freezer | Frozen dish, pickup point has no freezer | Pick a pickup point with hasFreezer |
| slot_full / bad_slot | That canteen pickup slot is full or unknown | Another slot from run_menu slots, or leave slot_at out |
| student_rewards_required | College limits Huddle to Swiggy Student Rewards members | Verify your student ID in Swiggy |
| after_curfew | The hostel gate closes before the run arrives | Another desk or an earlier run |
| bad_pickup_point | The desk does not serve this run | Choose from run_menu's pickupPoints |
| sold_out / kitchen_closed | The dish cannot be cooked for this run | Pick another dish |
| instamart_lane | Instamart add-ons ride L2 runs only | Remove the add-on |
| poor_hold | The dish does not hold heat for a run | Pick another dish |
| canteen_category | The canteen sells that category then | Order it from the canteen (L1) |
| lane_off | The college paused this lane | Another lane |
| past_cutoff | Too late to cancel | — |
`;
