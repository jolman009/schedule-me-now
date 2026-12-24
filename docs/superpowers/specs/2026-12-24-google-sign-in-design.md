# Sign in with Google

**Why:** admins and workers have to remember one more password. Most already have a Google account.

**What:** a "Continue with Google" button next to email and password, on this site (sign in, create
account, accept an invitation) and on the worker site, Stratos Workforce. Passwords keep working.
No change to the database, roles or permissions.

**Not included:** company logins (Microsoft, Okta) per business. Only if a customer asks.

## How people are matched

Supabase links a Google sign-in to the existing sign-in with the same verified email, so the user id
stays the same and our server finds the same account as before.

| Who | Result |
| --- | --- |
| Existing admin or worker, same email | Their usual account |
| Invited, not joined yet, same email | Joins the team; no password needed |
| No account, this site | "Set up your business" |
| No account, worker site | Signed out again, told which email was used and to ask for an invitation |

**Main risk: a different Google email than the invited one.** Google always asks which account to
use, "Set up your business" says which email is signed in and offers a different account, and the
worker site names the email it refused.

## Turning it on

`GOOGLE_SIGN_IN=true` on this server shows the button on both sites (the worker site reads the same
public settings). Unset = off. Set up Google and Supabase first (README, step 6): with the button on
and Supabase's Google provider off, people get an error page.

## Notes

- Someone who only uses Google can add a password later with "Forgot password?" or "Change password".
- Cancelling at Google returns to the page the person came from with a message. From an invitation,
  it goes back to "Choose your password" so the invitation isn't lost.
- Automated tests can't prove Supabase's linking. Before relying on it, try an existing admin, an
  existing worker, an unaccepted invitation and a wrong Gmail with real accounts.
