# Leave Planner

A shared leave calendar for adviser teams, packaged as a Microsoft Teams tab.

Its whole reason for existing is one rule: **no two advisers approved off on the same
day.** Everything else — the calendar, the waitlist, the coverage view — exists to make
that rule enforceable without anybody having to police it by hand.

---

## What it does

**The rule, enforced automatically**
- A configurable cap on how many advisers may be off per day (default: 1)
- A request that would break the cap is refused or waitlisted, never silently approved
- A manager *can* approve over a clash, but must type a reason, which is logged
- Approving re-checks the rules first, so a stale screen cannot create a double-booking

**Automation**
- Requests with no conflicts approve themselves the moment they are submitted
- Clashing requests join a waitlist and are **promoted automatically** when a day frees up
- Waitlist order is first-come, first-served, re-checked after each promotion
- Allowance balances calculate themselves, split into taken / booked ahead / pending

**Planning**
- Month calendar — drag across days to book a range, every cell shows remaining capacity
- Timeline — one row per adviser, for spotting where cover thins out
- Coverage — daily staffing bars, free windows, and days worth a second look
- Approvals queue with a "approve everything that is clear" bulk action

**The details that matter in practice**
- Half days (morning / afternoon); one AM and one PM on the same date is not a clash
- Public holidays and weekends are never deducted from an allowance
- Blackout periods — close leave entirely, or relax the cap, for a date range
- Leave types that do or do not consume the daily slot (sick leave does not block others)
- Leave year can start in January, April, or any month
- Export to ICS (for Outlook), CSV (for payroll), JSON (backup); printable month view
- Full audit trail of every decision and override
- Follows the Teams light / dark / high-contrast theme, keyboard navigable throughout

---

## Try it in two minutes

```bash
node tools/serve.mjs
```

Open <http://localhost:4321>. It starts with sample data you can clear from Settings.
No build step, no `npm install` — it is plain ES modules.

---

## Getting it into Teams

Three steps, in this order.

### 1. Put the files on an HTTPS address

Teams cannot host the app itself; a tab has to point at a URL.
See **[docs/DEPLOY-GITHUB-PAGES.md](docs/DEPLOY-GITHUB-PAGES.md)** — about 10 minutes.

### 2. Build and upload the app package

```bash
node tools/make-icons.mjs
node tools/build-package.mjs --url https://YOURNAME.github.io/leave-planner --developer "Your Company"
```

That writes `dist/leave-planner-teams.zip`. In Teams:
**Apps → Manage your apps → Upload an app → Upload a custom app** → pick the zip.

At this point the app works — but each person's data lives only in their own browser.

### 3. Connect shared storage

This is what makes it a *team* planner: everyone reading and writing the same calendar.
See **[docs/SHAREPOINT-SETUP.md](docs/SHAREPOINT-SETUP.md)** — a one-off job, roughly 15
minutes, and it needs someone who can create an app registration in Entra ID.

The app can create the SharePoint list itself once it can sign in.

---

## For the people using it

**[docs/USER-GUIDE.md](docs/USER-GUIDE.md)** — short, written for advisers and managers
rather than developers. Worth pasting into the channel when you roll it out.

---

## Layout

```
index.html              the app
config.html             Teams tab setup page (channel tabs)
auth-start.html         sign-in popup: begins the OAuth flow
auth-end.html           sign-in popup: completes it, hands tokens back
privacy.html terms.html linked from the Teams manifest

css/app.css             all styling, themed with CSS custom properties

js/
  app.js                shell, routing, keyboard, boot
  rules.js              the conflict engine — the heart of it
  model.js              data shapes, defaults, migrations
  store.js              state, actions, undo, audit, sync
  dates.js              date handling (every date is a "YYYY-MM-DD" string)
  auth.js               OAuth2 PKCE, no external library
  export.js             ICS / CSV / JSON
  ui.js                 DOM helpers, modals, toasts
  config.js             deployment settings
  adapters/
    local.js            browser storage
    sharepoint.js       Microsoft Graph → SharePoint list
  views/                calendar, timeline, requests, coverage, people, settings,
                        request-form, day-panel

teams/                  manifest + generated icons
tools/
  serve.mjs             local dev server
  test-rules.mjs        58 headless tests for the conflict engine
  make-icons.mjs        generates the Teams PNGs
  build-package.mjs     builds the uploadable zip
```

### Testing

```bash
node tools/test-rules.mjs
```

58 assertions covering capacity, half-days, blackouts, leave-year boundaries, waitlist
fairness, balances and the guard conditions. The rules are pure functions with no DOM or
storage dependency specifically so this can run in a second.

---

## Notes on the design

**Why no framework.** The whole app is ~5,000 lines of plain ES modules with zero
dependencies. Nothing to install, nothing to build, nothing to keep patched, and it will
still run in five years. For a tool this size the framework would have been the largest
thing in the repo.

**Why the rules are pure functions.** `rules.js` decides everything: what the calendar
paints, whether a submit is allowed, what the approve button does. Because it touches
neither the DOM nor storage, the same code is testable headlessly — which is why the
core logic was verified before a single pixel was drawn.

**Why hand-rolled OAuth.** MSAL would normally be the right call. But this runs in a
Teams iframe, where browsers partition storage so the sign-in popup cannot pass tokens
back through `localStorage`, and on corporate networks where CDNs are often blocked. A
~200-line PKCE implementation sidesteps both and adds no dependency.

**Known limits, stated plainly.**
- The one-per-day rule is enforced client-side. The app re-reads and re-validates
  immediately before committing an approval, which closes the realistic race, but two
  managers clicking approve in the same second could still both get through. For a team
  of this size that is a reasonable trade; a hard guarantee needs server-side validation.
- The SharePoint adapter writes the whole dataset as list items and syncs every 60
  seconds (and on window focus). Comfortable well past a hundred advisers; it is not
  built for thousands.
