const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const j = async (p, o = {}) => {
  const r = await fetch(R + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  return { s: r.status, d };
};
const tag = String(Date.now()).slice(-6);
const A = (await j('/api/register', { method: 'POST', body: JSON.stringify({ username: 'ga' + tag, displayName: 'Ann', password: 'test1234' }) })).d;
const B = (await j('/api/register', { method: 'POST', body: JSON.stringify({ username: 'gb' + tag, displayName: 'Bob', password: 'test1234' }) })).d;
const C = (await j('/api/register', { method: 'POST', body: JSON.stringify({ username: 'gc' + tag, displayName: 'Cid', password: 'test1234' }) })).d;
const ha = { Authorization: 'Bearer ' + A.token };
const hb = { Authorization: 'Bearer ' + B.token };
const hc = { Authorization: 'Bearer ' + C.token };

/* A display name is a name, not a nickname: Telegram allows 64 characters and the old limit
   of 40 cut a real three-part name mid-word ("…Петрова-Водкина О"), which looked like a
   rendering bug on the profile. */
console.log('\n== a full name fits ==');
{
  const long = 'Светлана Александровна Петрова-Водкина Очень Длинная Фамилия';
  const reg = await j('/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: 'gn' + tag, displayName: long, password: 'test1234' }),
  });
  ok('a 64-character name is stored whole', reg.d.user && reg.d.user.displayName === long.slice(0, 64),
    JSON.stringify(reg.d.user && reg.d.user.displayName));
  ok('it is not cut at 40', reg.d.user && reg.d.user.displayName.length > 40,
    String(reg.d.user && reg.d.user.displayName.length));
  const tooLong = 'x'.repeat(120);
  const reg2 = await j('/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: 'go' + tag, displayName: tooLong, password: 'test1234' }),
  });
  ok('a longer name is capped at 64', reg2.d.user && reg2.d.user.displayName.length === 64,
    String(reg2.d.user && reg2.d.user.displayName.length));
}

console.log('\n== self chat ==');
const chatsA = (await j('/api/chats', { headers: ha })).d.chats;
const saved = chatsA.find((c) => c.isSelf);
ok('Saved Messages exists on register', !!saved, saved ? 'title "' + saved.title + '"' : 'missing');
ok('Saved Messages has no other member', saved && !saved.other);
const selfRes = await j('/api/chats', { method: 'POST', headers: ha, body: JSON.stringify({ type: 'dm', self: true }) });
ok('self chat is idempotent', selfRes.d.chat && selfRes.d.chat.id === saved.id, 'id ' + (selfRes.d.chat || {}).id);
const sent = await j('/api/chats/' + saved.id + '/messages', { method: 'POST', headers: ha, body: JSON.stringify({ type: 'text', text: 'note to self' }) });
ok('can send to yourself', sent.s === 200);
ok('read back from yourself', (await j('/api/chats/' + saved.id + '/messages', { headers: ha })).d.messages.some((m) => m.text === 'note to self'));

console.log('\n== archive ==');
const dm = (await j('/api/chats', { method: 'POST', headers: ha, body: JSON.stringify({ type: 'dm', username: 'gb' + tag }) })).d.chat;
ok('dm created', !!dm);
const ar = await j('/api/chats/' + dm.id + '/archive', { method: 'POST', headers: ha, body: '{}' });
ok('archive toggles on', ar.d.archived === true, 'archived=' + ar.d.archived);
ok('chatPayload says archived', (await j('/api/chats/' + dm.id, { headers: ha })).d.chat.archived === true);
const un = await j('/api/chats/' + dm.id + '/archive', { method: 'POST', headers: ha, body: '{}' });
ok('archive toggles off', un.d.archived === false);
ok('explicit archived:true works', (await j('/api/chats/' + dm.id + '/archive', { method: 'POST', headers: ha, body: JSON.stringify({ archived: true }) })).d.archived === true);
ok('bob still sees his chat', (await j('/api/chats/' + dm.id, { headers: hb })).d.chat.archived === false);
await j('/api/chats/' + dm.id + '/archive', { method: 'POST', headers: ha, body: JSON.stringify({ archived: false }) });

