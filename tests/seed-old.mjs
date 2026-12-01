/* Seeds a database with the previous release's server, so migtest.mjs has something to
   upgrade. Run it against an OLD server process, as described in README.md. */
const R = process.env.R || 'http://127.0.0.1:4021';
const post = async (p, body, token) => {
  const r = await fetch(R + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const A = (await post('/api/register', { username: 'olda', displayName: 'Old Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'oldb', displayName: 'Old Bob', password: 'test1234' })).d;
if (!A.user || !B.user) {
  console.error('Could not register — is this an old server with a clean DATA_DIR?');
  process.exit(1);
}
const dm = (await post('/api/chats', { type: 'dm', username: 'oldb' }, A.token)).d.chat;
await post('/api/chats', { type: 'group', title: 'Old Camp', usernames: ['oldb'] }, A.token);
for (let i = 0; i < 3; i++) {
  await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'old message ' + i }, B.token);
}
console.log('TOKEN=' + A.token);
