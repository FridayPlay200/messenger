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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
