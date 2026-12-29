import { randomBytes, scryptSync } from 'node:crypto';

const password = process.argv[2];
if (password === undefined || password === '') {
  console.error("Usage: node scripts/hash-password.mjs '<password>'");
  process.exit(1);
}
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 32).toString('hex');
console.log(`scrypt$${salt.toString('hex')}$${hash}$`);
