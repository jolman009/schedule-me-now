import { ReactNode, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { BrandLockup } from '../components/Brand';
import { LEGAL, detail, legalReady } from '../legal';

/**
 * Public Terms of service and Privacy notice. Shown signed in or out, from the landing page,
 * sign-up, the auth pages' footer and the worker app's sign-in screen.
 * The facts here describe how the app actually works; update them when that changes.
 */

function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    const before = document.title;
    document.title = `${title} · Schedule Me Now`;
    window.scrollTo(0, 0);
    return () => {
      document.title = before;
    };
  }, [title]);

  const operator = detail('operator', 'operator name');
  const email = detail('contactEmail', 'contact email');
  return (
    <div className="landing legal">
      <header className="landing-header">
        <Link className="brand" to="/" aria-label="Schedule Me Now home"><BrandLockup size={36} /></Link>
        <nav aria-label="Legal" className="row">
          <Link className="btn secondary on-dark" to="/terms">Terms</Link>
          <Link className="btn secondary on-dark" to="/privacy">Privacy</Link>
        </nav>
      </header>
      <main id="main">
        <article className="legal-body">
          {!legalReady && (
            <p className="issue warning" role="note">
              <strong>Draft.</strong> This page is not in effect yet. The details in [brackets] still need to be filled in
              and the text reviewed.
            </p>
          )}
          <h1>{title}</h1>
          <p className="muted">Effective {detail('effectiveDate', 'effective date')}</p>
          {children}
          <h2>Contact</h2>
          <p>
            {operator}
            <br />
            {LEGAL.contactEmail ? <a href={`mailto:${LEGAL.contactEmail}`}>{email}</a> : email}
            {LEGAL.postalAddress && (
              <>
                <br />
                {LEGAL.postalAddress}
              </>
            )}
          </p>
        </article>
      </main>
      <LegalFooter />
    </div>
  );
}

/** Footer links to both pages, for the landing page and the legal pages. */
export function LegalFooter() {
  return (
    <footer className="landing-footer muted">
      © {new Date().getFullYear()} Schedule Me Now · <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link>
    </footer>
  );
}

