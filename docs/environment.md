# Settings (environment variables)

Every setting the app reads, what it does, and where it is set. No values are written here:
several are secrets. Copy `server/.env.example` to `server/.env` for local development.

When the server starts it checks these settings (`server/src/settings.ts`). If one is missing
or malformed it stops and prints which one, for example:

```
The server can’t start: 1 setting needs fixing.
  - APP_URL is missing. Links in invitation and password-reset emails point to it.
```

On Vercel that message is in the deployment's **Runtime Logs**. The check never prints a
setting's value.

## Where settings live

| Place | Used for | Who reads it |
| --- | --- | --- |
| `server/.env` (git-ignored) | Local development | `npm run dev`, local tests, the seed |
| Vercel → Project → Settings → Environment Variables (Production) | The live app | The running server |
| GitHub → Repo → Settings → Secrets and variables → Actions (repository secrets) | Deploys | The "Test and deploy" workflow |

## App settings

"Required" means the server will not start without it. "Prod" means required only when
`NODE_ENV=production` (always the case on Vercel, set by the Dockerfile).

| Name | Required | Secret | Local | Vercel | GitHub | What it is |
| --- | --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | Yes | Yes | ✓ | ✓ | ✓ | Postgres connection the app uses. On Supabase: the **Transaction pooler** string (port 6543) plus `?pgbouncer=true&connection_limit=1`. |
| `DIRECT_URL` | Warn only | Yes | ✓ | | ✓ | Postgres connection for migrations. On Supabase: the **Session pooler** string (port 5432). Migrations fail without it. The app only warns about it outside production, since live migrations run from GitHub. |
| `SUPABASE_URL` | Yes | No | ✓ | ✓ | | Supabase project address, e.g. `https://abcd.supabase.co`, with nothing after the domain. |
| `SUPABASE_PUBLISHABLE_KEY` | Yes | No | ✓ | ✓ | | Browser key (`sb_publishable_…`, or a legacy `anon` key). Sent to every browser. The server refuses to start if a secret key is put here. |
| `SUPABASE_SECRET_KEY` | Yes | **Yes** | ✓ | ✓ | | Server-only key (`sb_secret_…`, or a legacy `service_role` key). Sends invitations and reset emails, and deletes sign-ins. |
| `SUPABASE_JWT_SECRET` | No | **Yes** | | | | Only for projects still signing tokens with the legacy shared secret. Leave unset with the newer signing keys. |
| `APP_URL` | Prod | No | ✓ | ✓ | | This site's address, e.g. `https://schedule-me-now.vercel.app`. Email links (confirm, invite, reset) point here. Must be https in production. |
| `CORS_ORIGIN` | Prod | No | ✓ | ✓ | | Comma-separated sites allowed to call the API from a browser, e.g. the worker app `https://stratos-workforce.vercel.app`. Plain addresses only: no path, no trailing slash, never `*`. |
| `PORT` | No | No | ✓ | | | Port to listen on. Default 4000; the container sets 80 for Vercel. |
| `SITE_TZ` | No | No | ✓ | optional | | Time zone offered to new businesses, e.g. `America/Chicago` (each business then picks its own). |
| `NOTIFY_QUIET` | No | No | ✓ | | | `true` stops alerts being echoed to the console. Alerts are still saved. |
| `SYSTEM_ADMIN_EMAIL` | No | No | optional | ✓ for the System page | | The one email address that can open the **System** page (`/system`), which lists the accounts in every business. It must be the verified email of an account that belongs to a business. Unset, the page is off for everyone. |
| `GOOGLE_SIGN_IN` | No | No | optional | ✓ for Google sign-in | | `true` shows **Continue with Google** on this site and the worker site. Set up Google in Supabase first (README, step 6), or people get an error page. Unset or `false`, it is off. |
| `LOG_LEVEL` | No | No | optional | optional | | How much the server logs: `debug`, `info` (default), `warn`, `error` or `silent`. Tests default to `silent`. |
| `ANTHROPIC_API_KEY` | No | **Yes** | optional | ✓ for AI help | | Claude API key (`sk-ant-…`) from the Claude Console. Without it, AI help is unavailable and everything else works. Each business still has to turn AI help on in Settings. |
| `AI_DISABLED` | No | No | optional | optional | | `1` turns AI help off for every business, whatever their settings. |
| `VAPID_PUBLIC_KEY` | No | No | optional | ✓ for push | | Public half of the push alert key pair (`npx web-push generate-vapid-keys`). Sent to browsers that turn alerts on. Without it, phone and desktop alerts are off and everything else works. |
| `VAPID_PRIVATE_KEY` | No | **Yes** | optional | ✓ for push | | Private half of the same pair. Signs every push alert. Replacing the pair means every device has to turn alerts on again. |
| `VAPID_SUBJECT` | No | No | optional | optional | | Contact address push services can use about problems: `mailto:…` or an `https://` address. Defaults to `APP_URL`. |
| `NODE_ENV` | No | No | | set by Dockerfile | | `production` turns on the stricter checks above. Tests set `test`. |

## Seed (local only)

| Name | What it is |
| --- | --- |
| `SEED_CONFIRM` | The demo seed **deletes all data**, so it refuses any database that isn't local. Setting `yes` overrides that. Never set it for the live database. |

## Deploy settings (GitHub repository secrets only)

| Name | What it is |
| --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Same as above; the workflow applies migrations with them before deploying. |
| `VERCEL_TOKEN` | Lets the workflow deploy. Create one in Vercel → Account Settings → Tokens, with an expiry; replace it before it runs out. |
| `VERCEL_ORG_ID` | The Vercel team id. |
| `VERCEL_PROJECT_ID` | The Vercel project id for this app. |

## Tests

