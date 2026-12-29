# Vedicplatforms lending ecosystem

**Live site:** https://m2580bitai.github.io/lending-ecosystem/ (runs in your browser on made-up sample data)

CRM, LOS, LMS and Collections for personal and business loans, plus the public website with demo booking.
Each module is its own product with its own page and its own database schema. Modules talk only through events, so a lender can use one, some or all.

| Module | Page | What it does |
|---|---|---|
| CRM | `/crm/` | Leads, scoring, follow-ups, campaigns, partner payouts, consent |
| LOS | `/los/` | Application, KYC, documents, bureau, bank statement, field visit, rules engine, decision, KFS, agreement, mandate, two-person payout |
| LMS | `/lms/` | Loan accounts, schedule, eNACH, payments, prepayment, foreclosure, restructure, write-off, day-end, SMA/NPA, ledger, reports |
| Collections | `/collections/` | Worklist, calls, promises, payments, visits, settlements, legal, agencies, strategy |
| Admin | `/admin/` | Users and roles, module switches, handoffs, audit trail, demo requests, workspaces |
| Borrower form | `/apply/` | Three-step loan application that creates a CRM lead |

Each module address opens a page describing that module, then its own sign-in. On the public site the demo login for every module is ID `1234`, password `1234`. It only opens made-up sample data in the visitor's browser. The live server never accepts it; people there sign in with their own email and password.

## Two ways to run it

**Website and sandbox (static files).** The whole suite runs in the visitor's browser on sample data. Nothing is shared between visitors.

```bash
npm ci && npm run build:site
```

Host `dist/site` anywhere. The workflow in `.github/workflows/site.yml` tests and publishes it to GitHub Pages once Pages is set to "GitHub Actions" in the repository settings.

Demo requests made on a static site stay in the visitor's browser until you set `bookingUrl` in `web/config.js`.

**Live server (Postgres, sign-in, many lenders).** The quickest way is Render, using `render.yaml`:

[Deploy to Render](https://render.com/deploy?repo=https://github.com/m2580bitai/lending-ecosystem)

It asks for your email and a starting password, then builds the server and its database. The free plans suit trials only: the server sleeps when idle, and Render deletes a free database after about 30 days unless you upgrade it. Free databases have no backups. Move both to paid plans before entering real borrower data.

To run it yourself you need Node 22 and Postgres 14 or later.

```bash
export DATABASE_URL=postgres://vedic_app:password@localhost:5432/vedic
npm ci
npm run tenant -- "Vedicplatforms" "Your Name" you@example.com --operator
npm start
```

The `npm run tenant` command prints a temporary password. Sign in at `/login/`, then open Admin to see demo requests and create a workspace for each lender. `npm run seed -- <password>` adds a sample workspace. `docker-compose.yml` runs the app with its database. All settings are listed in `.env.example`.

## How modules hand over

| Event | From | Received by |
|---|---|---|
| `lead.converted` | CRM | LOS opens an application |
| `application.updated` | LOS | CRM shows progress |
| `loan.disbursed` | LOS | LMS opens the loan account |
| `loan.booked` | LMS | CRM links the loan |
| `portfolio.delinquency` | LMS day-end | Collections opens, ages and closes cases |
| `loan.updated`, `loan.closed`, `mandate.bounced` | LMS | Collections updates the case |
| `collection.received`, `settlement.approved` | Collections | LMS posts the payment or settlement |

An event is stored with the change that caused it, delivered to each module in a separate transaction, and applied once even if sent again. Failures show in Admin, Handoffs, where they can be sent again. If a module is not subscribed the others carry on, using direct entry or CSV upload.

## Code

- `core/` the lending engine: loan maths, module rules, roles, events. The same code runs on the server and in the browser sandbox.
- `server/` HTTP server, sign-in, Postgres store, document storage, automatic day-end, command line.
- `web/` website and module pages. Plain modules, no build step.
- `tests/` loan maths, end-to-end journeys, ledger reconciliation, server security.

```bash
npm test
```

Set `TEST_DATABASE_URL` to a throwaway database to include the server tests.

## Before real borrowers and real money

1. **Connect vendors.** `core/adapters.js` holds stand-ins for bureau, bank statement, PAN, Aadhaar, GST, penny drop, eNACH and payout. They return made-up results. Replace each function with your vendor's API. Messages are logged, not sent.
2. **Review policy with compliance.** Credit limits, charges, cooling-off, provision rates and document wording are starting values, not legal advice.
3. **Security review.** Add single sign-on or a second factor, encrypt the database and document volume, set up backups, and commission a penetration test.
4. **Scale test.** Writes in one workspace run one at a time, and day-end loads the full live book. Test at your expected loan count.

Known simplifications: interest is monthly on reducing balance; instalments fall on the disbursal day, the 28th at the latest; rates are fixed; one borrower per loan.