export function PrivacyPage() {
  const operator = detail('operator', 'operator name');
  const email = detail('contactEmail', 'contact email');
  return (
    <LegalLayout title="Privacy notice">
      <p>
        Schedule Me Now is a shift-scheduling service run by {operator} (“we”, “us”). Businesses use it to plan shifts, and
        their staff use the worker app to see their schedule, clock in and send requests. This notice explains what we
        store, who helps us run the service, how long data is kept, and how to get a copy or have it deleted.
      </p>

      <h2>Who decides what is stored</h2>
      <p>
        Each business decides what to enter about its own staff. For staff information, we act on the business’s behalf.
        If you are a staff member, your employer’s admins can see, change, export and delete your information, so ask them
        first. You can also contact us.
      </p>
      <p>
        To run the service and fix sign-in problems, {operator} can see a list of the accounts in every business: names,
        email addresses, roles, when each account was created and when it last signed in.
      </p>

      <h2>What we store</h2>
      <ul>
        <li>
          <strong>Accounts:</strong> email address, name and role (admin or worker). Passwords are handled by our sign-in
          provider. We never see or store them. If you choose “Continue with Google”, Google sends our sign-in provider
          your name, email address and profile picture. We never see your Google password.
        </li>
        <li>
          <strong>Business settings:</strong> business name, time zone, scheduling and time-off rules, paid holidays and
          shift patterns.
        </li>
        <li>
          <strong>Staff details the business enters:</strong> name, phone, email, notes, weekly hour limits, availability
          and hourly wages (admins only).
        </li>
        <li>
          <strong>Schedules and requests:</strong> shifts and who works them, call-outs, time off (dates, type and any
          reason given), shift pickup and swap requests with their notes, and the decisions on them.
        </li>
        <li>
          <strong>Clock-ins:</strong> the times of clock-in, breaks and clock-out from the worker app, plus any fix an admin
          makes, with who made it and why. The app does not use your location or camera.
        </li>
        <li>
          <strong>Messages in the apps:</strong> alerts in the worker app, and a record of notices about shift changes.
          These notices are shown in the apps; we don’t send them by text message.
        </li>
        <li>
          <strong>Activity log:</strong> who changed what and when, with details of the change. When a worker is deleted,
          the log keeps a record of their name, email and phone so the business can see who was removed.
        </li>
        <li>
          <strong>AI help records (only if the business turns AI help on):</strong> exactly what was sent to the AI and what
          came back, so the owner can check it.
        </li>
        <li>
          <strong>Technical records:</strong> each request to our server is logged with its time, address within the app,
          result, and account and business ids. These logs don’t include names or what you typed.
        </li>
        <li>
          <strong>On your device:</strong> your browser keeps you signed in and remembers a few display choices (such as
          which panels you’ve collapsed). It also keeps a copy of the app’s own files (code, styles and icons, never your
          business data) so pages load faster and can show an “offline” notice. We use no advertising or analytics trackers.
        </li>
      </ul>

      <h2>How we use it</h2>
      <p>
        Only to run the service: showing schedules, checking rules, sending sign-in emails, and keeping it secure and
        working. We don’t sell data, use it for advertising, or use it to train AI models.
      </p>

      <h2>Who helps us run the service</h2>
      <ul>
        <li>
          <strong>Supabase</strong> stores the database, handles sign-in and sends sign-in emails (confirmations,
          invitations and password resets).
        </li>
        <li>
          <strong>Google</strong> confirms who you are, only if you choose “Continue with Google”. It learns that you signed
          in to Schedule Me Now, but not what you do in it.
        </li>
        <li>
          <strong>Vercel</strong> hosts the apps and keeps the technical request logs.
        </li>
        <li>
          <strong>Anthropic</strong> (the Claude AI) is used only for businesses whose owner turns AI help on. It receives
          the details needed to summarize a request or answer a question. Email addresses and phone numbers are never sent.
          Under Anthropic’s commercial terms, data sent through its API is not used to train its models.
        </li>
        <li>
          <strong>Your browser’s push service</strong> (Google, Apple or Mozilla, depending on the device) delivers phone
          and desktop alerts, only on devices where you turn them on. Each alert is encrypted before it leaves our server,
          so the push service can’t read it. Turning alerts off, or signing out of the device, stops them.
        </li>
      </ul>
      <p>
        These providers process data for us under their own terms and security practices. Data is stored in{' '}
        {detail('dataLocation', 'data location')}. We share data with others only if the law requires it.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Business, staff and schedule data: for as long as the business uses Schedule Me Now, until it is deleted.</li>
        <li>AI help records: 30 days, then deleted automatically.</li>
        <li>Technical request logs: a limited time set by our hosting provider, usually hours to days.</li>
        <li>
          Deleted information is removed from the live database right away. Copies may remain in our providers’ backups
          for a limited time until they are overwritten.
        </li>
      </ul>

      <h2>Getting a copy or deleting data</h2>
      <ul>
        <li>
          <strong>Copy:</strong> admins can download everything the business has stored with <em>Download all data</em> on
          the Admins page.
        </li>
        <li>
          <strong>Delete a worker:</strong> admins can permanently delete a worker, which also removes their sign-in and
          their schedule history, time off, clock-ins and requests.
        </li>
        <li>
          <strong>Start fresh:</strong> admins can remove all workers, shifts, time off, notices and AI records at once,
          keeping admin accounts, settings and the activity log.
        </li>
        <li>
          <strong>Delete the whole business</strong> (including admin accounts, worker sign-ins and the activity log): the
          owner can do this at any time from the Admins page (“Delete this business”), and it takes effect right away. The
          owner can also email us at {email} and we delete it within 30 days.
        </li>
        <li>
          <strong>Staff members:</strong> ask your employer’s admin to correct or delete your information, or contact us
          and we’ll pass your request on.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        All traffic is encrypted. Each business can only reach its own data, every request is checked against the
        signed-in account, and repeated requests are rate-limited. No system is perfectly secure; if we learn of a breach
        that affects your data, we will tell affected business owners promptly.
      </p>

      <h2>Children</h2>
      <p>Schedule Me Now is for workplaces. It is not meant for children under 16.</p>

      <h2>Changes</h2>
      <p>
        If we change this notice, we’ll post the new version here with a new effective date. For important changes we’ll
        tell business owners before they take effect.
      </p>
    </LegalLayout>
  );
}

