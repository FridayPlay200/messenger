const R = process.env.R || 'http://127.0.0.1:4010';
const TOKEN = process.argv[2];
if (!TOKEN) {
  console.error('Usage: node migtest.mjs <TOKEN from seed-old.mjs>');
  process.exit(2);
}
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const H = { Authorization: 'Bearer ' + TOKEN };
const get = async (p) => {
  const r = await fetch(R + p, { headers: H });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const post = async (p, body) => {
  const r = await fetch(R + p, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

console.log('\n== an existing database after the upgrade ==');
const me = await get('/api/me');
ok('the old session still works', me.s === 200 && me.d.user && me.d.user.username === 'olda', 'status ' + me.s);
ok('the old profile has a pinned-track slot', me.d.user && me.d.user.pinnedTrack === null, JSON.stringify(me.d.user && me.d.user.pinnedTrack));

const chats = (await get('/api/chats')).d.chats || [];
ok('old chats are all still there', chats.length >= 2, chats.map((c) => c.title).join(', '));
ok('every old chat reads as not archived', chats.every((c) => c.archived === false), JSON.stringify(chats.map((c) => c.archived)));

const self = chats.find((c) => c.isSelf);
ok('startup backfilled a Saved Messages chat', !!self && self.title === 'Saved Messages', self ? 'id ' + self.id : 'none');

const dm = chats.find((c) => c.type === 'dm' && !c.isSelf);
ok('the old DM kept its messages', dm && dm.lastMessage && dm.lastMessage.text === 'old message 2', dm && dm.lastMessage && dm.lastMessage.text);
const hist = await get('/api/chats/' + dm.id + '/messages?limit=20');
ok('the full old history loads', hist.d.messages.length === 3, 'count ' + hist.d.messages.length);

const grp = chats.find((c) => c.type === 'group');
const poll = await post('/api/chats/' + grp.id + '/messages', {
  type: 'poll', text: 'Still works?', pollOptions: ['Yes', 'No'], multiple: false, anonymous: true,
});
ok('a poll can be created in an old group', poll.s === 200 && poll.d.message.poll && poll.d.message.poll.options.length === 2,
  poll.d.message && poll.d.message.poll ? poll.d.message.poll.options.map((o) => o.text).join('/') : JSON.stringify(poll.d));

const archive = await post('/api/chats/' + grp.id + '/archive', { archived: true });
ok('an old chat can be archived', archive.s === 200 && archive.d.chat.archived === true, 'status ' + archive.s);
const after = (await get('/api/chats')).d.chats.find((c) => c.id === grp.id);
ok('the archive flag persisted', after && after.archived === true);

/* Calls: a 1:1 record created by the old server must not confuse the new roster queries. */
const calls = await fetch(R + '/api/config').then((r) => r.json());
ok('config still answers', !!calls.limits, JSON.stringify(calls.limits || {}).slice(0, 60));

/* v6: old messages must read as plain text, with no formatting, no silence, no effect.
   That is the whole promise of an additive migration — the old rows keep working unchanged. */
const oldRow = hist.d.messages.find((m) => m.text === 'old message 1');
ok('an old message reads as plain text', oldRow && oldRow.entities === null, String(oldRow && oldRow.entities));
ok('an old message is not silent', oldRow && oldRow.silent === false, String(oldRow && oldRow.silent));
ok('an old message has no effect', oldRow && oldRow.effect === null, String(oldRow && oldRow.effect));
ok('an old message is not view-once', oldRow && oldRow.viewOnce === false, String(oldRow && oldRow.viewOnce));

/* The new tables accept writes on a database created before they existed. */
const folder = await post('/api/folders', { title: 'After upgrade', filter: { types: ['group'] } });
ok('a folder can be created on an old DB', folder.s === 200 && folder.d.folder.title === 'After upgrade', JSON.stringify(folder.d).slice(0, 80));
const draft = await fetch(R + '/api/chats/' + dm.id + '/draft', {
  method: 'PUT',
  headers: { ...H, 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'draft on an upgraded db' }),
});
ok('a draft can be stored on an old DB', draft.status === 200, 'status ' + draft.status);
const scheduled = await post('/api/chats/' + dm.id + '/messages', { text: 'later', scheduledAt: Date.now() + 3600e3 });
ok('a message can be scheduled on an old DB', scheduled.s === 200 && !!scheduled.d.scheduled, JSON.stringify(scheduled.d).slice(0, 80));
const richScheduled = await post('/api/chats/' + dm.id + '/messages', {
  text: 'later and bold',
  entities: [{ type: 'bold', offset: 0, length: 5 }],
  quoteText: 'quoted',
  silent: true,
  scheduledAt: Date.now() + 7200e3,
});
ok('a *rich* message can be scheduled on an old DB', richScheduled.s === 200 && !!richScheduled.d.scheduled,
  JSON.stringify(richScheduled.d).slice(0, 100));
ok('the parked row kept its spans on an old DB',
  richScheduled.s === 200 && Array.isArray(richScheduled.d.scheduled.entities) && richScheduled.d.scheduled.entities[0].type === 'bold',
  JSON.stringify(richScheduled.d.scheduled && richScheduled.d.scheduled.entities));
ok('the parked row kept its quote on an old DB',
  richScheduled.s === 200 && richScheduled.d.scheduled.quoteText === 'quoted',
  String(richScheduled.d.scheduled && richScheduled.d.scheduled.quoteText));
const rich = await post('/api/chats/' + dm.id + '/messages', {
  text: 'bold word', entities: [{ type: 'bold', offset: 0, length: 4 }], silent: true, effect: 'party',
});
ok('the new columns accept writes on an old DB',
  rich.s === 200 && rich.d.message.entities && rich.d.message.entities.length === 1 && rich.d.message.silent === true && rich.d.message.effect === 'party',
  JSON.stringify(rich.d.message && { e: rich.d.message.entities, s: rich.d.message.silent, x: rich.d.message.effect }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
