import { firefox } from 'playwright';
const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'qa' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'qb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const grp = (await post('/api/chats', { type: 'group', title: 'QA', usernames: ['qb' + tag] }, A.token)).d.chat;
const poll = (await post('/api/chats/' + grp.id + '/messages', { type: 'poll', text: 'Best?', pollOptions: ['One', 'Two'], anonymous: true }, A.token)).d.message;
/* B votes while A is not yet looking. */
await post('/api/messages/' + poll.id + '/vote', { optionId: poll.poll.options[1].id }, B.token);

const b = await firefox.launch();
const ctx = await b.newContext({ viewport: { width: 420, height: 800 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
await p.goto(R + '/');
await p.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await p.reload();
await p.waitForSelector('.chat-item');
await p.waitForTimeout(700);
await p.evaluate(() => Array.from(document.querySelectorAll('#chatList > .chat-item')).find((x) => (x.textContent || '').includes('QA')).click());
await p.waitForTimeout(1500);

console.log('\n== anonymous poll in the UI ==');
const before = await p.evaluate(() => ({
  mine: document.querySelectorAll('.poll-opt.mine').length,
  counts: Array.from(document.querySelectorAll('.poll-count')).map((x) => x.textContent),
  foot: document.querySelector('.poll-foot').textContent,
}));
ok('nobody else is marked as yours', before.mine === 0, 'mine=' + before.mine);
ok('the other person\u2019s vote is counted', before.counts[1] === '1', JSON.stringify(before.counts));
ok('the poll is labelled anonymous', /anonymous/.test(before.foot), before.foot);

await p.evaluate(() => document.querySelectorAll('.poll-opt')[0].click());
await p.waitForTimeout(900);
const after = await p.evaluate(() => ({
  mine: document.querySelectorAll('.poll-opt.mine').length,
  counts: Array.from(document.querySelectorAll('.poll-count')).map((x) => x.textContent),
  foot: document.querySelector('.poll-foot').textContent,
}));
ok('your own vote is marked', after.mine === 1, 'mine=' + after.mine);
ok('totals increase', after.counts[0] === '1' && after.counts[1] === '1', JSON.stringify(after.counts));
ok('vote count is per person, not per option', /2 votes/.test(after.foot), after.foot);

await p.evaluate(() => document.querySelectorAll('.poll-opt')[0].click());
await p.waitForTimeout(900);
const back = await p.evaluate(() => ({
  mine: document.querySelectorAll('.poll-opt.mine').length,
  foot: document.querySelector('.poll-foot').textContent,
}));
ok('tapping again withdraws the vote', back.mine === 0 && /1 vote\b/.test(back.foot), JSON.stringify(back));

console.log('\n== errors ==');
ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
