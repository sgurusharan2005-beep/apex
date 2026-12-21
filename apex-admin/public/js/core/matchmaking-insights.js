const DAY_MS = 24 * 60 * 60 * 1000;

const timestamp = (value) => {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : null;
};

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/**
 * Analyze the outcomes of posts created within a period. No ranking is
 * inferred: these are observed request and match outcomes from the snapshot.
 */
export function summarizeMatchmaking(posts, requests, { days = 30, now = Date.now(), today } = {}) {
  const periodDays = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const cutoff = nowMs - periodDays * DAY_MS;
  const todayKey = today || new Date(nowMs).toISOString().slice(0, 10);
  const cohortPosts = (Array.isArray(posts) ? posts : []).filter((post) => {
    const created = timestamp(post.created_at);
    return created !== null && created >= cutoff && created <= nowMs;
  });
  const postById = new Map(cohortPosts.map((post) => [post.id, post]));
  const cohortRequests = (Array.isArray(requests) ? requests : []).filter((request) => postById.has(request.post_id));
  const requestsByPost = new Map();
  for (const request of cohortRequests) {
    const group = requestsByPost.get(request.post_id) || [];
    group.push(request);
    requestsByPost.set(request.post_id, group);
  }

  const decided = cohortRequests.filter((request) => ['accepted', 'declined'].includes(request.status));
  const accepted = decided.filter((request) => request.status === 'accepted').length;
  const responseTimes = decided
    .map((request) => {
      const created = timestamp(request.created_at);
      const updated = timestamp(request.updated_at);
      return created !== null && updated !== null && updated >= created && updated <= nowMs ? updated - created : null;
    })
    .filter((duration) => duration !== null);
  const postsWithRequests = cohortPosts.filter((post) => (requestsByPost.get(post.id) || []).length > 0);
  const matchedPosts = cohortPosts.filter((post) =>
    post.status === 'matched' || (requestsByPost.get(post.id) || []).some((request) => request.status === 'accepted')
  );
  const pendingOver24h = cohortRequests
    .filter((request) => request.status === 'pending')
    .map((request) => {
      const created = timestamp(request.created_at);
      return created !== null && nowMs - created >= DAY_MS ? { request, post: postById.get(request.post_id), ageHours: Math.floor((nowMs - created) / 3600000) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.ageHours - a.ageHours);
  const unrequestedOpenPosts = cohortPosts
    .filter((post) => {
      const created = timestamp(post.created_at);
      const scheduledDate = String(post.scheduled_date || '').slice(0, 10);
      return post.status === 'open' &&
        created !== null &&
        nowMs - created >= 2 * DAY_MS &&
        scheduledDate >= todayKey &&
        !(requestsByPost.get(post.id) || []).length;
    })
    .sort((a, b) => timestamp(a.created_at) - timestamp(b.created_at));

  const sportIds = [...new Set(cohortPosts.map((post) => post.sport || 'unknown'))];
  const bySport = sportIds.map((sport) => {
    const sportPosts = cohortPosts.filter((post) => (post.sport || 'unknown') === sport);
    const sportPostIds = new Set(sportPosts.map((post) => post.id));
    const sportRequests = cohortRequests.filter((request) => sportPostIds.has(request.post_id));
    const sportDecided = sportRequests.filter((request) => ['accepted', 'declined'].includes(request.status));
    const sportAccepted = sportDecided.filter((request) => request.status === 'accepted').length;
    return {
      sport,
      posts: sportPosts.length,
      requestedPosts: sportPosts.filter((post) => (requestsByPost.get(post.id) || []).length > 0).length,
      matchedPosts: sportPosts.filter((post) =>
        post.status === 'matched' || (requestsByPost.get(post.id) || []).some((request) => request.status === 'accepted')
      ).length,
      requests: sportRequests.length,
      decided: sportDecided.length,
      accepted: sportAccepted,
      acceptanceRate: sportDecided.length ? (sportAccepted / sportDecided.length) * 100 : null
    };
  }).sort((a, b) => b.posts - a.posts || a.sport.localeCompare(b.sport));

  return {
    periodDays,
    postCount: cohortPosts.length,
    requestCount: cohortRequests.length,
    postsWithRequests: postsWithRequests.length,
    matchedPosts: matchedPosts.length,
    decidedRequestCount: decided.length,
    acceptedRequestCount: accepted,
    acceptanceRate: decided.length ? (accepted / decided.length) * 100 : null,
    requestRate: cohortPosts.length ? (postsWithRequests.length / cohortPosts.length) * 100 : null,
    matchRate: cohortPosts.length ? (matchedPosts.length / cohortPosts.length) * 100 : null,
    medianResponseMs: median(responseTimes),
    pendingOver24h,
    unrequestedOpenPosts,
    bySport
  };
}