`TEST_DATABASE_URL` points the server tests at their own database. The workflow sets it to a
throw-away Postgres; locally it defaults to `shifts_test` on your local Postgres.

## Health check

- `GET /api/health`: answers at once if the server is up. Doesn't touch the database.
- `GET /api/health?db=1`: also checks the database answers within 5 seconds. Returns `503`
  with `{"ok":false,"db":"unreachable"}` if it doesn't. Use this one for uptime monitors.

## Changing a setting

- **Vercel:** edit it under Environment Variables, then redeploy (a setting change only
  applies to new deployments). The workflow redeploys on every push to `main`, or use
  **Redeploy** on the latest production deployment.
- **Rotating a Supabase key:** create the new key in Supabase, update Vercel (and your local
  `.env`), redeploy, then delete the old key in Supabase.
- **Database password:** reset it in Supabase, then update `DATABASE_URL` and `DIRECT_URL` in
  both Vercel and GitHub.

## Logs

The server writes one JSON line per API call to Vercel's **Runtime Logs**
(Vercel → schedule-me-now → Logs). Each line has `requestId`, `method`, `path` (no query
string), `status`, `ms`, and for signed-in calls `orgId` and `userId`. Lines never hold
emails, names, phone numbers, notes or tokens.

- `info`: calls that worked. Quick health checks are only logged at `debug`.
- `warn`: expected refusals (bad input, not allowed, not found), with a `code` when there is one.
- `error`: server errors, plus one `unhandled error` line with the error's stack.

**Finding a reported problem:** when something goes wrong, people see
"Something went wrong (ref 3f9a2c7e81b0)" in either app. Search the Runtime Logs for that
ref: it is the `requestId` on both the request line and the error line. Every response also
carries it in the `X-Request-Id` header.

## Rate limits

Counted per signed-in person, in each server copy's memory. Vercel can run several copies,
so the limits stop bursts and runaway scripts rather than being exact. Going over returns
`429` with "Too many tries. Please wait N minutes and try again." and a `Retry-After`
header; both apps show the message. The rules are in `server/src/rateLimit.ts`.

| Calls | Limit |
| --- | --- |
| Creating a business | 5 an hour |
| Invitations and password-reset emails, adding admins | 30 an hour |
| Clock taps (worker app) | 12 a minute |
| Time-off requests, shift requests, call-outs (worker app) | 20 per 10 minutes |
| Exports (CSV, calendar, PDF, Download all data) | 30 per 10 minutes |
| AI request summaries | 60 per 10 minutes (plus each business's 120 AI calls an hour and monthly spending cap) |
| AI questions (Ask) | 20 per 10 minutes (plus the same business limits) |
| Clear all data | 5 an hour |
| Delete this business | 5 an hour |
| Turning push alerts on, test alerts | 30 per 10 minutes |

Calls that work without signing in (`/api/health`, `/api/public-config`) are cheap and not
limited. Sign-in itself happens at Supabase, which has its own limits.

## Security headers

Every response carries `X-Frame-Options: DENY` and `frame-ancestors 'none'` (no framing by
other sites), `X-Content-Type-Options: nosniff`, `Referrer-Policy:
strict-origin-when-cross-origin`, a `Permissions-Policy` turning off camera, microphone and
location, and HSTS in production. Every text field has a maximum length; going over gets a
message naming the field, e.g. "Notes is too long (at most 1000 characters)."

## Backups and Download all data

On the Supabase Free plan there are no point-in-time restores, so the app's own copy is the
backup. On the **Admins** page, **Download all data** gives any admin one zip file:

- `export.json`: every record the business has (workers, availability, pay rates, positions,
  templates, shifts and assignments, time off, shift requests, clock-ins, holidays, settings,
  alerts and the Activity log), with a count per table. Password hashes are never included.
- `workers.csv`, `shifts.csv`, `time-off.csv`, `time-punches.csv`, `shift-requests.csv` to open
  in a spreadsheet. Cells that start with `=`, `+`, `-` or `@` get a leading `'` so a
  spreadsheet can't run them as formulas.
- `README.txt` saying what each file is and which time zone the times use.

The file holds people's names, phone numbers and emails, so keep it somewhere private. Each
download is recorded in the Activity log. **Clear all data** now offers the download before
anything is removed.

## Migration check

CI fails if `server/prisma/schema.prisma` changes without a matching migration in
`server/prisma/migrations` (it builds a throwaway database from the migrations and compares).
To fix it, create the migration with `npm -w server run db:migrate:new -- --name <what>`.

## AI help

Optional, off for every business until its owner turns it on in **Settings → AI help** and
agrees to what is sent (worker names, shift names and times, request dates and notes; never
emails or phone numbers). It needs `ANTHROPIC_API_KEY` in Vercel.

- **Model:** Claude Opus 5.5 by default, or Claude Haiku 5.5 (much cheaper). With Opus, a
  request the model declines is retried on Anthropic's recommended fallback model in the same call.
- **Cost control:** each business sets a monthly cap in US dollars (default $5). Reaching it
  stops AI help until the 1st of next month (business time). There is also a limit of 120 calls
  an hour per business.
- **Call log:** every call is saved in the `AiCall` table with the prompt, the answer, tokens and
  cost, and shown under Settings → AI help. Rows older than 30 days are deleted. Prompts never go
  to the server logs. Clear all data deletes them; Download all data includes them.
- **Nothing waits on AI:** when it is off, over the cap or failing, pages show the plain request.
- **Ask (Reports page):** a question in plain words. The model never writes database queries: it
  may only call five read-only lookups that the server runs inside the signed-in business
  (workers, shifts, hours by worker, time off, activity log), at most 6 per question and 93 days
  per lookup. Hours come from the same weekly report as the Reports page. The answer lists the
  lookups used, and the call log keeps the question, each lookup with its result, and the answer.
