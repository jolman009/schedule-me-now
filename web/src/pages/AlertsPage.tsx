import { useEffect, useState } from 'react';
import { errorText, useUi } from '../components/ui';
import { pushState, sendTestAlert, turnOff, turnOn, type PushState } from '../push';

/** What each state means, in plain words. */
const EXPLAIN: Record<Exclude<PushState, 'on' | 'off'>, string> = {
  unsupported: 'This browser can’t show alerts. Try Chrome, Edge, Firefox or Safari, or the app installed on your phone.',
  'ios-home-screen':
    'On iPhone and iPad, alerts work only from the Home Screen app: tap Share, then Add to Home Screen, open Schedule Me Now from there and come back to this page. Needs iOS 16.4 or later.',
  'not-configured': 'Alerts aren’t set up on this server yet.',
  blocked:
    'Alerts are blocked for this site in your browser settings. Allow notifications for this site there (usually the icon next to the address), then reload this page.',
};

/**
 * Alerts on this device: admins choose, per phone or computer, whether to get alerts about new
 * time-off and shift requests, call-outs and open shifts.
 */
export function AlertsPage() {
  const { toast } = useUi();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    pushState()
      .then((s) => !cancelled && setState(s))
      .catch(() => !cancelled && setState('unsupported'));
    return () => {
      cancelled = true;
    };
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const on = () =>
    run(async () => {
      const s = await turnOn();
      setState(s);
      if (s === 'on') toast('success', 'Alerts are on for this device.');
      else if (s === 'off') toast('warning', 'Alerts stay off: the browser didn’t get a yes.');
    });
  const off = () =>
    run(async () => {
      await turnOff();
      setState('off');
      toast('success', 'Alerts are off for this device.');
    });
  const test = () =>
    run(async () => {
      if ((await sendTestAlert()) === 'expired') {
        setState('off');
        toast('warning', 'Alerts had stopped working on this device. Tap “Turn on alerts” to set them up again.');
        return;
      }
      toast('success', 'Test alert sent. It should appear in a few seconds.');
    });

  return (
    <>
      <h1>Alerts on this device</h1>
      <div className="card" style={{ maxWidth: 640 }}>
        <p style={{ marginTop: 0 }}>
          Get an alert on this phone or computer when a worker asks for time off or cancels it, asks to pick up or swap a
          shift, or calls out, and when a shift is left open. Tapping an alert opens the right page.
        </p>
        <p className="muted">
          This is set separately on each device. Signing out turns it off here. Alerts can show workers’ names on your
          lock screen.
        </p>

        {state === null ? (
          <p role="status">Checking this device…</p>
        ) : (
          <>
            <p role="status">
              Status:{' '}
              {state === 'on' ? (
                <span className="badge ok">On</span>
              ) : state === 'off' ? (
                <strong>Off</strong>
              ) : (
                <strong>Not available</strong>
              )}
            </p>
            {state !== 'on' && state !== 'off' && <p className="issue warning">{EXPLAIN[state]}</p>}
            <div className="row">
              {state === 'off' && (
                <button onClick={on} disabled={busy}>
                  {busy ? 'Turning on…' : 'Turn on alerts'}
                </button>
              )}
              {state === 'on' && (
                <>
                  <button onClick={test} disabled={busy}>Send a test alert</button>
                  <button className="secondary" onClick={off} disabled={busy}>Turn off</button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
