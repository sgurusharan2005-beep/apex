/**
 * Account lifecycle for players.
 *
 *   POST /v1/account/delete   { confirm: "DELETE" }  → 200 { deleted: true, cancelled: {...} }
 *
 * The database function apex_delete_my_account() does the real work in one
 * transaction (see migration 012): cancels the player's activity, anonymises
 * the profile, frees the phone number and revokes every session. It returns
 * the storage keys of the player's files, which are deleted from the storage
 * driver (S3 / GCS / disk) afterwards. File deletion is best-effort and logged:
 * the account is already gone, and a leftover file can be cleaned up by ops.
 */
import express from 'express';
import { requireUser, wrap, limiter } from '../../middleware/index.js';
import { badRequest } from '../../lib/errors.js';
import { allowStorageDelete } from '../storage/routes.js';

export function accountRoutes({ db, storage, logger }) {
  const r = express.Router();

  r.post(
    '/delete',
    requireUser,
    limiter({ windowSeconds: 3600, max: 5, keyPrefix: 'acct-del:' }),
    wrap(async (req, res) => {
      if (req.body?.confirm !== 'DELETE') throw badRequest('Send { "confirm": "DELETE" } to delete the account', 'CONFIRM_REQUIRED');
      const result = await db.asUser(req.claims, async (client) => {
        await allowStorageDelete(client); // the account's files are removed below
        const { rows } = await client.query('SELECT public.apex_delete_my_account($1) AS r', ['DELETE']);
        return rows[0].r;
      });

      const keys = result.storage_objects || [];
      const failed = [];
      for (const key of keys) {
        try {
          await storage.remove(key);
        } catch (err) {
          failed.push(key);
          logger.warn('account deletion: could not remove file', { key, err });
        }
      }
      logger.info('account deleted', { user: req.claims.sub, files: keys.length, filesFailed: failed.length });
      res.json({ deleted: true, cancelled: result.cancelled, files_removed: keys.length - failed.length });
    })
  );

  return r;
}
