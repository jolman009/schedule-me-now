/**
 * Seed (local development and tests only): a "Demo Business" with 1 admin, 8 workers
 * (each with a sign-in), default shift templates, and two weeks of schedules starting
 * with the CURRENT week (so the app opens on real data).
 *
 *  - Week 1 has ONE intentional gap: Wednesday 4pm–12am is left unassigned.
 *  - Week 1 has ONE early start: Ben's Tuesday 12am shift starts Monday 8pm.
 *  - Week 2 is fully staffed → shows 100% coverage.
 *
 * Sign-in is handled by Supabase Auth. Demo accounts get placeholder Supabase user ids
 * ("demo-auth-<name>"), which the tests use to sign in with locally made tokens.
 * They can't sign in to a real Supabase project.
 */
import { PrismaClient } from '@prisma/client';
import { DEFAULT_RULES, DEFAULT_SHIFT_TEMPLATES, SITE_TZ, addDays, generateWeek, localWallToUtc, usFederalHolidays, weekStartMonday } from '@shift/core';

const prisma = new PrismaClient();
const tz = process.env.SITE_TZ ?? SITE_TZ;
export const DEMO_ORG_ID = 'org_demo';
export const demoAuthId = (key: string) => `demo-auth-${key}`;

const WORKERS = [
  { key: 'alice', name: 'Alice Johnson', phone: '555-0101', color: '#bfdbfe', maxWeeklyHours: 40, availability: [1, 2, 3, 4, 5].map((d) => ({ dayOfWeek: d, startTime: '07:00', endTime: '17:00' })) },
  // Ben prefers nights: windows start at 8pm and wrap to 9am the next day.
  { key: 'ben', name: 'Ben Okafor', phone: '555-0102', color: '#ddd6fe', maxWeeklyHours: 40, availability: [1, 2, 3, 4, 5].map((d) => ({ dayOfWeek: d, startTime: '20:00', endTime: '09:00' })) },
  { key: 'carlos', name: 'Carlos Ruiz', phone: '555-0103', color: '#bbf7d0', maxWeeklyHours: 32, availability: [] },
  { key: 'dana', name: 'Dana Lee', phone: '555-0104', color: '#fde68a', maxWeeklyHours: 32, availability: [] },
  { key: 'evan', name: 'Evan Brooks', phone: '555-0105', color: '#fbcfe8', maxWeeklyHours: 40, availability: [] },
  { key: 'fiona', name: 'Fiona Chen', phone: '555-0106', color: '#a5f3fc', maxWeeklyHours: 40, availability: [] },
  { key: 'grace', name: 'Grace Patel', phone: '555-0107', color: '#fed7aa', maxWeeklyHours: 24, availability: [] },
  { key: 'hank', name: 'Hank Miller', phone: '555-0108', color: '#e2e8f0', maxWeeklyHours: 40, availability: [] },
];

/** templateId -> worker key */
const ROSTER: Record<string, string> = {
  'mon-day': 'alice', 'mon-eve': 'carlos',
  'tue-night': 'ben', 'tue-day': 'alice', 'tue-eve': 'carlos',
  'wed-night': 'ben', 'wed-day': 'alice', 'wed-eve': 'dana',
  'thu-night': 'ben', 'thu-day': 'alice', 'thu-eve': 'dana',
  'fri-night': 'ben', 'fri-day': 'alice', 'fri-eve': 'dana',
  'sat-night': 'evan', 'sat-day': 'fiona', 'sat-overnight': 'evan',
  'sun-day': 'fiona', 'sun-overnight': 'grace',
};

/**
 * The seed DELETES ALL DATA. Refuse to run against anything but a local database
 * unless the person explicitly confirms with SEED_CONFIRM=yes.
 */
/** Returns true when seeding a local database (dev/test). */
function assertSafeTarget(): boolean {
  const url = process.env.DATABASE_URL ?? '';
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    /* not a URL */
  }
  const local = ['localhost', '127.0.0.1', '::1', 'db', 'postgres'].includes(host);
  if (!local && process.env.SEED_CONFIRM !== 'yes') {
    console.error(
      `Refusing to seed ${host || 'this database'}: the seed deletes ALL data.\n` +
        `If this is a brand-new database, re-run with SEED_CONFIRM=yes.`,
    );
    process.exit(1);
  }
  return local;
}