export function TermsPage() {
  const operator = detail('operator', 'operator name');
  const email = detail('contactEmail', 'contact email');
  return (
    <LegalLayout title="Terms of service">
      <p>
        These terms are an agreement between you and {operator} (“we”, “us”), who runs Schedule Me Now. By creating an
        account or using the service, you agree to them. If you use it for a business, you agree for that business too.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>Give accurate details and keep your password private. You’re responsible for what happens in your account.</li>
        <li>
          The person who creates a business is its owner. The owner is responsible for the admins and staff they invite and
          for removing people who should no longer have access.
        </li>
        <li>Tell us right away if you think someone else has used your account.</li>
      </ul>

      <h2>Your data</h2>
      <ul>
        <li>
          What you enter stays yours. You let us store and process it only to run the service for you, as described in the{' '}
          <Link to="/privacy">Privacy notice</Link>.
        </li>
        <li>
          Businesses must have the right to enter their staff’s information and should tell their staff how it’s used,
          for example by sharing the Privacy notice.
        </li>
        <li>You can download your data or have it deleted at any time, as the Privacy notice explains.</li>
      </ul>

      <h2>Fair use</h2>
      <p>Don’t use Schedule Me Now to:</p>
      <ul>
        <li>break the law or anyone else’s rights;</li>
        <li>get into other businesses’ data or other people’s accounts;</li>
        <li>overload, probe or disrupt the service, or get around its limits or security;</li>
        <li>upload harmful code, or resell the service without our written permission.</li>
      </ul>

      <h2>Scheduling, pay and AI help</h2>
      <ul>
        <li>
          Coverage checks, rule warnings, hours, overtime and pay figures are aids to help you plan. They are not payroll,
          legal or tax advice. You are responsible for your schedules, pay and following employment laws.
        </li>
        <li>
          AI help is optional and off until the owner turns it on. AI answers can be wrong or incomplete: check them before
          you act. It never changes your data by itself.
        </li>
      </ul>

      <h2>The service</h2>
      <ul>
        <li>
          Schedule Me Now is currently free. We may add paid plans later; we’ll tell you before anything you use starts to
          cost money.
        </li>
        <li>
          We work to keep it running and your data safe, but we don’t promise it will always be available or error-free.
          Keep your own copy of important records with <em>Download all data</em>.
        </li>
        <li>We may change or stop features. If we stop the whole service, we’ll give at least 30 days’ notice so you can download your data.</li>
      </ul>

      <h2>Ending</h2>
      <p>
        You can stop using the service at any time. The owner can delete the business from the Admins page, or ask us at {email} to delete it. We may suspend or close
        an account that breaks these terms or puts the service or other users at risk; where we can, we’ll warn you first
        and give you a chance to download your data.
      </p>

      <h2>Disclaimers and limits</h2>
      <p>
        The service is provided “as is”. To the extent the law allows, we disclaim all implied warranties, and we are not
        liable for indirect or consequential losses, such as lost profits, missed shifts or wage claims. Our total
        liability for any claim is limited to the amount you paid us in the 12 months before it (which is zero while the
        service is free) or 100 US dollars, whichever is greater. Nothing here limits rights that the law says can’t be
        limited.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms. We’ll post the new version here with a new effective date and tell business owners of
        important changes before they take effect. If you keep using the service after that, the new terms apply.
      </p>

      <h2>Law</h2>
      <p>These terms are governed by the laws of {detail('governingLaw', 'governing law, e.g. the State of Texas, USA')}.</p>
    </LegalLayout>
  );
}
