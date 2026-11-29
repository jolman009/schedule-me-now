/**
 * Create an admin (supervisor) account from the command line — or reset one with --reset.
 * Use this when no one can sign in. Prints a one-time temporary password that must be
 * changed at first sign-in. Never deletes anything.
 *
 *   DATABASE_URL="<connection string>" npm run admin:create -w server -- --email you@example.com --name "Your Name"
 *   DATABASE_URL="<connection string>" npm run admin:create -w server -- --email you@example.com --reset
 */
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { parseArgs } from 'node:util';
import { temporaryPassword } from '../src/passwords';

const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, reset: { type: 'boolean', default: false } },
});
const email = values.email?.trim().toLowerCase();
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Usage: npm run admin:create -w server -- --email you@example.com --name "Your Name" [--reset]');
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const existing = await prisma.user.findUnique({ where: { email } });
  const password = temporaryPassword();
  const passwordHash = await bcrypt.hash(password, 10);
  if (existing && !values.reset) {
    console.error(`${email} already has a login. Add --reset to give it a new temporary password.`);
    process.exit(1);
  }
  if (!existing && values.reset) {
    console.error(`No login found for ${email}.`);
    process.exit(1);
  }
  if (existing) {
    if (existing.role !== 'SUPERVISOR') {
      console.error(`${email} is a worker login, not an admin. Reset it from the Workers page instead.`);
      process.exit(1);
    }
    await prisma.user.update({
      where: { id: existing.id },
      data: { passwordHash, mustChangePassword: true, passwordChangedAt: new Date() },
    });
  } else {
    const name = values.name?.trim();
    if (!name) {
      console.error('Add --name "Your Name" for a new admin.');
      process.exit(1);
    }
    await prisma.user.create({ data: { email, name, role: 'SUPERVISOR', passwordHash, mustChangePassword: true } });
  }
  await prisma.auditLog.create({
    data: {
      userEmail: 'command line',
      action: existing ? 'admin.password_reset' : 'admin.create',
      entityType: 'User',
      entityId: email,
      summary: existing ? `Reset password for admin ${email} (command line)` : `Created admin account ${email} (command line)`,
    },
  });
  console.log(`${existing ? 'Reset' : 'Created'} admin ${email}`);
  console.log(`Temporary password (shown once): ${password}`);
  console.log('Sign in with it; you will be asked to choose your own password.');
} finally {
  await prisma.$disconnect();
}