async function main() {
  assertSafeTarget();
  // Deleting the businesses removes everything that belongs to them (cascade).
  await prisma.organization.deleteMany();

  // The demo keeps Monday weeks (the tests are built around them); real businesses default to Sunday.
  const org = await prisma.organization.create({ data: { id: DEMO_ORG_ID, name: 'Demo Business', timezone: tz, weekStartsOn: 1 } });
  const organizationId = org.id;
  await prisma.setting.create({ data: { organizationId, key: 'rules', value: JSON.stringify(DEFAULT_RULES) } });
  const year = new Date().getFullYear();
  await prisma.holiday.createMany({
    data: [year - 1, year, year + 1].flatMap(usFederalHolidays).map((h) => ({ ...h, organizationId })),
  });

  for (const t of DEFAULT_SHIFT_TEMPLATES) {
    await prisma.shiftTemplate.create({
      data: {
        id: t.id,
        organizationId,
        name: t.name!,
        dayOfWeek: t.dayOfWeek,
        startTime: t.startTime,
        durationMinutes: t.durationMinutes,
        crossesMidnight: t.crossesMidnight,
        earlyStartAllowed: t.earlyStartAllowed ?? false,
        maxEarlyStartMinutes: t.maxEarlyStartMinutes ?? 240,
      },
    });
  }

  // The demo accounts have no real Supabase sign-in, so nobody can sign in as them.
  // To explore the demo yourself, set SEED_OWNER_EMAIL to your own email: that account
  // becomes the demo's owner, linked the first time you sign up with that (verified) email.
  const ownerEmail = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase() || null;
  const supervisor = await prisma.user.create({
    data: {
      organizationId,
      authUserId: demoAuthId('supervisor'),
      email: 'supervisor@example.com',
      name: 'Sam Supervisor',
      role: 'SUPERVISOR',
      isOwner: !ownerEmail,
    },
  });
  if (ownerEmail) {
    await prisma.user.create({
      data: { organizationId, email: ownerEmail, name: ownerEmail.split('@')[0], role: 'SUPERVISOR', isOwner: true },
    });
  }

  const workerIds: Record<string, string> = {};
  for (const w of WORKERS) {
    const email = `${w.key}@example.com`;
    const worker = await prisma.worker.create({
      data: {
        organizationId,
        name: w.name,
        phone: w.phone,
        email,
        color: w.color,
        maxWeeklyHours: w.maxWeeklyHours,
        availability: { create: w.availability },
        // Hourly wages for the demo ($18.00, $18.50, … by roster order).
        wageRates: { create: { organizationId, cents: 1800 + 50 * WORKERS.indexOf(w), effectiveFrom: '2020-01-01' } },
      },
    });
    workerIds[w.key] = worker.id;
    await prisma.user.create({
      data: { organizationId, authUserId: demoAuthId(w.key), email, name: w.name, role: 'WORKER', workerId: worker.id },
    });
  }

  const week1 = weekStartMonday(new Date(), tz);
  const week2 = addDays(week1, 7, tz);

  // Hank has time off during week 2 (so he's filtered out of replacement lists then).
  await prisma.timeOff.create({
    data: {
      organizationId,
      workerId: workerIds.hank,
      startUtc: localWallToUtc(addDays(week2, 2, tz), 0, tz),
      endUtc: localWallToUtc(addDays(week2, 4, tz), 0, tz),
      reason: 'Vacation',
    },
  });

  const templates = DEFAULT_SHIFT_TEMPLATES;

  // The previous Sunday's 8pm–8am shift covers week 1's Monday 12am–8am, so seed just that one.
  const week0 = addDays(week1, -7, tz);
  const prevSun = generateWeek(templates, week0, tz).find((s) => s.templateId === 'sun-overnight')!;
  const prevShift = await prisma.shift.create({
    data: { organizationId, templateId: prevSun.templateId, name: prevSun.name, weekStart: week0, localDate: prevSun.localDate, startUtc: prevSun.startUtc, endUtc: prevSun.endUtc },
  });
  await prisma.assignment.create({ data: { organizationId, shiftId: prevShift.id, workerId: workerIds.grace } });

  for (const [weekIndex, monday] of [week1, week2].entries()) {
    for (const inst of generateWeek(templates, monday, tz)) {
      const shift = await prisma.shift.create({
        data: {
          organizationId,
          templateId: inst.templateId,
          name: inst.name,
          weekStart: monday,
          localDate: inst.localDate,
          startUtc: inst.startUtc,
          endUtc: inst.endUtc,
        },
      });
      const isGap = weekIndex === 0 && inst.templateId === 'wed-eve';
      if (isGap) {
        await prisma.shift.update({ where: { id: shift.id }, data: { notes: 'Seeded intentional gap: unfilled' } });
        continue;
      }
      const isEarly = weekIndex === 0 && inst.templateId === 'tue-night';
      await prisma.assignment.create({
        data: {
          organizationId,
          shiftId: shift.id,
          workerId: workerIds[ROSTER[inst.templateId]],
          // Monday 8pm = 4 hours before the official Tuesday 12am start.
          actualStartUtc: isEarly ? localWallToUtc(monday, 20 * 60, tz) : null,
          earlyStartReason: isEarly ? 'Arrived early to cover handoff' : '',
        },
      });
    }
  }

  await prisma.auditLog.create({
    data: {
      organizationId,
      userId: supervisor.id,
      userEmail: 'system',
      action: 'seed',
      entityType: 'Database',
      entityId: '-',
      summary: `Seeded 8 workers and schedules for weeks of ${week1} and ${week2}`,
    },
  });
  console.log(`Seeded weeks ${week1} (with 1 gap + 1 early start) and ${week2} (fully covered).`);
  console.log('Demo Business: supervisor@example.com (admin), alice@example.com … hank@example.com (workers)');
  console.log(
    ownerEmail
      ? `Sign up with ${ownerEmail} to open the Demo Business as its owner.`
      : 'The demo accounts can’t sign in. Re-run with SEED_OWNER_EMAIL=you@example.com to open the demo yourself.',
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
