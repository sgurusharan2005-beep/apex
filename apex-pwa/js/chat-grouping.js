/** Which messages sit together in one visual group (pure logic, no imports). */
const GAP_MS = 5 * 60 * 1000;

function together(a, b) {
  if (!a || !b || a.sender_id !== b.sender_id) return false;
  if ((a._status && a._status !== 'sent') || (b._status && b._status !== 'sent')) return false;
  const x = new Date(a.created_at);
  const y = new Date(b.created_at);
  return y - x < GAP_MS && x.toDateString() === y.toDateString();
}

export function groupPosition(msgs, i) {
  return { first: !together(msgs[i - 1], msgs[i]), last: !together(msgs[i], msgs[i + 1]) };
}
