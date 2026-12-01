/**
 * Settings: my access, roles & permission matrix, admin team, system health.
 */

import { api, can, getAdmin, mutate } from '../core/store.js';
import { esc, fmtDateTime } from '../core/format.js';
import { pageHeader, badge, notice, modal, toast } from '../ui/components.js';
import { ROLES, PERMISSIONS, hasPermission } from '../core/rbac.js';

export async function render(el, ctx) {
  const me = getAdmin();
  const mode = api().mode;
  const roleIds = Object.keys(ROLES);

  el.innerHTML = `
    ${pageHeader('Settings & roles', 'Access control, admin team and system status')}
    <section class="grid-2">
      <article class="card">
        <h2 class="card-title">My access</h2>
        <dl class="kv"><dt>Name</dt><dd>${esc(me.full_name || '—')}</dd><dt>Email</dt><dd>${esc(me.email)}</dd><dt>Role</dt><dd>${esc(me.role_name)}</dd>
          <dt>Session</dt><dd>Signs out after 30 minutes of inactivity</dd></dl>
        <p class="small">${Object.keys(PERMISSIONS).filter((p) => hasPermission(me, p)).map((p) => `<span class="chip">${esc(p)}</span>`).join('')}</p>
      </article>
      <article class="card" id="health"><h2 class="card-title">System health</h2><p class="muted">Checking…</p></article>
    </section>

    <section class="card">
      <h2 class="card-title">Role permissions</h2>
      <p class="muted small">Enforced on the server by <code>has_admin_permission()</code>. The menu only hides what a role cannot use.</p>
      <div class="table-scroll"><table class="dt matrix"><thead><tr><th>Permission</th>${roleIds.map((r) => `<th class="center">${esc(ROLES[r].name)}</th>`).join('')}</tr></thead><tbody>
        ${Object.entries(PERMISSIONS).map(([p, label]) => `<tr><td><b>${esc(label)}</b><br><small class="mono muted">${esc(p)}</small></td>${roleIds.map((r) => `<td class="center">${hasPermission({ permissions: ROLES[r].permissions }, p) ? '<span class="yes" aria-label="Yes">●</span>' : '<span class="no" aria-label="No">–</span>'}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>
    </section>

    <section class="card" id="team">
      <h2 class="card-title">Admin team</h2>
      ${mode === 'demo'
        ? notice('Demo mode has no real admin accounts: switch roles by signing out and choosing another role. With Supabase, Super Admins manage the team here.', 'info')
        : can('admins.manage') ? '<p class="muted">Loading…</p>' : '<p class="muted">Only Super Admins can view and manage the admin team.</p>'}
    </section>`;

  api().health().then((checks) => {
    const h = el.querySelector('#health');
    if (h) h.innerHTML = `<h2 class="card-title">System health</h2><ul class="health">${checks.map((c) => `<li>${badge(c.status, c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'Check' : 'Down')}<span><b>${esc(c.name)}</b><small>${esc(c.detail)}</small></span></li>`).join('')}</ul>`;
  }).catch((e) => {
    const h = el.querySelector('#health p');
    if (h) h.textContent = e.message;
  });

  if (mode === 'supabase' && can('admins.manage')) loadTeam(el.querySelector('#team'), ctx, me);
}

async function loadTeam(host, ctx, me) {
  try {
    const admins = await api().listAdmins();
    host.innerHTML = `
      <header class="card-head"><h2>Admin team</h2><button class="btn btn-sm btn-primary" data-add>Add / change admin</button></header>
      <table class="dt"><thead><tr><th>Admin</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Added</th></tr></thead><tbody>
      ${admins.map((a) => `<tr><td><b>${esc(a.full_name || '—')}</b><br><small class="muted">${esc(a.email)}</small>${a.user_id === me.user_id ? ' ' + badge('info', 'You') : ''}</td>
        <td>${esc(ROLES[a.role_id]?.name || a.role_id)}</td><td>${badge(a.is_active ? 'active' : 'cancelled', a.is_active ? 'Active' : 'Disabled')}</td>
        <td>${esc(fmtDateTime(a.last_login_at))}</td><td>${esc(fmtDateTime(a.created_at))}</td></tr>`).join('')}
      </tbody></table>
      <p class="muted small">New admins must first exist in Supabase Auth (invite them by email from the Supabase dashboard). You cannot change your own role.</p>`;
    host.querySelector('[data-add]').addEventListener('click', async () => {
      const ok = await modal({
        title: 'Add or change an admin',
        submitLabel: 'Save',
        body: `<label class="field"><span>Email (existing Supabase Auth user)</span><input name="email" type="email" required></label>
          <label class="field"><span>Full name</span><input name="name" maxlength="80"></label>
          <label class="field"><span>Role</span><select name="role">${Object.entries(ROLES).map(([id, r]) => `<option value="${id}">${esc(r.name)} — ${esc(r.description)}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" name="active" checked> Active (uncheck to revoke access)</label>`,
        onSubmit: (f) => {
          if (!/^\S+@\S+\.\S+$/.test(f.email.value.trim())) throw new Error('Enter a valid email.');
          return mutate((a) => a.upsertAdmin({ email: f.email.value.trim(), role: f.role.value, active: f.active.checked, fullName: f.name.value.trim() }));
        }
      });
      if (ok) {
        toast('Admin saved');
        ctx.rerender();
      }
    });
  } catch (e) {
    host.innerHTML = `<h2 class="card-title">Admin team</h2>${notice(esc(e.message), 'warn')}`;
  }
}
