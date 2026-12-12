#!/usr/bin/env node
/**
 * Create (or reset the password of) an admin console account.
 *
 *   npm run admin:create -- --email founder@apex.app --name "Founder" --role super_admin
 *   npm run admin:create -- --email ops@apex.app --role operations_admin --password '<12+ chars>'
 *
 *   npm run admin:create -- --email ops@apex.app --reset-two-step   (lost phone: set it up again at next sign-in)
 *
 * Without --password a strong random one is generated and printed ONCE.
 * Roles are the ids in public.admin_roles (super_admin, operations_admin,
 * moderator, turf_manager, finance_admin, marketing_admin, support_admin).
 * Runs with server credentials, so use it for the first Super Admin; after
 * that, Super Admins can manage roles in the console (admin_upsert_admin).
 */
import crypto from 'node:crypto';
import { loadConfig } from '../src/config/index.js';
import { createDb } from '../src/db/pool.js';
import { createLogger } from '../src/lib/logger.js';
import { createAuthService } from '../src/modules/auth/service.js';
import { createTokenService } from '../src/lib/tokens.js';

const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);

async function main() {
  const email = opt('--email');
  const role = opt('--role') || 'super_admin';
  const name = opt('--name') || null;
  let password = opt('--password');
  const resetTwoStep = args.includes('--reset-two-step');
  if (!email) throw new Error('Usage: npm run admin:create -- --email <email> [--name "<name>"] [--role <role_id>] [--password <pw>]');
  if (resetTwoStep) return resetTwoStepOnly(email);
  const generated = !password;
  if (generated) password = crypto.randomBytes(18).toString('base64url');

  const config = loadConfig();
  const logger = createLogger('warn');
  const db = createDb(config.db, logger);
  try {
    const roleRow = (await db.query('SELECT id FROM public.admin_roles WHERE id = $1', [role])).rows[0];
    if (!roleRow) throw new Error(`Unknown role "${role}". See public.admin_roles.`);

    const auth = createAuthService({ db, sms: null, tokens: createTokenService(config.jwt), config, logger });
    const user = await auth.upsertPasswordUser(email, password);
    await db.query(
      `INSERT INTO public.admin_users (user_id, email, full_name, role_id, is_active)
       VALUES ($1, lower($2), $3, $4, TRUE)
       ON CONFLICT (user_id) DO UPDATE SET role_id = EXCLUDED.role_id, is_active = TRUE,
         full_name = coalesce(EXCLUDED.full_name, public.admin_users.full_name)`,
      [user.id, email.trim(), name, role]
    );
    console.log(`${user.created ? 'Created' : 'Updated'} admin ${email} (${role}).`);
    if (generated) console.log(`Temporary password (shown once): ${password}`);
  } finally {
    await db.end();
  }
}

/** Remove two-step verification only; the password and role stay as they are */
async function resetTwoStepOnly(email) {
  const config = loadConfig();
  const db = createDb(config.db, createLogger('warn'));
  try {
    const auth = createAuthService({ db, sms: null, tokens: createTokenService(config.jwt), config, logger: createLogger('warn') });
    await auth.resetMfa(email);
    console.log(`Two-step verification removed for ${email}; its sessions were ended. It is set up again at the next sign-in.`);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
