Swiggy does have official MCP servers. I'm reading the official docs for the exact tool list, login method and developer rules.

Yes, Swiggy has official MCP servers, but they don't replace what we've built. They let one person's AI assistant order on that person's own Swiggy account. Bell's core is a college batching system Swiggy doesn't offer. Below is the plain-language explanation, what Swiggy offers, and where it fits Bell.

---

## Part 1: What is an MCP? (story version)

**Imagine Swiggy is a big restaurant kitchen.**
- **The Swiggy app** is the counter where you order with your own hands.
- **An AI assistant** (Claude, ChatGPT) is a clever friend who can talk, but has never been allowed into that kitchen.
- **The MCP** is a **trained waiter Swiggy hired for AI friends.** It knows exactly what to ask the kitchen: "show menu", "add to cart", "place order", "where is my food?"

So you tell your AI friend: *"Get me a paneer roll from somewhere nearby."* The AI asks the Swiggy waiter, the waiter talks to Swiggy, and the food comes to your door. You never open the app.

**The rules the waiter follows:**
- 🔑 **You show your own ID first.** You log in with *your* Swiggy phone number and OTP. The waiter only acts for you.
- 🧾 **It only does what's on its list.** Each item on the list is called a "tool".
- 🇮🇳 **India only.**

---

## Part 2: Does Swiggy have an MCP? ✅ Yes, an official one

