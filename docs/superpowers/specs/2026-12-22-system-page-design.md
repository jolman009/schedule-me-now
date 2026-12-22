# System page (view-only)

**Why:** the person who runs Schedule Me Now has no way to see accounts across businesses. As more
businesses sign up, they need to spot account problems (never signed in, gone quiet) without digging
through Supabase.

**What:** one page, `/system`, listing every business with its admin and worker sign-ins: name,
email, role, joined, last sign-in. Search, an All / Admins / Workers filter, and flags for "never
signed in" and "no sign-in for 30 days". Sign-ups that never set up a business are listed too, so
the page doesn't quietly miss accounts.

**Not included:** any way to change anything; wages, schedules, time-off reasons, phone numbers.

**Access:** only the email in `SYSTEM_ADMIN_EMAIL` (a Vercel setting), and only when Supabase
confirms that sign-in still exists and its email is verified. Everyone else gets the same 404 as an
unknown address. Unset = the page is off for everyone. It can't be granted from inside the app.

## Approaches

1. **Email in a server setting (chosen).** No database change; nobody can grant it from inside the app.
2. A "system admin" role in the database. Easier to give to several people, but a bug in any
   account-editing route could hand out access to every business.
3. A separate admin site. Strongest separation, but a third app to deploy for one page.

## Notes

- Last sign-in comes from Supabase. It is the last time someone *signed in*; staying signed in
  doesn't update it, so an old date doesn't prove the account is unused. The page says so.
- If Supabase can't be reached the page shows an error, because access can't be confirmed.
- The privacy notice gains a line saying the operator can see account details across businesses.
