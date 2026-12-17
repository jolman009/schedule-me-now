import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { fmt } from '../time';
import { Modal } from './ui';

/** One Activity log entry, as /api/admin/activity returns it. */
export interface ActivityEntry {
  id: string;
  createdAt: string;
  who: string;
  userId: string | null;
  userEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  before: unknown;
  after: unknown;
}

/** Plain words for each kind of change (falls back to the code). */
const ACTION_TEXT: Record<string, string> = {
  'timeoff.request': 'Asked for time off',
  'timeoff.cancel': 'Cancelled the request',
  'timeoff.approve': 'Approved',
  'timeoff.deny': 'Denied',
  'timeoff.create': 'Added time off',
  'timeoff.delete': 'Removed time off',
  'shiftrequest.pickup': 'Asked to pick up',
  'shiftrequest.swap': 'Asked to swap',
  'shiftrequest.accept': 'Coworker accepted',
  'shiftrequest.decline': 'Coworker declined',
  'shiftrequest.cancel': 'Cancelled the request',
  'shiftrequest.approve': 'Approved',
  'shiftrequest.deny': 'Denied',
  'punch.clock_in': 'Clocked in',
  'punch.break_start': 'Started a break',
  'punch.break_end': 'Ended a break',
  'punch.clock_out': 'Clocked out',
  'punch.session.add': 'Clock-in added by an admin',
  'punch.session.fix': 'Clock-in fixed by an admin',
  'punch.session.remove': 'Clock-in removed by an admin',
  'shift.create': 'Shift added',
  'shift.update': 'Shift changed',
  'shift.delete': 'Shift deleted',
  'assignment.create': 'Worker put on a shift',
  'assignment.update': 'Assignment changed',
  'assignment.delete': 'Worker taken off a shift',
  'assignment.callout': 'Call-out',
  'assignment.swap': 'Shifts swapped',
  'week.generate': 'Week built from templates',
  'template.create': 'Template added',
  'template.update': 'Template changed',
  'template.deactivate': 'Template turned off',
  'worker.create': 'Worker added',
  'worker.update': 'Worker changed',
  'worker.deactivate': 'Worker turned off',
  'worker.wage': 'Pay rate set',
  'worker.wage.remove': 'Pay rate removed',
  'worker.self_update': 'Worker updated their profile',
  'user.invite': 'Worker invited',
  'user.delete': 'Worker sign-in removed',
  'user.password_reset': 'Password reset sent',
  'admin.invite': 'Admin invited',
  'admin.delete': 'Admin removed',
  'admin.password_reset': 'Admin password reset sent',
  'settings.update': 'Rules changed',
  'business.update': 'Business settings changed',
  'holiday.save': 'Holiday saved',
  'holiday.us': 'US holidays added',
  'holiday.remove': 'Holiday removed',
  'position.create': 'Position added',
  'position.update': 'Position changed',
  'data.export': 'Downloaded all data',
  'data.reset': 'Started fresh (removed all workers and schedules)',
};
export const actionText = (action: string) => ACTION_TEXT[action] ?? action;

type Entity = 'TimeOff' | 'ShiftRequest' | 'TimePunch';

function HistoryList({ entityType, entityId }: { entityType: Entity; entityId: string }) {
  const q = useQuery({
    queryKey: ['audit', 'history', entityType, entityId],
    queryFn: () => api<{ entries: ActivityEntry[] }>(`/admin/activity/history?${new URLSearchParams({ entityType, entityId })}`),
  });
  if (q.isLoading) return <p role="status">Loading…</p>;
  if (q.isError) return <p className="issue error" role="alert">{(q.error as Error).message}</p>;
  const entries = q.data?.entries ?? [];
  if (!entries.length) return <p className="muted">No changes recorded yet. Changes made before the Activity log started aren’t listed.</p>;
  return (
    <ol className="history">
      {entries.map((e) => (
        <li key={e.id}>
          <strong>{actionText(e.action)}</strong> <span className="muted">· {e.who} · {fmt(e.createdAt)}</span>
          <br />
          {e.summary}
        </li>
      ))}
    </ol>
  );
}

/** A small "History" button that lists every change made to one request or clock-in, oldest first. */
export function HistoryButton({ entityType, entityId, label }: { entityType: Entity; entityId: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="secondary small" onClick={() => setOpen(true)} aria-label={`History of ${label}`}>
        History
      </button>
      {open && (
        <Modal title={`History: ${label}`} onClose={() => setOpen(false)}>
          <HistoryList entityType={entityType} entityId={entityId} />
        </Modal>
      )}
    </>
  );
}
