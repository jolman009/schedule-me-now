// Switch the Prisma datasource provider to PostgreSQL for production deploys.
import { readFileSync, writeFileSync } from 'node:fs';
const path = new URL('../prisma/schema.prisma', import.meta.url);
const src = readFileSync(path, 'utf8');
const out = src.replace(/provider = "sqlite"/, 'provider = "postgresql"');
writeFileSync(path, out);
console.log(out === src ? 'Already PostgreSQL (or provider not found).' : 'Prisma provider set to postgresql.');