| Swiggy server | What it does | Address | Tools |
|---|---|---|---|
| **Food** | Restaurants, menus, cart, coupons, order, track | `mcp.swiggy.com/food` | 20 |
| **Instamart** | Groceries: search, cart, checkout, track | `mcp.swiggy.com/im` | 16 |
| **Dineout** | Find restaurants, time slots, book a table | `mcp.swiggy.com/dineout` | 11 |
| **Scenes** | A fourth server (I didn't read its tool list) | `mcp.swiggy.com/scenes` | 15 |

Swiggy runs a developer programme for it called **Swiggy Builders Club**.

### What the tools can do, in plain words
| Kind | Examples (real tool names) | Changes anything? |
|---|---|---|
| **Look** | `search_restaurants`, `search_menu`, `get_restaurant_menu`, `search_products`, `fetch_food_coupons`, `get_available_slots` | No, just reading |
| **Cart** | `update_food_cart`, `apply_food_coupon`, `flush_food_cart`, `update_cart` | Your cart only |
| **Order and pay** | `place_food_order`, `checkout`, `check_payment_status`, `confirm_order`, `book_table` | **Yes: real order, real money** |
| **Track** | `track_food_order`, `get_food_delivery_status` (ETA and status), `get_food_orders` | No, reading |
| **Address** | `get_addresses`, `create_address`, `delete_address` | Your saved addresses |

### Facts an engineer must know before touching it
| Fact | What it means for us |
|---|---|
| **Customer side only** | No tools for kitchens, restaurants, riders or desks. It is "a customer ordering", nothing more |
| **Each user logs in with their own Swiggy account** (phone + OTP, secure OAuth) | Bell can't quietly order for 40 students with one account |
| **Building and testing are free**; a test server (`mcp-staging.swiggy.com`) has fake data and places no real orders | Safe for our prototype |
| **Going live is invite-only**: apply with your app details and a demo video; it takes a couple of weeks, and 4+ weeks for platforms | Not something to switch on for a pilot tomorrow |
| **Swiggy owns the data** (DPDP Act): use it only for the user's current task; no analytics, ads or AI training without separate consent; don't store personal data longer than needed | We **can't** copy Swiggy menus or orders into Bell's reports |
| **Bulk copying of menus counts as abuse** and access can be revoked | No "download all restaurants into our database" |
| **Orders can't be cancelled** once placed (per the GitHub notes) | Bell's "cancel before the cut-off" can't sit on top of it |
| **Don't use the Swiggy app at the same time** | Sessions clash |
| ⚠️ **Swiggy's own pages disagree** | GitHub says cash on delivery only, free table bookings only, and "third-party apps not permitted yet". The newer docs describe UPI, paid bookings and a programme for apps. **Confirm with Swiggy before planning anything** |

---

## Part 3: Can the Swiggy MCP replace what we built? Mostly no

| What we built in Bell | Can Swiggy MCP replace it? | Why |
|---|---|---|
| Run timetable (order by, cook, ready, collect) | ❌ | Swiggy MCP is on-demand: order now, delivered now. No "runs" |
| **Batching** (one vehicle, one kitchen, many students, one desk) | ❌ | Each MCP order is a separate delivery to one address. **This is Bell's whole idea** |
| College email check and college code | ❌ | Swiggy login proves you have a Swiggy account, not that you're at Kaveri |
| Hostel desks, women's block, gate times | ❌ | Swiggy delivers to an address, not a warden desk |
| Kitchen run sheets, packing, hot/cold crates | ❌ | No kitchen-side tools |
| Rider pickup and desk arrival scans | ❌ | No rider or desk tools |
| Bag codes, delegate codes, Last-Bite | ❌ | Bell-only ideas |
| Cancel free until the cut-off | ❌ | MCP orders can't be cancelled |
| Ops overview, college reports | ❌ | Swiggy data can't be used for analytics without consent |
| **Our seeded menus and prices** | 🟡 Partly, for demos | Real menus can be **looked up live** for a user, not copied into our database |
| **"You save ₹X vs on-demand"** | 🟡 Partly | A user's real Swiggy delivery fee could be read from their cart, which makes the claim honest |
| **Arrival ETA** | 🟡 Only for real Swiggy orders | We have no real Swiggy orders |
| **Instamart add-ons** | 🟡 Separately | Real Instamart items, but as a separate delivery, not in Bell's bag |

**In one line:** the Swiggy MCP is a remote control for one person's Swiggy app. Bell is a new delivery model for a whole college. A remote control can't replace a new model, but it can sit beside it.

---

## Part 4: Where it does fit Bell (ranked by an MCP engineer)

| # | Use | Story | Effort | Risk |
|---|---|---|---|---|
| **1** | **Real menus in the demo** (staging, read-only) | For the pitch, Bell shows real-looking restaurants and dishes from Swiggy's test server instead of our made-up ones | Small | Low: test data, no orders |
| **2** | **Weekend outings with Dineout** (our L3 "outing" lane) | Friends plan Sunday biryani: Bell shows free slots (`get_available_slots`), and the student books in their own account (`book_table`) | Medium | Medium: needs production access; free bookings only at first |
| **3** | **"Missed the run? Order normally"** | The Night run is full or closed. Instead of a dead end, Bell offers: "Order on Swiggy now (normal fee)", done through the student's own Swiggy login | Medium | Medium: real orders, can't cancel |
| **4** | **Honest savings** | Bell reads what the same food would cost on normal Swiggy (cart, without ordering), so "you save ₹18" is real, not an estimate | Medium | Low to medium: carts only, never placed |
| **5** | **Instamart top-ups for hostellers** | "Add noodles and milk from Instamart", ordered separately in the student's own account | Medium | Medium |
| **6** | **Our own Bell MCP** ⭐ | Not Swiggy's: **Bell already has one.** `backend/src/mcp/ledger-server.ts` is a read-only reporting MCP. It could grow so a dean asks Claude "How did Kaveri's night runs do this week?", or a student asks "What's on tonight's run?" | Small to medium | Low, because we control the data |

**Professional recommendation:**
1. **Now (PoC):** do #1 (staging menus for the demo) and #6 (grow our own Bell MCP). Both are safe and both impress in a pitch.
2. **After the pilot:** apply to Swiggy Builders Club, then try #2 (Dineout outings) and #3 (fallback ordering).
3. **Never:** use one shared Swiggy account to order for a whole batch. That breaks the one-user-per-login rule and would get access revoked.

**The real long-term path:** if Swiggy adopts Bell, it would connect through Swiggy's **internal partner systems** (restaurants, riders, payments), not the public MCP. Built that way, Bell is the pitch; the MCP is a tool alongside it.

---

## Part 5: How other people use the Swiggy MCP

| Who | Example |
|---|---|
| 🙋 **Everyday users** | In Claude or ChatGPT: "Order my usual dosa", "Where's my order?", "Book a table for 4 at 8 PM" |
| 👵 **People who find apps hard** (elderly, people with poor eyesight, people who can't read) | Speak to a voice assistant in their own language; the assistant handles the screens |
| 🏢 **Office admins** | "Order lunch for my 6-person team from somewhere under ₹200 each" (each order is still on one account) |
| 🧳 **Travel and planner assistants** | A trip-planning AI books dinner via Dineout as part of an itinerary |
| 👨‍💻 **Developers** | Build agents with the Anthropic SDK, OpenAI Agents SDK, LangGraph and others, using the staging server first |
| 🏬 **Enterprises and AI platforms** | Apply for the enterprise route: multiple users, custom limits, an SLA, "Powered by Swiggy" branding |

---

## Part 6: Try it yourself in 5 steps (Claude desktop)
1. Open **Settings → Connectors → Add custom connector**.
2. Paste `https://mcp.swiggy.com/food`.
3. Sign in with **your Swiggy phone number and OTP**.
4. Ask: *"Show me paneer rolls near my saved address. Don't order anything."*
5. ⚠️ **Real account, real orders, real money, and no cancelling.** Only say "place the order" if you truly want it, and don't keep the Swiggy app open at the same time.

---

Sources:
- [What is Swiggy MCP? (Swiggy Builders Club)](https://mcp.swiggy.com/builders/docs/start/what-is-swiggy-mcp/)
- [Swiggy Builders Club docs](https://mcp.swiggy.com/builders/docs/)
- [Developer quickstart](https://mcp.swiggy.com/builders/docs/start/developer/)
- [Connect your AI client](https://mcp.swiggy.com/builders/docs/start/consumer/use-in-ai-client.md)
- [Builders Club access page](https://mcp.swiggy.com/builders)
- [Swiggy MCP server manifest (GitHub)](https://github.com/Swiggy/swiggy-mcp-server-manifest)
- [Swiggy press release](https://www.swiggy.com/corporate/press-release/swiggy-now-lets-you-order-food-dineout-and-shop-on-instamart-directly-inside-chatgpt-and-claude/)
- [MediaNama: ordering via ChatGPT isn't quite working](https://www.medianama.com/2026/01/223-ordering-chatgpt-swiggy-services-working/)
- [CIOL: Swiggy opens its platforms to AI assistants](https://www.ciol.com/news/swiggy-opens-its-platforms-to-ai-assistants-with-mcp-integration-11036058)
- [Impact: Swiggy integrates ordering into AI chat tools](https://www.impactonnet.com/more-from-impact/swiggy-integrates-food-dining-and-instamart-ordering-into-ai-chat-tools-13256.html)

I can add this to the audit doc for your team if that would help.