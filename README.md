# lead-scraper

Find businesses of any kind, anywhere in the world, and get their emails, phone numbers and
social links from their own websites, in a spreadsheet. Free to run (it uses OpenStreetMap), with
Google Maps as an optional upgrade. Built to be driven by [Claude Code](https://claude.com/claude-code):
you say what you want in plain English, Claude writes the search and runs it.

> "Find roofers in Austin with a website but no online booking"
> → `results/roofers-austin-2026-12-05-1432.csv`, one row per business: name, email, phone,
> website, Instagram, Facebook, what booking tool they use, and more.

## Quick start (with Claude Code)

You need **Claude Code** and **Node.js 22 or newer** ([nodejs.org](https://nodejs.org), the LTS
version). Open Claude Code in any folder and paste this:

```text
Set up https://github.com/zachdoxsee/lead-scraper for me: clone it into a folder called lead-scraper, run npm install there, then read its CLAUDE.md and follow it. Then ask me what businesses I'm looking for and where, and find them.
```

Next time, open Claude Code in the `lead-scraper` folder and just ask. Some things you can ask for:

- "Dentists in Manchester, UK that list an email address."
- "Cafes in Fitzroy and Collingwood, Melbourne that do catering." (uses the AI question, below)
- "Barbershops in Chicago without a website." (a list for a web designer)
- "Gyms in Lisbon whose site mentions personal training."
- "Plumbers in Denver rated 4.5 or higher with at least 50 reviews." (needs Google Maps, below)
- "Wedding photographers in Auckland built on Wix or Squarespace."

## What you get

A CSV in `results/` that opens in Excel, Numbers or Google Sheets. One row per business:

| Column | What it is |
| --- | --- |
| `name` | The business's name |
| `website` | Its own website |
| `email`, `other_emails` | The best address to write to (its own domain and a general inbox first), then any others |
| `phone`, `other_phones` | International format, like `+15125550123` |
| `instagram`, `facebook`, `linkedin`, `tiktok` | Linked from its site |
| `address` | From OpenStreetMap (empty for Google rows, see below) |
| `summary` | One line about the business, from its own site |
| `ai_answer`, `ai_reason` | Your AI question's answer (yes / no / unsure) and why |
| `online_booking` | The booking tool its site uses (Calendly, Square, OpenTable, Vagaro...), or "none found" |
| `website_builder` | Wix, Squarespace, WordPress, Shopify... |
| `no_solicitation` | "yes" when the site asks not to be pitched. Respect it |
| `email_found_on` | The page the email was read on |
| `mail_host` | Who hosts its email: google, microsoft or other |
| `site_note` | Why the site couldn't be read, when it couldn't (no website, robots.txt, timed out...) |
| `source`, `source_id`, `maps_link` | Where the business was found, and a link to it on the map |
| `data_credit` | The OpenStreetMap credit its licence asks for |

## How it works

1. **Finds the place.** "Austin, TX" becomes a map area. It prints what it took the place to mean,
   and stops to ask when a name could mean several places ("Springfield").
2. **Finds the businesses** there: on OpenStreetMap by its tags (free), or on Google Maps.
3. **Removes duplicates** and anything that fails the filters it can check from the listing.
4. **Reads each business's own website**: the home page and up to two more (contact, about,
   booking). Politely: it obeys robots.txt, reads six sites at a time and one page at a time per
   site, and gives up on a slow page after 8 seconds. It checks where every web address points
   (after DNS, at every redirect) and refuses private and local network addresses.
5. **Checks every email's domain has a mail server**, and drops the ones that would bounce.
6. **Filters on what the site says**, then asks your optional AI question.
7. **Writes the spreadsheet** and a short summary: how many, how many with an email, and why the
   others were left out. Press Ctrl-C at any point while it reads websites and it saves what it has.

## Running it yourself (without Claude)

```bash
git clone https://github.com/zachdoxsee/lead-scraper.git
```

```bash
cd lead-scraper && npm install
```

```bash
npm run find -- searches/example-roofers-austin.json
```

Options: `--source osm` or `--source google` overrides the search file; `--dry-run` looks up the
places and shows the plan without searching. `npm test` runs the tests (offline, a few seconds).

## The search file

A search is a small JSON file in `searches/`. Claude writes these for you; this is what's in one.

```json
{
  "name": "roofers-austin",
  "what": "roofing contractor",
  "osm": { "tags": ["craft=roofer"], "nameMatches": "roofing|roofer" },
  "where": ["Austin, TX", "Round Rock, TX"],
  "filters": { "website": "required", "onlineBooking": "none" },
  "ai": { "question": "Do they do commercial roofing?", "keep": "yes" },
  "limits": { "maxBusinesses": 150 }
}
```

| Field | Meaning |
| --- | --- |
| `name` | Used in the file name of the results |
| `notes` | Optional: a line for yourself about what the search is for |
| `what` | The kind of business in words. Google searches for exactly this |
| `osm.tags` | The OpenStreetMap tags for this kind of business (`craft=roofer`, `amenity=dentist`, `shop=bakery`). Several entries mean any of them. `key~pattern` matches a pattern (`cuisine~pizza`); `a=b&c=d` needs both |
| `osm.nameMatches` | Also find businesses whose name matches this pattern (`"roofing\|roofer"`), for kinds OpenStreetMap tags poorly. Slower: a minute or two in a big city |
| `where` | One or more places: a city, a neighbourhood, a county, a country |
| `source` | `auto` (the default: Google when a key is set up, else OpenStreetMap), `osm` or `google` |
| `ai` | A yes/no question about each business, answered from its website. `keep`: `yes` (default), `no` or `any` |
| `limits` | `maxBusinesses` (300), `maxGoogleRequests` per run (100), `maxAiChecks` (200) |

Filters (all optional):

| Filter | Values |
| --- | --- |
| `website` | `required`, `none` (businesses without a site), `any`. A site means one of its own: a Facebook, Instagram or booking-platform page alone counts as no website |
| `email`, `phone` | `required` or `any` |
| `onlineBooking` | `present`, `none` (doesn't book online yet), `any` |
| `builder` | Keep sites built on these: `wix`, `squarespace`, `wordpress`, `webflow`, `shopify`, `godaddy`, `duda`, `weebly`, `square_online` |
| `siteMentions` | Every entry must appear on the site. `"a\|b"` in one entry means either |
| `siteNotMentions` | No entry may appear on the site |
| `minRating`, `maxRating`, `minReviews`, `maxReviews` | Google Maps only |
| `storefront` | Google Maps only: `only` (a place customers visit), `exclude` (service-area businesses), `any` |
| `operationalOnly` | `true` by default: skips businesses marked closed |

## OpenStreetMap or Google Maps?

**OpenStreetMap** is free, needs no account, and covers the whole world. It's community-made, so
coverage varies: very good in much of Europe and in big cities, thinner in small towns, and now
and then a listing is out of date. It has no ratings or reviews.

**Google Maps** finds more businesses in most places and lets you filter on rating, reviews and
storefront. It needs a Google Cloud account with billing turned on, and costs money past the free
allowance.

### Use Google Maps data

Claude can walk you through this; it takes about ten minutes. You do the clicks.

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and create a project.
2. Turn on billing for it (Google asks for a card even for free use).
3. In **APIs & Services → Library**, find **Places API (New)** and enable it. Not the older
   "Places API".
4. In **APIs & Services → Credentials**, create an **API key**. Edit it, and under **API
   restrictions** restrict it to **Places API (New)**.
5. Set a daily limit, so a mistake can't run up a bill: in **APIs & Services → Enabled APIs &
   services**, open **Places API (New)**, go to its **Quotas** tab, find the Text Search requests
   per day, and lower it to something like 200.
   Optionally add a budget alert under **Billing → Budgets & alerts**.
6. Copy `.env.example` to `.env`, open `.env` and paste your key after `GOOGLE_MAPS_API_KEY=`.
   Don't paste the key into a chat.

From then on searches use Google automatically. **Costs:** each request returns up to 20 businesses.
Google gives 1,000 of these Text Search requests a month free, then charges about $35 per 1,000
(check [Google's price list](https://developers.google.com/maps/billing-and-pricing/pricing), it
changes). The tool stops at 100 requests a run (`limits.maxGoogleRequests`) and 900 a month
(`GOOGLE_MONTHLY_CAP` in `.env`, counted in `.google-usage.json`), so by default you stay inside
the free allowance.

Google's terms let tools keep only a business's place ID, so Google rows in the spreadsheet carry
the place ID, a Maps link and what the business's own website says. Ratings and reviews are used
to filter and are never written out.

> The Google path is tested against Google's documented API with a stand-in server, and has not
> yet been run against the live service. If it misbehaves, please open an issue.

## The AI question

Add `"ai": { "question": "..." }` to a search and Claude Haiku reads each business's website and
answers yes, no or unsure, with a reason. Good for anything a keyword can't catch: "Is this a
family-owned business?", "Do they work on Teslas?", "Do they offer financing?". It costs roughly 3
to 5 cents per 100 businesses.

It uses the Anthropic API, which is separate from a Claude.ai or Claude Code subscription. Sign in
once with Anthropic's CLI, `ant` (on a Mac: `brew install anthropics/tap/ant`):

```bash
ant auth login
```

Or put an `ANTHROPIC_API_KEY` from [platform.claude.com](https://platform.claude.com/settings/keys)
in `.env`. In Claude Code you can type `! ant auth login` at the prompt. One thing to know: if
Claude Code ever warns that its own `/login` is expiring or has ended, run `/login` first, or
Claude Code may switch to this sign-in and bill the conversation to that account.

Without a sign-in the run still finishes: it says the AI check was skipped and keeps every
business that passed the other filters.

## Use it responsibly

This makes a list. What you send to it is on you, and the rules depend on where you and they are.
In short, and not legal advice:

- **US (CAN-SPAM):** honest sender and subject line, your postal address, an easy way to opt out,
  and honour opt-outs quickly. Don't text or auto-dial these numbers: that needs consent (TCPA).
- **Canada (CASL):** a published business email is only fair game when the site doesn't say "no
  unsolicited email" and your message is about their business.
- **UK (PECR) and EU (GDPR):** emailing companies is generally allowed with an opt-out, but sole
  traders count as people and need consent, and some countries (Germany, for one) want consent
  even from businesses.
- Skip rows marked `no_solicitation`. Send a few personal emails, not a blast.

The tool reads websites slowly, obeys robots.txt and only reads a few public pages per business.
Please keep it that way: don't raise the speed or work around a site that blocks it.

## Troubleshooting

| You see | Do this |
| --- | --- |
| "could mean several places" | Add the state or country: "Springfield, IL" |
| "Couldn't find a place called..." | Check the spelling, or name a bigger place |
| OpenStreetMap servers "busy or having trouble" | The free public servers are shared and sometimes overloaded. Wait a few minutes and run it again |
| OpenStreetMap "ran out of time" | Drop `nameMatches`, or split the area into smaller places |
| Very few businesses | Add `nameMatches`, more tags, or nearby places; or use Google Maps |
| Phone numbers lose the `+` in Excel | Open the file with Google Sheets, or import it with the phone columns as text |
| A Google error | The message says what to fix (key, API not enabled, billing, quota) |

## Credits and licence

Business listings from OpenStreetMap are © OpenStreetMap contributors, available under the
[Open Database Licence](https://www.openstreetmap.org/copyright); every OpenStreetMap row carries
that credit. Place lookups use OpenStreetMap's Nominatim within its
[usage policy](https://operations.osmfoundation.org/policies/nominatim/), and searches use the
public Overpass API.

The code is MIT licensed: see [LICENSE](LICENSE).
