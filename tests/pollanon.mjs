const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const get = async (p, token) => {
  const r = await fetch(R + p, { headers: { Authorization: 'Bearer ' + token } });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'pa' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'pb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const C = (await post('/api/register', { username: 'pc' + tag, displayName: 'Cleo', password: 'test1234' })).d;
const grp = (await post('/api/chats', { type: 'group', title: 'Anon', usernames: ['pb' + tag, 'pc' + tag] }, A.token)).d.chat;

const anon = (await post('/api/chats/' + grp.id + '/messages', {
  type: 'poll', text: 'Secret?', pollOptions: ['Yes', 'No'], anonymous: true,
}, A.token)).d.message;
await post('/api/messages/' + anon.id + '/vote', { optionId: anon.poll.options[0].id }, B.token);
await post('/api/messages/' + anon.id + '/vote', { optionId: anon.poll.options[1].id }, C.token);

console.log('\n== anonymous poll ==');
const forA = (await get('/api/chats/' + grp.id + '/messages?limit=20', A.token)).d.messages.find((m) => m.id === anon.id);
const forB = (await get('/api/chats/' + grp.id + '/messages?limit=20', B.token)).d.messages.find((m) => m.id === anon.id);
const forC = (await get('/api/chats/' + grp.id + '/messages?limit=20', C.token)).d.messages.find((m) => m.id === anon.id);
ok('everyone sees the totals', forA.poll.totalVoters === 2 && forB.poll.totalVoters === 2 && forC.poll.totalVoters === 2,
  JSON.stringify([forA.poll.totalVoters, forB.poll.totalVoters, forC.poll.totalVoters]));
ok('nobody is told who voted (A)', forA.poll.options.every((o) => o.voters.length === 0), JSON.stringify(forA.poll.options.map((o) => o.voters)));
ok('B is only ever told about their own vote', forB.poll.options.every((o) => o.voters.every((id) => id === B.user.id)),
  JSON.stringify(forB.poll.options.map((o) => o.voters)));
ok('C never learns who B voted for', forC.poll.options.every((o) => o.voters.every((id) => id === C.user.id)),
  JSON.stringify(forC.poll.options.map((o) => o.voters)));
ok('you still see your own choice (B)', forB.poll.options[0].mine === true && forB.poll.options[1].mine === false,
  JSON.stringify(forB.poll.options.map((o) => o.mine)));
ok('and only yours (C)', forC.poll.options[1].mine === true && forC.poll.options[0].mine === false,
  JSON.stringify(forC.poll.options.map((o) => o.mine)));

const named = (await post('/api/chats/' + grp.id + '/messages', {
  type: 'poll', text: 'Public?', pollOptions: ['Tea', 'Coffee'], anonymous: false,
}, A.token)).d.message;
await post('/api/messages/' + named.id + '/vote', { optionId: named.poll.options[0].id }, B.token);
const namedForA = (await get('/api/chats/' + grp.id + '/messages?limit=20', A.token)).d.messages.find((m) => m.id === named.id);
console.log('\n== named poll ==');
ok('a named poll still names the voters', namedForA.poll.options[0].voters.length === 1 && namedForA.poll.options[0].voters[0] === B.user.id,
  JSON.stringify(namedForA.poll.options.map((o) => o.voters)));
ok('and marks your own vote like before', namedForA.poll.options[0].mine === false && namedForA.poll.options[1].mine === false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