console.log('\n== polls ==');
const grp = (await j('/api/chats', { method: 'POST', headers: ha, body: JSON.stringify({ type: 'group', title: 'Family', usernames: ['gb' + tag, 'gc' + tag] }) })).d.chat;
ok('group created', !!grp, 'id ' + (grp || {}).id);
const poll = await j('/api/chats/' + grp.id + '/messages', {
  method: 'POST', headers: ha,
  body: JSON.stringify({ type: 'poll', text: 'Dinner?', pollOptions: ['Pizza', 'Sushi', 'Soup'] }),
});
ok('poll sent', poll.s === 200 && poll.d.message.poll, poll.d.message && poll.d.message.poll ? poll.d.message.poll.options.length + ' options' : 'no poll');
const pm = poll.d.message;
const v1 = await j('/api/messages/' + pm.id + '/vote', { method: 'POST', headers: hb, body: JSON.stringify({ optionId: pm.poll.options[0].id }) });
ok('bob votes', v1.s === 200 && v1.d.message.poll.totalVoters === 1, 'totalVoters=' + (v1.d.message.poll || {}).totalVoters);
const v2 = await j('/api/messages/' + pm.id + '/vote', { method: 'POST', headers: hc, body: JSON.stringify({ optionId: pm.poll.options[0].id }) });
ok('cid votes same option', v2.d.message.poll.options[0].votes === 2, 'votes=' + v2.d.message.poll.options[0].votes);
const v3 = await j('/api/messages/' + pm.id + '/vote', { method: 'POST', headers: hb, body: JSON.stringify({ optionId: pm.poll.options[0].id }) });
ok('bob retracts his vote', v3.d.message.poll.options[0].votes === 1);
const v4 = await j('/api/messages/' + pm.id + '/vote', { method: 'POST', headers: hb, body: JSON.stringify({ optionId: pm.poll.options[1].id }) });
ok('single-choice vote replaces the old one', v4.d.message.poll.totalVoters === 2 && v4.d.message.poll.options[0].votes === 1);

console.log('\n== pinned track ==');
const up = await fetch(R + '/api/me/track', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'audio/mpeg', 'X-Kind': 'audio', 'X-Name': 'Song.mp3' },
  body: Buffer.from('ID3' + 'x'.repeat(500)),
});
const upJson = await up.json().catch(() => ({}));
console.log('    upload:', up.status, JSON.stringify(upJson).slice(0, 120));
ok('audio upload accepted', up.status === 200 && upJson.media, 'media ' + (upJson.media || {}).id);
if (upJson.media) {
  const pin = await j('/api/me/pinned-track', { method: 'PUT', headers: ha, body: JSON.stringify({ mediaId: upJson.media.id }) });
  ok('track pinned', pin.s === 200 && pin.d.user.pinnedTrack, JSON.stringify((pin.d.user || {}).pinnedTrack || {}).slice(0, 80));
  const seen = await j('/api/users/' + A.user.id, { headers: hb });
  ok('other users see the track', seen.d.user.pinnedTrack && seen.d.user.pinnedTrack.id === upJson.media.id);
  const img = await fetch(R + '/api/me/track?name=x.png', { method: 'POST', headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' }, body: Buffer.from('x'.repeat(64)) });
  ok('non-audio rejected', img.status === 415, 'status ' + img.status);
  const cls = await j('/api/me/pinned-track', { method: 'PUT', headers: ha, body: JSON.stringify({ mediaId: null }) });
  ok('track can be cleared', cls.s === 200 && cls.d.user.pinnedTrack === null);
}

console.log('\n== update metadata ==');
{
  const ver = await j('/api/version');
  ok('version reports the native bundle build', typeof ver.d.shell === 'string' && ver.d.shell.length > 0,
    'shell=' + ver.d.shell);
  const upd = await j('/api/update?platform=android&arch=x64');
  ok('update endpoint answers for Android', upd.s === 200 && typeof upd.d.available === 'boolean',
    JSON.stringify(upd.d).slice(0, 140));
  if (upd.d.available) {
    ok('an offered APK has a name, a size and a checksum',
      /^Nest-.*\.apk$/.test(upd.d.name) && upd.d.size > 0 && /^[a-f0-9]{64}$/.test(upd.d.sha256),
      upd.d.name);
  } else {
    ok('a missing release is named as such', typeof upd.d.reason === 'string' && upd.d.reason.length > 0, upd.d.reason);
  }
  const badPlatform = await j('/api/update?platform=amiga');
  ok('an unknown platform is refused without a package', badPlatform.d.available === false, badPlatform.d.reason);
}

console.log(`\n${pass} passed, ${fail} failed`);
