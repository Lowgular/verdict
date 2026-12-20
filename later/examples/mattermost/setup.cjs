// Creates the tester's own channels (never "neque"): qa-features, qa-owner-leaves, qa-archive (public), with user-1 and keith.ryan in them.
const { api, ids } = require('./lib.cjs');
(async () => {
  for (const u of ['user-1', 'keith.ryan', 'sysadmin']) await api(u, 'GET', '/users/me');
  const team = (await api('sysadmin', 'GET', '/teams/name/reiciendis-0')).data.id;
  for (const name of ['qa-features', 'qa-owner-leaves', 'qa-archive']) {
    let ch = await api('sysadmin', 'GET', `/teams/${team}/channels/name/${name}`);
    if (ch.status !== 200) ch = await api('sysadmin', 'POST', '/channels', { team_id: team, name, display_name: name, type: 'O' });
    console.log('channel', name, ch.status, ch.data.id, ch.data.delete_at);
    for (const u of ['user-1', 'keith.ryan']) console.log(' ', u, (await api('sysadmin', 'POST', `/channels/${ch.data.id}/members`, { user_id: ids[u] })).status);
    for (const u of ['user-1', 'keith.ryan', 'sysadmin']) { const m = await api('sysadmin', 'GET', `/channels/${ch.data.id}/members/${ids[u]}`); console.log('   member', u, m.status, m.data.roles, m.data.scheme_admin); }
  }
  const cfg = (await api('sysadmin', 'GET', '/config')).data; console.log('threads', cfg.ServiceSettings.CollapsedThreads, 'tz', cfg.DisplaySettings && cfg.DisplaySettings.ExperimentalTimezone);
  for (const u of ['user-1', 'keith.ryan', 'sysadmin']) { const me = (await api(u, 'GET', '/users/me')).data; console.log(u, me.roles, JSON.stringify(me.timezone), me.locale); }
})();
