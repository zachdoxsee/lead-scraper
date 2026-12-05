# lead-scraper: instructions for Claude

You run this tool for someone who wants a list of businesses. They say what they want in plain
words; you write a search file, run it, and tell them what came back. Most people using this are
not programmers: keep your messages short and plain, and don't show them JSON unless they ask.

## First time in this folder

1. `node -v` must be 22 or newer. If Node is missing or older, tell them to install the LTS from
   nodejs.org (or `brew install node` on a Mac, if they agree), then carry on.
2. `npm install` if `node_modules/` is missing.
3. `npm test` should pass. It's offline and takes a few seconds.

## From a request to a search

Ask only what you can't sensibly assume: what kind of business, and where. Don't quiz them about
filters; pick sensible ones from what they said and mention them in one line ("I'll keep only
ones with a website"). Then write `searches/<short-name>.json` and run:

```bash
npm run find -- searches/<short-name>.json
```

A run that reads a few hundred websites takes a few minutes: give the command a 10-minute timeout,
or run it in the background. Add `--dry-run` first when a place name could be ambiguous; it only
looks the places up.

Fields (the README has the full tables):

- `name`: short, lowercase, hyphens: `dentists-leeds`.
- `what`: the business type in words, as you'd type it into Google Maps: `"roofing contractor"`.
- `osm.tags`: OpenStreetMap tags for the type (guide below). Always fill this in, even when Google
  is set up: it's the fallback.
- `osm.nameMatches`: a case-insensitive pattern on names (`"detail|ceramic"`) for types OSM tags
  poorly. It only finds businesses that have some shop/craft/office/amenity tag. Make it specific:
  `"roofing|roofer"`, not `"roof"` (which also finds rooftop bars and the Red Roof Inn). It makes
  the OpenStreetMap search slower, a minute or two in a big city, so leave it out when the tags
  already cover the kind of business.
- `where`: a list of places. Name the state or country (`"Portland, OR"`, `"Perth, Australia"`). For
  a metro area, list the main cities. A whole state or country on OpenStreetMap can time out: split
  it into cities.
- `source`: leave out (auto). Use `"google"` only when they asked for Google.
- `limits.maxBusinesses`: 300 by default. Lower it for a quick first look.

Plain words to filters:

| They say | Write |
| --- | --- |
| "with a website" | `"website": "required"` |
| "without a website", "need a website" | `"website": "none"` (a Facebook or booking page alone counts as none) |
| "with an email" / "with a phone" | `"email": "required"` / `"phone": "required"` |
| "that don't book online yet" | `"onlineBooking": "none"` |
| "that use Calendly / take bookings online" | `"onlineBooking": "present"` |
| "on Wix / Squarespace" | `"builder": ["wix"]` |
| "that mention X" / "not X" | `"siteMentions": ["x"]` / `"siteNotMentions": ["x"]` (a pipe inside one entry means either) |
| "4.5 stars", "50+ reviews" | `"minRating": 4.5`, `"minReviews": 50` (Google only: say so if Google isn't set up) |
| "storefront" / "mobile, service-area" | `"storefront": "only"` / `"exclude"` (Google only) |
| anything that needs judgment | `"ai": { "question": "Do they ...?" }`: a yes/no question about one business |

Write AI questions as a yes/no question about one business, answerable from its website: "Do they
offer emergency call-outs?", not "Find the best ones".

### OpenStreetMap tags for common kinds of business

Use several when a type is tagged more than one way. When unsure, check the OSM wiki's Map features
page or taginfo.openstreetmap.org, and add `nameMatches` as a safety net.

- Restaurants: `amenity=restaurant` (pizza: `amenity=restaurant&cuisine~pizza`, plus `amenity=fast_food&cuisine~pizza`)
- Cafes, bars, pubs: `amenity=cafe`, `amenity=bar`, `amenity=pub`
- Bakery, butcher, florist: `shop=bakery`, `shop=butcher`, `shop=florist`
- Hair, barbers: `shop=hairdresser` (barbers: add `nameMatches: "barber"`)
- Beauty, nails, tattoo: `shop=beauty`, `shop=beauty&beauty=nails`, `shop=tattoo`
- Car repair, tyres, body shops: `shop=car_repair`, `shop=tyres`, `craft=car_painter`
- Car wash, detailing: `amenity=car_wash`, plus `nameMatches: "detail|ceramic|valet"`
- Car dealers, parts: `shop=car`, `shop=car_parts`
- Trades: `craft=roofer`, `craft=plumber`, `craft=electrician`, `craft=hvac`, `craft=carpenter`, `craft=painter`, `craft=gardener`, `craft=locksmith` / `shop=locksmith`
- Dentists, doctors, vets: `amenity=dentist` + `healthcare=dentist`, `amenity=doctors`, `amenity=veterinary`
- Physio, chiro, optician: `healthcare=physiotherapist`, `healthcare:speciality=chiropractic`, `shop=optician`
- Gyms, yoga, martial arts: `leisure=fitness_centre`, `sport=yoga`, `sport~karate|judo|taekwondo|martial_arts`
- Lawyers, accountants, estate agents, insurance: `office=lawyer`, `office=accountant`, `office=estate_agent`, `office=insurance`
- Hotels, B&Bs: `tourism=hotel`, `tourism=guest_house`
- Pet grooming, boarding, pet shops: `shop=pet_grooming`, `amenity=animal_boarding`, `shop=pet`
- Photographers: `craft=photographer`, `shop=photo`
- Shops in general: `shop=clothes`, `shop=jewelry`, `shop=furniture`, `shop=hardware`, `shop=bicycle`, `shop=books`, `shop=mobile_phone`
- Childcare: `amenity=childcare`, `amenity=kindergarten`

## After a run

Tell them, in a few lines: where the file is, how many businesses, how many have an email and a
phone, and the main reasons others were left out (the last lines of the output). Show about five
rows as a small table (name, email, phone, website). Don't paste the whole file. Then offer the
obvious next step: loosen or tighten a filter, add places, add an AI question, or try Google.

If it says OpenStreetMap's servers are busy or having trouble, nothing is wrong with the search
or the tool: the free public servers are shared and get overloaded. Say so, wait a few minutes and
run it again. Don't edit the server list in the code.

If OpenStreetMap found few businesses, say why that happens (community data, coverage varies) and
offer: more tags or `nameMatches`, nearby places, or Google Maps.

The `site_note` column says why a site wasn't read: "no website listed", "not the business's own
site" (a Facebook or booking-platform page), "robots.txt disallows" (the site asked tools like this
not to read it), "unreachable", "timed out", "http 403" and so on. Pass that on plainly; don't
offer to get around a site that blocks the tool.

The file opens in Excel, Numbers or Google Sheets. `open results/<file>.csv` opens it on a Mac.

## Google Maps setup (only when they want it)

Walk them through the README's "Use Google Maps data" steps one at a time, waiting for each. They do
the clicks in their browser. Stress two things: restrict the key to **Places API (New)**, and set
the **daily quota** (that is what stops a surprise bill). Then:

- Copy `.env.example` to `.env` if there's no `.env`. They paste the key into `.env` themselves.
  Never ask for the key in chat, never print `.env`, never echo a key.
- Check it's set without showing it: `grep -c '^GOOGLE_MAPS_API_KEY=.' .env` (prints 1 or 0).
- Test with a small search: `"source": "google"` and `"limits": { "maxGoogleRequests": 5 }`.
- If Google answers with an error, the tool prints what to fix (key, API not enabled, billing,
  quota). Help with that step.

Costs: up to 20 businesses a request; 1,000 requests a month free, then about $35 per 1,000.
The tool stops at 100 requests a run and 900 a month unless told otherwise; tell them before you
raise either.

## The AI question

It needs Anthropic API access, separate from their Claude subscription. First choice: they run
`! ant auth login` at the Claude Code prompt (install `ant` with `brew install
anthropics/tap/ant` on a Mac) and approve in the browser tab. They paste nothing into the chat.
Second choice: an `ANTHROPIC_API_KEY` from platform.claude.com/settings/keys, which they put in
`.env` themselves. Also tell them: if Claude Code warns that its own `/login` is expiring or has
ended, run `/login` before going on, or Claude Code can switch to this sign-in without asking and
bill the conversation to that Console account. It costs roughly 3 to 5 cents per 100 businesses.

## Rules

- Never print, echo or commit keys or `.env`. Check settings by name only.
- Don't change how politely it reads websites (robots.txt, six at a time, timeouts) and don't add
  ways around blocks, logins or CAPTCHAs. A site that blocks the tool is left out.
- Never write Google's own place details (name, address, rating, reviews, phone) into the
  results: Google's terms allow keeping only the place ID. Contact details come from the
  business's own website.
- This makes a list; it doesn't send anything. Don't send emails or messages from here. If they ask
  about outreach, point them to the README's "Use it responsibly" section.
- Their results are theirs: `results/` is gitignored. Don't upload or commit them.

## Changing the code

TypeScript run with `tsx`, Node 22+, tests with `node:test`, no build step. `npm run check`
(typecheck and tests) must pass before you call a change done.

| File | Does |
| --- | --- |
| `src/cli.ts` | Arguments, `.env`, Ctrl-C |
| `src/run.ts` | The pipeline, progress lines and summary |
| `src/config.ts` | Reads and checks a search file |
| `src/geocode.ts`, `src/osm.ts` | Place lookup (Nominatim) and OpenStreetMap search (Overpass) |
| `src/google.ts`, `src/usage.ts` | Google Places Text Search, box splitting, request caps |
| `src/crawl.ts`, `src/robots.ts` | Fetching websites safely and politely |
| `src/site.ts`, `src/phones.ts`, `src/booking.ts` | Reading a page: name, emails, phones, socials, booking tools, builders |
| `src/mx.ts` | Mail-server check |
| `src/filters.ts`, `src/ai.ts`, `src/csv.ts` | Filters, the AI question, the spreadsheet |
