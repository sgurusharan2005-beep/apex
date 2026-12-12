/**
 * Role-based access control for the admin UI.
 *
 * IMPORTANT: this only drives what the UI shows. The real enforcement is
 * server-side (has_admin_permission() in sql/migrations/02_admin_panel.sql).
 * Keep ROLES in sync with the admin_roles seed in that migration.
 */

export const PERMISSIONS = {
  'dashboard.view': 'View dashboard',
  'players.read': 'View players',
  'players.pii': 'See full phone numbers',
  'players.write': 'Verify / suspend players, add notes',
  'players.ban': 'Ban and un-ban players',
  'sports.read': 'View sports configuration',
  'matchmaking.read': 'View posts, requests and queue',
  'matchmaking.write': 'Cancel posts, edit matching settings',
  'matches.read': 'View matches',
  'matches.write': 'Cancel and resolve matches',
  'ratings.read': 'View ratings and leaderboards',
  'ratings.request': 'Request rating corrections',
  'ratings.approve': 'Approve rating corrections',
  'ratings.adjust': 'Add or subtract Elo directly (Super Admin)',
  'turfs.read': 'View venues and bookings',
  'turfs.write': 'Create and edit venues',
  'bookings.write': 'Cancel bookings',
  'partners.read': 'View venue partners and their documents',
  'partners.review': 'Approve, reject and suspend venue partners',
  'safety.read': 'View reports and blocks',
  'safety.write': 'Handle reports, warn players',
  'comms.send': 'Send announcements',
  'analytics.view': 'View analytics',
  'finance.read': 'View payments and revenue',
  'finance.refund': 'Issue refunds',
  'audit.read': 'View audit log',
  'admins.manage': 'Manage admin team',
  'settings.write': 'Change system settings'
};

export const ROLES = {
  super_admin: { name: 'Super Admin', description: 'Complete system access', permissions: ['*'] },
  operations_admin: {
    name: 'Operations Admin',
    description: 'Players, matchmaking, matches',
    permissions: ['dashboard.view', 'players.read', 'players.write', 'sports.read', 'matchmaking.read', 'matchmaking.write',
      'matches.read', 'matches.write', 'ratings.read', 'ratings.request', 'turfs.read', 'partners.read', 'analytics.view', 'safety.read']
  },
  moderator: {
    name: 'Moderator',
    description: 'Reports, safety and player enforcement',
    permissions: ['dashboard.view', 'players.read', 'players.write', 'players.ban', 'safety.read', 'safety.write',
      'matches.read', 'ratings.read']
  },
  turf_manager: {
    name: 'Turf Manager',
    description: 'Venues and bookings',
    permissions: ['dashboard.view', 'turfs.read', 'turfs.write', 'bookings.write', 'players.read', 'partners.read', 'partners.review']
  },
  finance_admin: {
    name: 'Finance Admin',
    description: 'Payments and revenue',
    permissions: ['dashboard.view', 'finance.read', 'finance.refund', 'analytics.view', 'turfs.read']
  },
  marketing_admin: {
    name: 'Marketing Admin',
    description: 'Campaigns and notifications',
    permissions: ['dashboard.view', 'comms.send', 'analytics.view', 'sports.read']
  },
  support_admin: {
    name: 'Support Admin',
    description: 'Tickets and player help',
    permissions: ['dashboard.view', 'players.read', 'matches.read', 'safety.read', 'turfs.read', 'partners.read']
  }
};

export function hasPermission(admin, perm) {
  if (!admin || !perm) return false;
  const perms = admin.permissions || [];
  return perms.includes('*') || perms.includes(perm);
}

/**
 * Navigation registry. `status`:
 *   live    – fully working against real data
 *   planned – page explains what it needs; no fake controls
 */
export const NAV = [
  { group: 'Overview' },
  { route: 'dashboard', label: 'Dashboard', icon: 'grid', perm: 'dashboard.view', status: 'live' },
  { route: 'analytics', label: 'Analytics', icon: 'chart', perm: 'analytics.view', status: 'live' },
  { group: 'Players & Play' },
  { route: 'players', label: 'Players', icon: 'users', perm: 'players.read', status: 'live' },
  { route: 'sports', label: 'Sports', icon: 'trophy', perm: 'sports.read', status: 'live' },
  { route: 'matchmaking', label: 'Matchmaking', icon: 'shuffle', perm: 'matchmaking.read', status: 'live' },
  { route: 'matches', label: 'Matches', icon: 'swords', perm: 'matches.read', status: 'live' },
  { route: 'ratings', label: 'Ratings & Leaderboard', icon: 'medal', perm: 'ratings.read', status: 'live' },
  { group: 'Venues' },
  { route: 'partners', label: 'Venue Partners', icon: 'building', perm: 'partners.read', status: 'live' },
  { route: 'turfs', label: 'Turfs & Bookings', icon: 'pin', perm: 'turfs.read', status: 'live' },
  { group: 'Trust & Comms' },
  { route: 'safety', label: 'Reports & Safety', icon: 'shield', perm: 'safety.read', status: 'live' },
  { route: 'communication', label: 'Announcements', icon: 'bell', perm: 'comms.send', status: 'live' },
  { group: 'Revenue' },
  { route: 'payments', label: 'Payments', icon: 'wallet', perm: 'finance.read', status: 'live' },
  { route: 'subscriptions', label: 'Subscriptions', icon: 'star', perm: 'finance.read', status: 'planned' },
  { route: 'tournaments', label: 'Tournaments', icon: 'flag', perm: 'dashboard.view', status: 'planned' },
  { route: 'marketing', label: 'Marketing', icon: 'megaphone', perm: 'comms.send', status: 'planned' },
  { route: 'support', label: 'Support', icon: 'help', perm: 'dashboard.view', status: 'planned' },
  { group: 'System' },
  { route: 'audit', label: 'Audit Log', icon: 'list', perm: 'audit.read', status: 'live' },
  { route: 'settings', label: 'Settings & Roles', icon: 'gear', perm: 'dashboard.view', status: 'live' }
];

export function visibleNav(admin) {
  const out = [];
  let pendingGroup = null;
  NAV.forEach((item) => {
    if (item.group) {
      pendingGroup = item;
      return;
    }
    if (!hasPermission(admin, item.perm)) return;
    if (pendingGroup) {
      out.push(pendingGroup);
      pendingGroup = null;
    }
    out.push(item);
  });
  return out;
}
