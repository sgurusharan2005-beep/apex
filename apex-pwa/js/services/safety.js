/**
 * APEX Safety & Trust Services (Group X)
 * 
 * Implements:
 * - X1: Block User
 * - X2: Report User
 * - X3: Unmatch
 * - X4: Delete Account
 * - X5: No-show Reporting
 * - X6: Safety Reminder Component
 */

import { syncMatchToLocal, cancelMatchCloud } from './matches.js';
import { getApiClient, getSupabase, mutateWithTimeout } from '../db.js';
import { getCurrentUser, signOut, isDemoMode } from '../auth.js';
import { createNotification } from './notifications.js';

const LOCAL_BLOCKED_KEY = 'apex_local_blocked_users';
const LOCAL_REPORTS_KEY = 'apex_local_reports';

function getBlockedList() {
  try {
    const raw = localStorage.getItem(LOCAL_BLOCKED_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveBlockedList(list) {
  try {
    localStorage.setItem(LOCAL_BLOCKED_KEY, JSON.stringify(list));
  } catch (e) {}
}

/**
 * X1: Block a user
 */
export async function blockUser(targetUserId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to block a user.');
  if (user.id === targetUserId) throw new Error('Cannot block yourself.');

  const list = getBlockedList();
  if (!list.includes(targetUserId)) {
    list.push(targetUserId);
    saveBlockedList(list);
  }

  const sb = getApiClient();
  if (sb) {
    try {
      const { error: rpcErr } = await mutateWithTimeout({
        table: 'blocked_users',
        mutationName: `rpc_block_user_${targetUserId}`,
        mutateFn: (client) => client.rpc('rpc_block_user', { p_target_id: targetUserId })
      });

      if (rpcErr) {
        await mutateWithTimeout({
          table: 'blocked_users',
          mutationName: 'blockUser',
          mutateFn: (client) =>
            client.from('blocked_users').insert({
              user_id: user.id,
              blocked_user_id: targetUserId,
              created_at: new Date().toISOString()
            })
        });
      }
    } catch (e) {}
  }

  return { success: true, blockedUserId: targetUserId };
}

/**
 * X1: Unblock a user
 */
export async function unblockUser(targetUserId) {
  const list = getBlockedList().filter((id) => id !== targetUserId);
  saveBlockedList(list);
  return { success: true };
}

/**
 * X1: Check if user is blocked
 */
export function isUserBlocked(targetUserId) {
  return getBlockedList().includes(targetUserId);
}

/**
 * X1: Get all blocked user IDs
 */
export function getBlockedUsers() {
  return getBlockedList();
}

/**
 * X2: Report a user
 */
export async function reportUser({ targetUserId, reason, details = '' }) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to report a user.');
  if (user.id === targetUserId) throw new Error('Cannot report yourself.');

  const validReasons = ['no_show', 'inappropriate_behavior', 'fake_profile', 'harassment', 'other'];
  if (!reason || !validReasons.includes(reason)) {
    throw new Error('Please select a valid report reason.');
  }

  const report = {
    id: `rep-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    reporter_id: user.id,
    reported_user_id: targetUserId,
    reason,
    details: (details || '').trim().slice(0, 1000),
    created_at: new Date().toISOString()
  };

  try {
    const raw = localStorage.getItem(LOCAL_REPORTS_KEY);
    const reports = raw ? JSON.parse(raw) : [];
    reports.push(report);
    localStorage.setItem(LOCAL_REPORTS_KEY, JSON.stringify(reports));
  } catch (e) {}

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'reports',
        mutationName: 'reportUser',
        mutateFn: (client) =>
          client.from('reports').insert({
            reporter_id: user.id,
            reported_user_id: targetUserId,
            reason,
            details: report.details
          })
      });
    } catch (e) {}
  }

  return { success: true, reportId: report.id };
}

/**
 * X3: Unmatch an active match
 */
export async function unmatch(matchId, reason = 'Unmatched by player') {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to unmatch.');

  // Cloud: one database function checks and cancels; the opponent is notified
  // by the database. Throws if the match could not be cancelled.
  if (getSupabase() && !isDemoMode()) {
    await cancelMatchCloud(matchId, reason);
    return { success: true, matchId, status: 'cancelled' };
  }

  // Update match status to cancelled
  await syncMatchToLocal(matchId);
  const localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
  const match = localMatches.find((m) => m.id === matchId);
  if (!match) throw new Error('Match not found.');
  if (match.player1_id !== user.id && match.player2_id !== user.id) {
    throw new Error('Unauthorized: You are not part of this match.');
  }
  if (match.status !== 'active') {
    throw new Error('Only active matches can be cancelled.');
  }
  if (match.result_status === 'disputed') {
    throw new Error('This result is under review by APEX and cannot be cancelled.');
  }

  match.status = 'cancelled';
  match.cancelled_by_id = user.id;
  match.cancellation_reason = reason;
  localStorage.setItem('apex_local_matches', JSON.stringify(localMatches));

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'matches',
        mutationName: `unmatch_${matchId}`,
        mutateFn: (client) =>
          client
            .from('matches')
            .update({ status: 'cancelled' })
            .eq('id', matchId)
      });
    } catch (e) {}
  }

  const opponentId = match.player1_id === user.id ? match.player2_id : match.player1_id;
  try {
    await createNotification({
      userId: opponentId,
      type: 'match_cancelled',
      title: 'Match cancelled',
      body: `Your ${match.sport} match was cancelled by your opponent.`,
      data: { match_id: matchId }
    });
  } catch (e) {}

  return { success: true, matchId, status: 'cancelled' };
}

/**
 * X4: Delete the current account.
 *
 * Live: POST /v1/account/delete. The backend cancels the player's open posts,
 * requests, matches and upcoming bookings, anonymises the profile, frees the
 * phone number, revokes every session and deletes their files. If the server
 * refuses, this THROWS: the player must never be told an account was deleted
 * when it wasn't.
 * Demo: clears this browser's data for the player.
 * `confirm` must be the literal "DELETE" (typed by the player).
 */
export async function deleteAccount(confirm) {
  if (confirm !== 'DELETE') throw new Error('Type DELETE to confirm.');
  const user = await getCurrentUser();
  if (!user) throw new Error('No active user to delete.');

  const sb = getApiClient();
  if (sb) {
    const { error } = await sb.request('/v1/account/delete', { body: { confirm: 'DELETE' } });
    if (error) throw new Error(error.message || 'Could not delete your account. Please try again.');
  }

  // Local copies of this player's data
  localStorage.removeItem(`apex_profile_${user.id}`);
  localStorage.removeItem('apex_test_session');
  sessionStorage.clear();

  // The server already revoked every session; this clears the local one
  await signOut().catch(() => {});
  return { success: true };
}

/**
 * X5: Report No-show for a scheduled match
 */
export async function reportNoShow(matchId, opponentId) {
  return reportUser({
    targetUserId: opponentId,
    reason: 'no_show',
    details: `Opponent did not show up for match ${matchId}`
  });
}

/**
 * X6: Safety reminder banner HTML
 */
export function renderSafetyBanner() {
  return `
    <div class="chat-safety-banner" style="background: var(--surface); border: 2px solid var(--outline); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; display: flex; align-items: flex-start; gap: 8px; font-size: 0.76rem; color: var(--muted); box-shadow: 2px 2px 0 var(--outline);">
      <span style="font-size: 1rem; line-height: 1;">🛡️</span>
      <div>
        <strong style="color: var(--text); font-family: var(--font-heading);">Play Safely:</strong>
        Meet in public sports venues, bring your own gear, and confirm match scores right after play.
      </div>
    </div>
  `;
}
