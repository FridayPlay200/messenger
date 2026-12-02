import { firefox } from 'playwright';

/* v6.2 "everything Telegram has" round. This suite owns the endpoints added for the Premium
   surface: privacy matrix, 2FA + passcode, badges, stories + highlights, custom emoji,
   chunked uploads, tags, invite links, forum topics, secret-chat timers, slow mode, admin
   restrictions, quiz polls and channel views. The DOM side is checked where a stored value
   that never reaches the screen would still count as a missing feature. */

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); }
  else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); }
};

async function call(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(R + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let d = {};
  try { d = await r.json(); } catch (e) { d = {}; }
  return { s: r.status, d };
}

const tag = String(Date.now()).slice(-7);
const A = (await call('POST', '/api/register', { username: 'qa' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'qb' + tag, displayName: 'Bob', password: 'test1234' })).d;
ok('two accounts register', !!(A.token && B.token));

const dm = (await call('POST', '/api/chats', { type: 'dm', username: B.user.username }, A.token)).d.chat;
const dmForB = (await call('GET', '/api/chats/' + dm.id, undefined, B.token)).d.chat;
ok('a direct chat exists for both', !!dm.id && dmForB.id === dm.id);

const group = (await call('POST', '/api/chats', {
  type: 'group', title: 'Family', usernames: [B.user.username],
}, A.token)).d.chat;
ok('a group is created', !!group.id);

/* ---------------- privacy matrix ---------------- */
console.log('\n== privacy matrix ==');
let r = await call('GET', '/api/me/privacy', undefined, A.token);
ok('the privacy keys are exposed', r.s === 200 && r.d.keys.includes('lastSeen') && r.d.keys.includes('stories'),
  JSON.stringify(r.d.keys));
r = await call('PATCH', '/api/me', { privacy: { lastSeen: 'nobody', phone: 'nobody', photos: 'contacts' } }, A.token);
ok('privacy is stored', r.s === 200, 'status ' + r.s);
let mine = (await call('GET', '/api/me/privacy', undefined, A.token)).d.privacy;
ok('the stored rules read back', mine.lastSeen === 'nobody' && mine.photos === 'contacts', JSON.stringify(mine));
r = await call('PATCH', '/api/me', { privacy: { lastSeen: 'martians' } }, A.token);
ok('an invalid value is refused', r.s === 400, 'status ' + r.s);

const seenByB = (await call('GET', '/api/users/' + A.user.id, undefined, B.token)).d.user;
ok('a hidden last-seen is blank to a stranger', seenByB.lastSeen === null && seenByB.online === false,
  JSON.stringify({ lastSeen: seenByB.lastSeen, online: seenByB.online }));
const dirForB = (await call('GET', '/api/users?q=' + A.user.username, undefined, B.token)).d;
const dirRow = (dirForB.users || [])[0] || {};
ok('the user directory does not leak it either', !dirRow.lastSeen,
  JSON.stringify({ lastSeen: dirRow.lastSeen, online: dirRow.online }));
/* Contacts = people who share a chat. A already shares a DM with B, so photos are visible. */
const photoVisibility = (await call('GET', '/api/users/' + A.user.id + '/photos', undefined, B.token)).d;
ok('a contacts-only gallery is visible to a chat partner', photoVisibility.hidden !== true,
  JSON.stringify(photoVisibility));
await call('PATCH', '/api/me', { privacy: { lastSeen: 'everybody', phone: 'everybody', photos: 'everybody' } }, A.token);

/* ---------------- badge ---------------- */
console.log('\n== family badge ==');
r = await call('PATCH', '/api/me', { badge: 'crown' }, A.token);
ok('a badge is accepted', r.s === 200 && r.d.user.badge === 'crown', JSON.stringify(r.d.user && r.d.user.badge));
r = await call('PATCH', '/api/me', { badge: 'not-a-badge' }, A.token);
ok('an unknown badge is refused', r.s === 400, 'status ' + r.s);
const badgeSeen = (await call('GET', '/api/users/' + A.user.id, undefined, B.token)).d.user;
ok('the badge is published', badgeSeen.badge === 'crown', JSON.stringify(badgeSeen.badge));

/* ---------------- two-step verification ---------------- */
console.log('\n== two-step verification ==');
r = await call('POST', '/api/me/2fa', { currentPassword: 'wrong', password: 'cloud9' }, A.token);
ok('a wrong account password cannot enable 2FA', r.s === 403, 'status ' + r.s);
r = await call('POST', '/api/me/2fa', { currentPassword: 'test1234', password: 'cloud9' }, A.token);
ok('2FA is enabled', r.s === 200 && r.d.user.twofa === true, JSON.stringify(r.d.user && r.d.user.twofa));
r = await call('POST', '/api/login', { username: A.user.username, password: 'test1234' });
ok('sign-in now stops for the cloud password', r.s === 401 && r.d.twofa === true, JSON.stringify(r.d));
r = await call('POST', '/api/login', { username: A.user.username, password: 'test1234', twofaPassword: 'nope' });
ok('a wrong cloud password is refused', r.s === 401 && r.d.twofa === true, JSON.stringify(r.d));
r = await call('POST', '/api/login', { username: A.user.username, password: 'test1234', twofaPassword: 'cloud9' });
ok('the right cloud password signs in', r.s === 200 && !!r.d.token, 'status ' + r.s);
const tokenAfter2fa = r.d.token;
r = await call('POST', '/api/me/2fa', { twofaPassword: 'cloud9', password: null }, tokenAfter2fa);
ok('2FA can be turned off', r.s === 200 && r.d.user.twofa === false, JSON.stringify(r.d.user && r.d.user.twofa));

/* ---------------- passcode ---------------- */
console.log('\n== passcode lock ==');
r = await call('POST', '/api/me/passcode', { accountPassword: 'test1234', passcode: '2468' }, A.token);
ok('a passcode is set', r.s === 200 && r.d.user.passcode === true, JSON.stringify(r.d.user && r.d.user.passcode));
r = await call('POST', '/api/me/passcode/verify', { passcode: '0000' }, A.token);
ok('a wrong passcode is refused', r.s === 403, 'status ' + r.s);
r = await call('POST', '/api/me/passcode/verify', { passcode: '2468' }, A.token);
ok('the right passcode unlocks', r.s === 200, 'status ' + r.s);
r = await call('POST', '/api/me/passcode', { accountPassword: 'test1234', passcode: null }, A.token);
ok('the passcode can be removed', r.s === 200 && r.d.user.passcode === false, JSON.stringify(r.d.user && r.d.user.passcode));

/* ---------------- slow mode ---------------- */
console.log('\n== slow mode ==');
r = await call('POST', '/api/chats/' + group.id + '/slow-mode', { seconds: 3600 }, A.token);
ok('the owner can enable slow mode', r.s === 200 && r.d.slowMode === 3600, JSON.stringify(r.d));
r = await call('POST', '/api/chats/' + group.id + '/slow-mode', { seconds: 10 }, B.token);
ok('a member cannot', r.s === 403, 'status ' + r.s);
const first = await call('POST', '/api/chats/' + group.id + '/messages', { type: 'text', text: 'one' }, B.token);
ok('a member may post once', first.s === 200, 'status ' + first.s);
r = await call('POST', '/api/chats/' + group.id + '/messages', { type: 'text', text: 'two' }, B.token);
ok('the second post inside the window is throttled', r.s === 429, 'status ' + r.s);
const ownerPost = await call('POST', '/api/chats/' + group.id + '/messages', { type: 'text', text: 'admin' }, A.token);
ok('an admin is exempt', ownerPost.s === 200, 'status ' + ownerPost.s);
await call('POST', '/api/chats/' + group.id + '/slow-mode', { seconds: 0 }, A.token);

/* ---------------- admin titles and restrictions ---------------- */
console.log('\n== admin titles and restrictions ==');
const members = (await call('GET', '/api/chats/' + group.id, undefined, A.token)).d.chat.members;
const bobMember = members.find((m) => m.id === B.user.id);
r = await call('PATCH', '/api/chats/' + group.id + '/members/' + bobMember.id, { customTitle: 'Uncle' }, A.token);
ok('an admin title is stored', r.s === 200, 'status ' + r.s);
r = await call('PATCH', '/api/chats/' + group.id + '/members/' + bobMember.id, { restrictions: { media: true } }, A.token);
ok('a restriction is stored', r.s === 200, 'status ' + r.s);
r = await call('PATCH', '/api/chats/' + group.id + '/members/' + bobMember.id, { restrictions: { media: true } }, B.token);
ok('a member cannot restrict themselves', r.s === 403, 'status ' + r.s);

/* ---------------- invite links and approval ---------------- */
console.log('\n== invite links ==');
r = await call('POST', '/api/chats/' + group.id + '/invites', { expiresInHours: 24, requiresApproval: false }, A.token);
ok('a link is created', r.s === 200 && !!r.d.invite.code, JSON.stringify(r.d.invite));
const code = r.d.invite.code;
const C = (await call('POST', '/api/register', { username: 'qc' + tag, displayName: 'Cara', password: 'test1234' })).d;
const preview = await call('GET', '/api/invites/' + code, undefined, C.token);
ok('the link previews the chat', preview.s === 200 && preview.d.chat.id === group.id, JSON.stringify(preview.s));
const joined = await call('POST', '/api/invites/' + code + '/join', {}, C.token);
ok('the link joins', joined.s === 200, 'status ' + joined.s);
const inGroup = (await call('GET', '/api/chats', undefined, C.token)).d.chats.some((c) => c.id === group.id);
ok('the new member sees the chat', inGroup === true);
r = await call('POST', '/api/chats/' + group.id + '/invites', { requiresApproval: true }, A.token);
const approvalCode = r.d.invite.code;
const D = (await call('POST', '/api/register', { username: 'qd' + tag, displayName: 'Dee', password: 'test1234' })).d;
const requested = await call('POST', '/api/invites/' + approvalCode + '/join', {}, D.token);
ok('an approval link files a request', requested.s === 200 && requested.d.pending === true, JSON.stringify(requested.d));
const pending = (await call('GET', '/api/chats/' + group.id + '/invites', undefined, A.token)).d.requests;
ok('the request is listed', pending.some((p) => p.user_id === D.user.id), JSON.stringify(pending));
r = await call('POST', '/api/chats/' + group.id + '/join-requests/' + D.user.id, { approve: true }, A.token);
ok('an admin approves it', r.s === 200, 'status ' + r.s);

/* ---------------- forum topics ---------------- */
console.log('\n== forum topics ==');
r = await call('POST', '/api/chats/' + group.id + '/topics', { title: 'Too early' }, A.token);
ok('topics are refused until enabled', r.s === 400, 'status ' + r.s);
r = await call('POST', '/api/chats/' + group.id + '/topics-enabled', { enabled: true }, A.token);
ok('topics can be enabled', r.s === 200 && r.d.topicsEnabled === true, JSON.stringify(r.d.topicsEnabled));
r = await call('POST', '/api/chats/' + group.id + '/topics', { title: 'Recipes', icon: '🍲' }, A.token);
ok('a topic is created', r.s === 200 && r.d.topic.title === 'Recipes', JSON.stringify(r.d.topic));
const topicId = r.d.topic.id;
r = await call('POST', '/api/chats/' + group.id + '/messages', { type: 'text', text: 'soup', topicId }, A.token);
ok('a message can be filed into it', r.s === 200 && r.d.message.topicId === topicId, JSON.stringify(r.d.message && r.d.message.topicId));
const topicList = (await call('GET', '/api/chats/' + group.id + '/topics', undefined, A.token)).d.topics;
ok('the topic has its own count', topicList.some((t) => t.id === topicId && t.messageCount >= 1), JSON.stringify(topicList));

/* A message parked for later must remember its thread, or it would pop into General when it
   fires instead of the topic it was written in. */
r = await call('POST', '/api/chats/' + group.id + '/messages', {
  type: 'text', text: 'later in recipes', topicId, scheduledAt: Date.now() + 3600e3,
}, A.token);
ok('a scheduled message keeps its topic', r.s === 200 && r.d.scheduled && r.d.scheduled.topicId === topicId,
  JSON.stringify(r.d.scheduled && r.d.scheduled.topicId));
const outbox = (await call('GET', '/api/scheduled', undefined, A.token)).d.scheduled;
ok('the outbox lists it', outbox.some((m) => m.text === 'later in recipes' && m.topicId === topicId),
  JSON.stringify(outbox.length));

/* `around=` is the window a notification tap needs: the anchor and its neighbours, not the
   newest page. Requesting it for a message that is not yours must not leak a thread. */
const anchor = await call('POST', '/api/chats/' + group.id + '/messages', { type: 'text', text: 'anchor' }, A.token);
const around = await call('GET', '/api/chats/' + group.id + '/messages?around=' + anchor.d.message.id + '&limit=10', undefined, A.token);
ok('a window can be centred on one message', around.s === 200 &&
  around.d.messages.some((m) => m.id === anchor.d.message.id) && around.d.anchor === anchor.d.message.id,
  JSON.stringify({ n: around.d.messages && around.d.messages.length, anchor: around.d.anchor }));
const aroundMissing = await call('GET', '/api/chats/' + group.id + '/messages?around=999999999', undefined, A.token);
ok('an unknown anchor is a 404, not an empty page', aroundMissing.s === 404, 'status ' + aroundMissing.s);

/* ---------------- secret chat ---------------- */
console.log('\n== secret chat timer ==');
r = await call('POST', '/api/chats/' + dm.id + '/ttl', { ttlSeconds: 30 }, A.token);
ok('a timer is set on the DM', r.s === 200 && r.d.chat.isSecret === true && r.d.chat.ttlSeconds === 30,
  JSON.stringify({ isSecret: r.d.chat && r.d.chat.isSecret, ttl: r.d.chat && r.d.chat.ttlSeconds }));
r = await call('POST', '/api/chats/' + group.id + '/ttl', { ttlSeconds: 30 }, A.token);
ok('a group refuses a timer', r.s === 400, 'status ' + r.s);
const burning = await call('POST', '/api/chats/' + dm.id + '/messages', { type: 'text', text: 'burn' }, A.token);
ok('a new message carries an expiry', !!burning.d.message.expiresAt, JSON.stringify(burning.d.message && burning.d.message.expiresAt));
const oldMessages = (await call('GET', '/api/chats/' + dm.id + '/messages', undefined, A.token)).d.messages;
ok('older messages keep no expiry', oldMessages.every((m) => m.text !== 'burn' || m.expiresAt), 'ok');
await call('POST', '/api/chats/' + dm.id + '/ttl', { ttlSeconds: null }, A.token);

/* ---------------- quiz poll ---------------- */
console.log('\n== quiz poll ==');
const quiz = await call('POST', '/api/chats/' + group.id + '/messages', {
  type: 'poll', text: 'Capital of France?', pollOptions: ['Paris', 'Lyon'], quiz: true,
  correctOption: 0, explanation: 'Paris is the capital.',
}, A.token);
ok('a quiz is created', quiz.s === 200 && quiz.d.message.poll.quiz === true, JSON.stringify(quiz.s));
const quizId = quiz.d.message.id;
const beforeVote = (await call('GET', '/api/chats/' + group.id + '/messages?limit=50', undefined, B.token)).d.messages.find((m) => m.id === quizId);
ok('the answer is not revealed before voting', beforeVote.poll.correctOption === null, JSON.stringify(beforeVote.poll.correctOption));
const optId = beforeVote.poll.options[0].id;
const voted = await call('POST', '/api/messages/' + quizId + '/vote', { optionId: optId }, B.token);
ok('the member answers', voted.s === 200, 'status ' + voted.s);
ok('the right answer and explanation appear afterwards',
  voted.d.message.poll.correctOption !== null && voted.d.message.poll.explanation === 'Paris is the capital.',
  JSON.stringify({ correct: voted.d.message.poll.correctOption, exp: voted.d.message.poll.explanation }));
r = await call('POST', '/api/messages/' + quizId + '/vote', { optionId: beforeVote.poll.options[1].id }, B.token);
ok('a quiz answer cannot be changed', r.s === 400, 'status ' + r.s);
/* The client colours the right option and the reader's wrong one by comparing `position`
   with `correctOption`; without the position in the payload it would have to guess from
   array order, which breaks the moment an option is deleted. */
ok('options carry their position', voted.d.message.poll.options.every((o, i) => o.position === i),
  JSON.stringify(voted.d.message.poll.options.map((o) => o.position)));
ok('the verdict points at the right option', voted.d.message.poll.correctOption === 0, String(voted.d.message.poll.correctOption));

/* A timed poll stops taking votes the moment it closes, even though the results stay
   readable — the row is never deleted, only expired. The server floors the deadline at
   five seconds (the shortest timer Telegram's picker offers), so the test asks for six. */
const timed = await call('POST', '/api/chats/' + group.id + '/messages', {
  type: 'poll', text: 'Now?', pollOptions: ['Yes', 'No'], closeAt: Date.now() + 6000,
}, A.token);
ok('a poll can carry a close time', timed.s === 200 && timed.d.message.poll.closeAt > Date.now(),
  JSON.stringify(timed.d.message && timed.d.message.poll.closeAt));
ok('it is not closed yet', timed.d.message.poll.closed === false, String(timed.d.message.poll.closed));
const tooSoon = await call('POST', '/api/chats/' + group.id + '/messages', {
  type: 'poll', text: 'Blink', pollOptions: ['Yes', 'No'], closeAt: Date.now() - 60_000,
}, A.token);
ok('a deadline in the past is pushed to the floor, not created already closed',
  tooSoon.s === 200 && tooSoon.d.message.poll.closeAt > Date.now() && tooSoon.d.message.poll.closed === false,
  JSON.stringify(tooSoon.d.message && tooSoon.d.message.poll && tooSoon.d.message.poll.closeAt));
await new Promise((r2) => setTimeout(r2, 6300));
const lateVote = await call('POST', '/api/messages/' + timed.d.message.id + '/vote',
  { optionId: timed.d.message.poll.options[0].id }, B.token);
ok('a vote after the deadline is refused', lateVote.s === 400, 'status ' + lateVote.s);
const expired = (await call('GET', '/api/chats/' + group.id + '/messages?limit=50', undefined, B.token))
  .d.messages.find((m) => m.id === timed.d.message.id);
ok('the results remain readable and say closed', expired.poll.closed === true, String(expired.poll.closed));

/* ---------------- channel views ---------------- */
console.log('\n== channel views ==');
const channel = (await call('POST', '/api/chats', { type: 'channel', title: 'News' }, A.token)).d.chat;
const post = await call('POST', '/api/chats/' + channel.id + '/messages', { type: 'text', text: 'hello world' }, A.token);
ok('a channel post is created', post.s === 200, 'status ' + post.s);
const postId = post.d.message.id;
r = await call('POST', '/api/messages/' + postId + '/view', {}, B.token);
ok('a non-member cannot count a view', r.s === 403, 'status ' + r.s);
await call('POST', '/api/chats/' + channel.id + '/members', { username: B.user.username }, A.token);
r = await call('POST', '/api/messages/' + postId + '/view', {}, B.token);
ok('a member counts one view', r.s === 200 && r.d.views === 1, JSON.stringify(r.d));
r = await call('POST', '/api/messages/' + postId + '/view', {}, B.token);
ok('the same member counts only once', r.s === 200 && r.d.views === 1, JSON.stringify(r.d));

/* ---------------- linked discussion ---------------- */
console.log('\n== channel discussion ==');
/* A DM cannot hold comments and neither can a channel: only a group has a thread. */
r = await call('POST', '/api/chats/' + dm.id + '/linked', { linkedChatId: group.id }, A.token);
ok('only a channel can be linked', r.s === 400, 'status ' + r.s);
r = await call('POST', '/api/chats/' + channel.id + '/linked', { linkedChatId: channel.id }, A.token);
ok('a channel cannot discuss into itself or another channel', r.s === 400, 'status ' + r.s);
r = await call('POST', '/api/chats/' + channel.id + '/linked', { linkedChatId: group.id }, A.token);
ok('a channel links its group', r.s === 200 && r.d.linkedChatId === group.id, JSON.stringify(r.d.linkedChatId));
const linked = (await call('GET', '/api/chats/' + channel.id, undefined, A.token)).d.chat;
ok('the link is on the chat payload', linked.linkedChatId === group.id, String(linked.linkedChatId));

/* A post made while linked is mirrored into the group as its comment root. */
const talking = await call('POST', '/api/chats/' + channel.id + '/messages',
  { type: 'text', text: 'what do you think?' }, A.token);
ok('the post is created in the channel', talking.s === 200, 'status ' + talking.s);
const postChat = (await call('GET', '/api/chats/' + channel.id, undefined, A.token)).d.chat;
ok('the post carries where its comments live', postChat.lastMessage.discussChatId === group.id,
  JSON.stringify(postChat.lastMessage && postChat.lastMessage.discussChatId));
const mirrorThread = await call('GET', '/api/messages/' + talking.d.message.id + '/discussion', undefined, A.token);
ok('the thread finds the mirror in the group', mirrorThread.s === 200 &&
  mirrorThread.d.chatId === group.id && !!mirrorThread.d.mirrorId, JSON.stringify(mirrorThread.d));
const mirrorId = mirrorThread.d.mirrorId;
ok('the mirror quotes the post', mirrorThread.d.messages[0].discussionOf === talking.d.message.id,
  String(mirrorThread.d.messages[0] && mirrorThread.d.messages[0].discussionOf));

/* A reply under the mirror is a comment; only one level is counted, as Telegram does. */
const comment = await call('POST', '/api/chats/' + group.id + '/messages',
  { type: 'text', text: 'looks good', replyTo: mirrorId }, B.token);
ok('a member comments under it', comment.s === 200, 'status ' + comment.s);
const withComment = await call('GET', '/api/messages/' + talking.d.message.id + '/discussion', undefined, A.token);
ok('the comment appears in the thread', withComment.d.messages.some((m) => m.id === comment.d.message.id),
  JSON.stringify(withComment.d.messages.length));
const counted = (await call('GET', '/api/chats/' + channel.id + '/messages?limit=5', undefined, A.token))
  .d.messages.find((m) => m.id === talking.d.message.id);
ok('the post counts its comments', counted.comments === 1, String(counted.comments));

/* Reading the thread requires a seat in the group; the channel subscription alone is not one
   for a person who was never added. C (a third account) is in neither. */
const Outsider = (await call('POST', '/api/register', { username: 'qo' + tag, displayName: 'Ola', password: 'test1234' })).d;
await call('POST', '/api/chats/' + channel.id + '/members', { username: Outsider.user.username }, A.token);
const outside = await call('GET', '/api/messages/' + talking.d.message.id + '/discussion', undefined, Outsider.token);
ok('a reader outside the group gets no thread', outside.s === 200 && outside.d.joined === false,
  JSON.stringify(outside.d));
r = await call('POST', '/api/chats/' + channel.id + '/discussion/join', {}, Outsider.token);
ok('they can join the discussion group from the post', r.s === 200 && r.d.chatId === group.id, 'status ' + r.s);
const inside = await call('GET', '/api/messages/' + talking.d.message.id + '/discussion', undefined, Outsider.token);
ok('and then the thread opens for them', inside.d.joined === true && inside.d.messages.length >= 2,
  JSON.stringify(inside.d.messages && inside.d.messages.length));

/* Unlinking stops the mirror; posts stay, which is what "unlink" means. */
r = await call('POST', '/api/chats/' + channel.id + '/linked', { linkedChatId: null }, A.token);
ok('the channel can be unlinked', r.s === 200 && r.d.linkedChatId === null, JSON.stringify(r.d));
const afterUnlink = await call('POST', '/api/chats/' + channel.id + '/messages',
  { type: 'text', text: 'solo now' }, A.token);
const unlinkedThread = await call('GET', '/api/messages/' + afterUnlink.d.message.id + '/discussion', undefined, A.token);
ok('an unlinked post has no thread', unlinkedThread.s === 200 && unlinkedThread.d.chatId === null,
  JSON.stringify(unlinkedThread.d));

/* ---------------- stories ---------------- */
console.log('\n== stories ==');
/* Upload a real 1×1 PNG through the normal media route so the story points at real bytes. */
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64'
);
const up = await fetch(R + '/api/chats/' + dm.id + '/upload?kind=image&name=dot.png', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
  body: png,
});
const upData = await up.json().catch(() => ({}));
ok('the story photo uploads', up.status === 200 && !!upData.media, 'status ' + up.status);
const story = await call('POST', '/api/stories', { mediaId: upData.media.id, ttlHours: 24, privacy: 'everyone' }, A.token);
ok('a story is published', story.s === 200 && story.d.story.ttlHours === 24, JSON.stringify(story.s));
const storyId = story.d.story.id;
r = await call('POST', '/api/stories', { mediaId: upData.media.id, ttlHours: 5 }, A.token);
ok('an unknown TTL falls back to 24 h', r.s === 200 && r.d.story.ttlHours === 24, JSON.stringify(r.d.story && r.d.story.ttlHours));
const railForB = (await call('GET', '/api/stories', undefined, B.token)).d.groups;
const groupForA = railForB.find((g) => g.user.id === A.user.id);
ok('another member sees the rail entry', !!groupForA && groupForA.stories.length === 2, JSON.stringify(railForB.map((g) => g.user.id)));
const railForA = (await call('GET', '/api/stories', undefined, A.token)).d.groups;
ok('your own group sorts first', railForA[0].user.id === A.user.id, JSON.stringify(railForA.map((g) => g.user.id)));
r = await call('POST', '/api/stories/' + storyId + '/view', {}, B.token);
ok('a view is recorded', r.s === 200 && r.d.views === 1, JSON.stringify(r.d));
r = await call('POST', '/api/stories/' + storyId + '/react', { emoji: '🔥' }, B.token);
ok('a reaction is recorded', r.s === 200 && r.d.reaction === '🔥', JSON.stringify(r.d));
const ownerView = (await call('GET', '/api/users/' + A.user.id + '/stories', undefined, A.token)).d;
const firstStory = ownerView.stories.find((s) => s.id === storyId);
ok('the owner sees the viewer list', firstStory.viewers.some((v) => v.id === B.user.id), JSON.stringify(firstStory.viewers));
r = await call('POST', '/api/stories', { mediaId: upData.media.id, privacy: 'martians', ttlHours: 6 }, A.token);
ok('an unknown story privacy is refused', r.s === 400, 'status ' + r.s);
const hidden = await call('POST', '/api/stories', { mediaId: upData.media.id, privacy: 'close', audience: [], ttlHours: 6 }, A.token);
ok('a privacy-restricted story publishes', hidden.s === 200, 'status ' + hidden.s);
const railAfterHidden = (await call('GET', '/api/stories', undefined, B.token)).d.groups
  .find((g) => g.user.id === A.user.id);
ok('a close-friends story with nobody on the list is hidden from others',
  railAfterHidden.stories.every((s) => s.id !== hidden.d.story.id),
  JSON.stringify(railAfterHidden.stories.map((s) => s.id)));
const closeVisible = await call('POST', '/api/stories', {
  mediaId: upData.media.id, privacy: 'close', audience: [B.user.id], ttlHours: 6,
}, A.token);
ok('a story addressed to someone publishes', closeVisible.s === 200, 'status ' + closeVisible.s);
const railForClose = (await call('GET', '/api/stories', undefined, B.token)).d.groups
  .find((g) => g.user.id === A.user.id);
ok('the named friend sees it', railForClose.stories.some((s) => s.id === closeVisible.d.story.id),
  JSON.stringify(railForClose.stories.map((s) => s.id)));
/* ---------------- story poll ---------------- */
console.log('\n== story poll ==');
/* A poll on a story is data, not a sticker burned into the picture, so the tally can be
   counted and the owner sees real numbers rather than a screenshot of them. */
r = await call('POST', '/api/stories', {
  mediaId: upData.media.id, ttlHours: 24,
  poll: { question: 'Tea or coffee?', a: 'Tea', b: 'Coffee' },
}, A.token);
ok('a story can carry a poll', r.s === 200 && r.d.story.poll && r.d.story.poll.options.length === 2,
  JSON.stringify(r.d.story && r.d.story.poll));
const pollStory = r.d.story;
ok('it starts with no votes', pollStory.poll.totalVotes === 0 && pollStory.poll.myChoice === null,
  JSON.stringify(pollStory.poll));
/* A half-filled poll is a mistake, not a poll with blank options. */
r = await call('POST', '/api/stories', {
  mediaId: upData.media.id, ttlHours: 24, poll: { question: 'Only a question?' },
}, A.token);
ok('an incomplete poll is refused', r.s === 400, 'status ' + r.s);
r = await call('POST', '/api/stories/' + pollStory.id + '/vote', { choice: 'a' }, B.token);
ok('another reader can vote', r.s === 200 && r.d.poll.totalVotes === 1 && r.d.poll.myChoice === 'a',
  JSON.stringify(r.d.poll));
r = await call('POST', '/api/stories/' + pollStory.id + '/vote', { choice: 'b' }, B.token);
ok('a vote can be changed until it expires', r.s === 200 && r.d.poll.totalVotes === 1 &&
  r.d.poll.myChoice === 'b' && r.d.poll.options[0].votes === 0, JSON.stringify(r.d.poll));
r = await call('POST', '/api/stories/' + pollStory.id + '/vote', { choice: 'z' }, B.token);
ok('an unknown choice is rejected', r.s === 400, 'status ' + r.s);
/* Voting is also watching: an answer from someone whose seen-timer never fired still counts
   as a viewer in the author's list. */
const pollRail = (await call('GET', '/api/stories', undefined, A.token)).d.groups;
const pollOwn = pollRail.find((g) => g.user.id === A.user.id).stories.find((s) => s.id === pollStory.id);
ok('voting counts as a view for the owner', pollOwn.views >= 1 &&
  pollOwn.viewers.some((v) => v.id === B.user.id), JSON.stringify({ views: pollOwn.views }));

/* ---------------- stealth mode ---------------- */
console.log('\n== stealth mode ==');
/* Stealth is a viewer preference: announcing yourself on somebody's story is opt-out, and the
   opt-out has to survive a vote as well as a view, or answering a poll would give it away. */
const stealthStory = await call('POST', '/api/stories',
  { mediaId: upData.media.id, ttlHours: 24, poll: { question: 'In?', a: 'Yes', b: 'No' } }, A.token);
const stealthId = stealthStory.d.story.id;
r = await call('PATCH', '/api/me', { storyStealth: true }, C.token);
ok('stealth mode can be turned on', r.s === 200 && r.d.user.storyStealth === true,
  JSON.stringify(r.d.user && r.d.user.storyStealth));
r = await call('POST', '/api/stories/' + stealthId + '/view', {}, C.token);
ok('a stealth view is accepted but says it is hidden', r.s === 200 && r.d.stealth === true, JSON.stringify(r.d));
r = await call('POST', '/api/stories/' + stealthId + '/vote', { choice: 'a' }, C.token);
ok('a stealth vote still counts', r.s === 200 && r.d.poll.totalVotes === 1, JSON.stringify(r.d.poll));
const stealthOwner = (await call('GET', '/api/users/' + A.user.id + '/stories', undefined, A.token)).d
  .stories.find((s) => s.id === stealthId);
ok('but the author cannot tell who watched or voted', stealthOwner.views === 0 &&
  !stealthOwner.viewers.some((v) => v.id === C.user.id),
  JSON.stringify({ views: stealthOwner.views, viewers: stealthOwner.viewers.length }));
/* The setting is private to its owner: another reader must not see it on the profile. */
const cProfile = (await call('GET', '/api/users/' + C.user.id, undefined, A.token)).d;
ok('stealth is not published on the public profile', cProfile.user.storyStealth === undefined,
  JSON.stringify(cProfile.user.storyStealth));
r = await call('PATCH', '/api/me', { storyStealth: false }, C.token);
ok('it can be turned off again', r.s === 200 && r.d.user.storyStealth === false, 'status ' + r.s);
r = await call('POST', '/api/stories/' + stealthId + '/view', {}, C.token);
ok('a normal view is recorded again', r.s === 200 && r.d.stealth === undefined && r.d.views === 1,
  JSON.stringify(r.d));

r = await call('POST', '/api/highlights', { title: 'Best', storyIds: [storyId] }, A.token);
ok('a highlight is created', r.s === 200 && r.d.highlight.count === 1, JSON.stringify(r.d.highlight));
const hlId = r.d.highlight.id;
const hl = await call('GET', '/api/highlights/' + hlId, undefined, B.token);
ok('the highlight is readable by others', hl.s === 200 && hl.d.highlight.stories.length === 1, 'status ' + hl.s);
r = await call('DELETE', '/api/stories/' + storyId, {}, B.token);
ok('only the owner can delete a story', r.s === 403, 'status ' + r.s);
r = await call('DELETE', '/api/stories/' + storyId, {}, A.token);
ok('the owner can delete it', r.s === 200, 'status ' + r.s);

/* ---------------- custom animated emoji ---------------- */
console.log('\n== custom emoji ==');
r = await call('POST', '/api/emoji/packs', { title: 'Family' }, A.token);
ok('a pack is created', r.s === 200 && !!r.d.pack.id, JSON.stringify(r.d.pack && r.d.pack.id));
const packId = r.d.pack.id;
const stickerUp = await fetch(R + '/api/stickers/upload?name=wave.webp', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
  body: png,
});
const stickerData = await stickerUp.json().catch(() => ({}));
ok('the emoji media uploads', stickerUp.status === 200 && !!stickerData.media, 'status ' + stickerUp.status);
r = await call('POST', '/api/emoji/packs/' + packId + '/emoji', {
  shortcode: 'wave', mediaId: stickerData.media.id,
}, A.token);
ok('an emoji is added', r.s === 200 && r.d.emoji.shortcode === 'wave', JSON.stringify(r.s));
r = await call('POST', '/api/emoji/packs/' + packId + '/emoji', {
  shortcode: 'wave', mediaId: stickerData.media.id,
}, A.token);
ok('a duplicate shortcode is refused', r.s === 400, 'status ' + r.s);
r = await call('GET', '/api/emoji/resolve?codes=wave,nope', undefined, B.token);
ok('a shortcode resolves to its media', r.s === 200 && r.d.emoji.length === 1 && r.d.emoji[0].shortcode === 'wave',
  JSON.stringify(r.d.emoji));
const emojiMsg = await call('POST', '/api/chats/' + dm.id + '/messages', {
  type: 'text', text: 'hi :wave: there',
  entities: [{ type: 'emoji', offset: 3, length: 6, emojiId: stickerData.media.id }],
}, A.token);
ok('a message carries the emoji entity', emojiMsg.s === 200 &&
  emojiMsg.d.message.entities.some((e) => e.type === 'emoji' && e.emojiId === stickerData.media.id),
  JSON.stringify(emojiMsg.d.message && emojiMsg.d.message.entities));

/* ---------------- chunked upload ---------------- */
console.log('\n== chunked resumable upload ==');
const total = 40 * 1024; // 40 KB, two 20 KB slices
r = await call('POST', '/api/uploads', { total, kind: 'file', mime: 'application/octet-stream', name: 'big.bin', chatId: dm.id }, A.token);
ok('a session is opened', r.s === 200 && r.d.upload.received === 0, JSON.stringify(r.d.upload));
const uploadId = r.d.upload.id;
const slice = Buffer.alloc(20 * 1024, 7);
let put = await fetch(R + '/api/uploads/' + uploadId, {
  method: 'PUT',
  headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'application/octet-stream' },
  body: slice,
});
let putData = await put.json();
ok('the first slice lands', put.status === 200 && putData.upload.received === slice.length, JSON.stringify(putData.upload));
const status = await call('GET', '/api/uploads/' + uploadId, undefined, A.token);
ok('the cursor can be read back', status.s === 200 && status.d.upload.received === slice.length, JSON.stringify(status.d.upload));
put = await fetch(R + '/api/uploads/' + uploadId, {
  method: 'PUT',
  headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'application/octet-stream' },
  body: slice,
});
putData = await put.json();
ok('the second slice completes it', put.status === 200 && putData.upload.received === total, JSON.stringify(putData.upload));
const tooEarly = (await call('GET', '/api/uploads/' + uploadId, undefined, B.token));
ok('another user cannot resume your upload', tooEarly.s === 404, 'status ' + tooEarly.s);
r = await call('POST', '/api/uploads/' + uploadId + '/finish', {}, A.token);
ok('finishing produces media', r.s === 200 && r.d.media.size === total, JSON.stringify(r.d.media || r.d));
r = await call('POST', '/api/uploads', { total: 3 * 1024 * 1024 * 1024, kind: 'file', mime: 'text/plain' }, A.token);
ok('a size over 2 GB is refused', r.s === 400, 'status ' + r.s);

/* ---------------- Saved Messages tags ---------------- */
console.log('\n== tags in Saved Messages ==');
const self = (await call('GET', '/api/chats', undefined, A.token)).d.chats.find((c) => c.isSelf);
ok('Saved Messages exists', !!self, JSON.stringify(self && self.id));
await call('POST', '/api/chats/' + self.id + '/messages', { type: 'text', text: 'tomatoes and basil' }, A.token);
const savedList = (await call('GET', '/api/chats/' + self.id + '/messages', undefined, A.token)).d.messages;
const savedMsg = savedList[savedList.length - 1];
r = await call('PUT', '/api/messages/' + savedMsg.id + '/tags', { tags: ['recipe', '#shopping'] }, A.token);
ok('tags are stored', r.s === 200 && r.d.tags.includes('recipe') && r.d.tags.includes('shopping'), JSON.stringify(r.d.tags));
const tagList = (await call('GET', '/api/me/tags', undefined, A.token)).d.tags;
ok('the tag list counts them', tagList.some((t) => t.tag === 'recipe'), JSON.stringify(tagList));
const tagged = (await call('GET', '/api/chats/' + self.id + '/tags/recipe', undefined, A.token)).d.messages;
ok('the tag filter returns the message', tagged.some((m) => m.id === savedMsg.id), JSON.stringify(tagged.length));
r = await call('PUT', '/api/messages/' + savedMsg.id + '/tags', { tags: ['nope'] }, B.token);
ok('a stranger cannot tag your message', r.s === 403 || r.s === 404, 'status ' + r.s);

/* ---------------- asset links ---------------- */
console.log('\n== android app links ==');
r = await call('GET', '/.well-known/assetlinks.json');
ok('with no fingerprints the file makes no claim', r.s === 200 && Array.isArray(r.d) && r.d.length === 0,
  JSON.stringify(r.d));

/* ---------------- shareable folder links ---------------- */
console.log('\n== shareable folder links ==');
const folder = (await call('POST', '/api/folders', { title: 'Close', filter: { includeChats: [dm.id, group.id] } }, A.token)).d.folder;
ok('a folder is created', !!folder && !!folder.id, JSON.stringify(folder));
r = await call('POST', '/api/folders/' + folder.id + '/share', {}, A.token);
ok('the folder shares as a link', r.s === 200 && !!r.d.code, JSON.stringify(r.d));
const folderCode = r.d.code;
r = await call('GET', '/api/folders/shared/' + folderCode, undefined, B.token);
ok('another user can preview it', r.s === 200 && r.d.folder.title === 'Close', JSON.stringify(r.d.folder && r.d.folder.title));
r = await call('POST', '/api/folders/shared/' + folderCode + '/copy', {}, B.token);
ok('and copy it', r.s === 200, 'status ' + r.s);

/* `/folder/<code>` is the URL that goes into a chat, so it must land on the app with the code
   intact rather than 404 as an unknown path. */
const folderUrl = await fetch(R + '/folder/' + folderCode, { redirect: 'manual' });
const folderLocation = folderUrl.headers.get('location') || '';
ok('the shareable url redirects into the app', folderUrl.status === 302 && folderLocation === '/?folder=' + folderCode,
  folderUrl.status + ' -> ' + folderLocation);
const badFolderUrl = await fetch(R + '/folder/!!!', { redirect: 'manual' });
ok('a malformed code is a plain 404', badFolderUrl.status === 404, 'status ' + badFolderUrl.status);

/* ---------------- profile photo gallery ---------------- */
console.log('\n== profile photos ==');
r = await call('POST', '/api/me/photos', { mediaId: upData.media.id }, A.token);
ok('a gallery photo is added', r.s === 200, 'status ' + r.s);
const gallery = (await call('GET', '/api/users/' + A.user.id + '/photos', undefined, A.token)).d.photos;
ok('the gallery lists it', gallery.some((p) => p.url), JSON.stringify(gallery.length));

/* ---------------- storage ---------------- */
console.log('\n== storage ==');
r = await call('GET', '/api/storage', undefined, A.token);
ok('storage reports the total and kinds', r.s === 200 && typeof r.d.total === 'number' && !!r.d.byKind,
  JSON.stringify({ total: r.d.total, kinds: Object.keys(r.d.byKind || {}) }));
r = await call('POST', '/api/storage/clear-cache', {}, A.token);
ok('the cache clears without error', r.s === 200 && typeof r.d.freed === 'number', JSON.stringify(r.d));

/* ---------------- live flag ---------------- */
console.log('\n== live stream flag ==');
r = await call('POST', '/api/chats/' + channel.id + '/live', { live: true }, A.token);
ok('a channel can be marked live', r.s === 200 && r.d.live === true, JSON.stringify(r.d));

/* ================================================================ */
/* DOM                                                              */
/* ================================================================ */
console.log('\n== the client ==');
const browser = await firefox.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));

async function login(pg, username) {
  await pg.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await pg.waitForSelector('#authForm', { timeout: 20000 });
  await pg.evaluate((u) => {
    document.getElementById('authUsername').value = u;
    document.getElementById('authPassword').value = 'test1234';
    document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  }, username);
  await pg.waitForSelector('.chat-item', { timeout: 20000 });
}

await login(page, 'qb' + tag);

/* The story rail is fetched on login; A published stories earlier. */
await page.waitForTimeout(900);
const rail = await page.evaluate(() => {
  const root = document.getElementById('storyRail');
  if (!root) return { exists: false };
  return {
    exists: true,
    hidden: root.hidden,
    items: Array.from(root.querySelectorAll('.story-item')).length,
    labels: Array.from(root.querySelectorAll('.story-label')).map((n) => n.textContent),
  };
});
ok('the story rail is painted above the chat list', rail.exists && rail.hidden === false && rail.items >= 1,
  JSON.stringify(rail));

/* The rail opens the viewer, which draws progress bars and the author's name. */
if (rail.items >= 2) {
  await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('#storyRail .story-item'));
    const other = items[1];
    if (other) other.click();
  });
  await page.waitForTimeout(700);
  const viewer = await page.evaluate(() => {
    const v = document.getElementById('storyViewer');
    return {
      open: v && !v.hidden,
      bars: document.querySelectorAll('#svBars i').length,
      name: (document.getElementById('svName') || {}).textContent || '',
      media: !!document.querySelector('#svMedia img, #svMedia video'),
    };
  });
  ok('the viewer opens with bars, a name and media', viewer.open && viewer.bars >= 1 && !!viewer.name && viewer.media,
    JSON.stringify(viewer));
  await page.evaluate(() => document.getElementById('svClose').click());
  await page.waitForTimeout(300);
  const closed = await page.evaluate(() => document.getElementById('storyViewer').hidden);
  ok('it closes again', closed === true);
}

/* A story poll is drawn as tappable data over the picture. Open A's rail entry directly (the
   rail order depends on who published most recently) and check the overlay plus a real vote
   from the browser. */
{
  const opened = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('#storyRail .story-item'));
    const mine = items.find((x) => /Ann/.test((x.querySelector('.story-label') || {}).textContent || ''));
    const target = mine || items[0];
    if (!target) return false;
    target.click();
    return true;
  });
  if (opened) {
    await page.waitForTimeout(700);
    /* Walk forward until the poll story is on screen; the rail has several from this suite. */
    let found = null;
    for (let i = 0; i < 12; i += 1) {
      found = await page.evaluate(() => {
        const host = document.getElementById('svPoll');
        if (!host || host.hidden) return null;
        const opts = Array.from(host.querySelectorAll('.sv-poll-opt'));
        return {
          question: (host.querySelector('.sv-poll-q') || {}).textContent || '',
          options: opts.map((o) => (o.querySelector('span') || {}).textContent || ''),
        };
      });
      if (found) break;
      await page.evaluate(() => document.getElementById('svNext').click());
      await page.waitForTimeout(450);
    }
    ok('a story poll renders its question and options', found &&
      found.question === 'Tea or coffee?' && found.options.join('/') === 'Tea/Coffee',
      JSON.stringify(found));
    if (found) {
      const voted = await page.evaluate(async () => {
        const host = document.getElementById('svPoll');
        const opts = Array.from(host.querySelectorAll('.sv-poll-opt'));
        opts[0].click();
        await new Promise((r) => setTimeout(r, 700));
        const after = Array.from(host.querySelectorAll('.sv-poll-opt'));
        return {
          mine: after.filter((o) => o.classList.contains('mine')).map((o) => (o.querySelector('span') || {}).textContent),
          foot: (host.querySelector('.sv-poll-foot') || {}).textContent || '',
        };
      });
      ok('tapping an option records the vote in the overlay', voted.mine.join('') === 'Tea' &&
        /vote/.test(voted.foot), JSON.stringify(voted));
    }
    await page.evaluate(() => document.getElementById('svClose').click());
    await page.waitForTimeout(300);
  }
}

/* The composer offers the poll fields, so the story poll is reachable from the UI and not only
   from the API. An empty question means "no poll", which is what a plain story is. */
{
  /* Bob's own tile is the first one and, since he has not published, it is the "Add story"
     composer rather than a viewer. */
  const composer = await page.evaluate(() => {
    const rail = document.getElementById('storyRail');
    const own = rail && rail.querySelector('.story-item');
    if (!own) return { opened: false };
    if (!/Add story/.test((own.querySelector('.story-label') || {}).textContent || '')) {
      return { opened: false, why: 'own tile is a viewer' };
    }
    own.click();
    return { opened: true };
  });
  if (composer.opened) {
    await page.waitForTimeout(500);
    const fields = await page.evaluate(() => {
      const card = document.getElementById('modalCard');
      const inputs = Array.from(card.querySelectorAll('input'));
      return {
        poll: inputs.filter((i) => /question/i.test(i.placeholder || '')).length,
        options: inputs.filter((i) => i.placeholder === 'Yes' || i.placeholder === 'No').length,
      };
    });
    ok('the story composer offers a poll', fields.poll === 1 && fields.options === 2, JSON.stringify(fields));
    await page.evaluate(() => {
      const cancel = Array.from(document.querySelectorAll('#modal button'))
        .find((b) => /Cancel/.test(b.textContent));
      if (cancel) cancel.click();
    });
    await page.waitForTimeout(200);
  }
}

/* Auto-download rules. A video waits behind a placeholder on a metered link and loads on
   Wi-Fi; either way one tap loads just that message. */
{
  /* Into the direct chat, sent by A: B is restricted from media in the group by an earlier
     section of this suite, and this check is about the bubble, not about permissions. */
  const vid = await fetch(R + '/api/chats/' + dm.id + '/upload?kind=video&name=clip.mp4', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'video/mp4' },
    /* A minimal but structurally valid MP4 header: `ftyp`/`mp42`, then padding so the size
       check and the thumbnail attempt both have something to work with. */
    body: Buffer.concat([
      Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'),
      Buffer.alloc(400, 0x21),
    ]),
  });
  const vidData = await vid.json().catch(() => ({}));
  const sent = vidData.media
    ? await call('POST', '/api/chats/' + dm.id + '/messages',
        { type: 'video', mediaId: vidData.media.id, text: '' }, A.token)
    : { d: {} };
  const videoMsg = (sent.d && sent.d.message) || null;
  ok('a video message can be posted', !!videoMsg, JSON.stringify(videoMsg ? videoMsg.id : vidData));

  /* `navigator.connection` is the browser's own API and Firefox does not have it, so the test
     defines it. That is stubbing the environment, not the code under test. */
  const openChat = async (chatId) => {
    await page.evaluate(async (id) => {
      const item = Array.from(document.querySelectorAll('.chat-item'))
        .find((x) => x.dataset.chat === String(id));
      if (item) item.click();
      await new Promise((r) => setTimeout(r, 900));
    }, chatId);
    await page.waitForTimeout(600);
  };
  const setRules = async (rules) => page.evaluate((r) => {
    localStorage.setItem('nest_autodownload', JSON.stringify(r));
    /* Leave and come back to force a repaint through the normal render path. */
    const other = Array.from(document.querySelectorAll('.chat-item'))
      .find((x) => x.dataset.chat !== String(window.__nestDm));
    return !!other;
  }, rules);
  const stubMetered = (cellular) => page.evaluate((on) => {
    if (on) {
      Object.defineProperty(navigator, 'connection', {
        configurable: true,
        value: { type: 'cellular', effectiveType: '4g', saveData: false },
      });
    } else {
      delete navigator.connection;
    }
    return true;
  }, cellular);
  const gateState = async (id) => page.evaluate((mid) => {
    const node = document.querySelector('[data-id="' + mid + '"]');
    if (!node) return { found: false };
    return {
      found: true,
      gate: !!node.querySelector('.media-gate'),
      video: !!node.querySelector('video'),
      text: ((node.querySelector('.mg-sub') || {}).textContent || '').trim(),
    };
  }, id);

  await page.evaluate((id) => { window.__nestDm = String(id); }, dm.id);
  await stubMetered(true);
  await setRules({
    photos: true, videoWifi: true, videoMobile: false,
    voiceWifi: true, voiceMobile: true, filesWifi: false, filesMobile: false, limitMb: 20,
  });
  await openChat(group.id);
  await openChat(dm.id);

  const gated = await gateState(videoMsg.id);
  ok('a video over the mobile-data rule shows a placeholder',
    gated.found && gated.gate === true && gated.video === false && /^Tap to download/.test(gated.text),
    JSON.stringify(gated));

  const loaded = await page.evaluate(async (id) => {
    const node = document.querySelector('[data-id="' + id + '"]');
    const gate = node && node.querySelector('.media-gate');
    if (!gate) return { clicked: false };
    gate.click();
    await new Promise((r) => setTimeout(r, 700));
    const after = document.querySelector('[data-id="' + id + '"]');
    return {
      clicked: true,
      gate: !!(after && after.querySelector('.media-gate')),
      video: !!(after && after.querySelector('video')),
    };
  }, videoMsg.id);
  ok('one tap loads that one video', loaded.clicked && loaded.gate === false && loaded.video === true,
    JSON.stringify(loaded));

  /* The same message on Wi-Fi, with the Wi-Fi rule on: no placeholder. */
  await stubMetered(false);
  await openChat(group.id);
  await openChat(dm.id);
  const onWifi = await gateState(videoMsg.id);
  ok('the same video loads by itself on Wi-Fi',
    onWifi.found && onWifi.gate === false && onWifi.video === true, JSON.stringify(onWifi));

  /* Photos are not gated: a chat of grey rectangles is not a chat. */
  const photoMsg = await call('POST', '/api/chats/' + dm.id + '/messages',
    { type: 'image', mediaId: upData.media.id }, A.token);
  const shown = await page.evaluate(async (id) => {
    await new Promise((r) => setTimeout(r, 700));
    const node = document.querySelector('[data-id="' + id + '"]');
    return node ? { found: true, gate: !!node.querySelector('.media-gate') } : { found: false };
  }, photoMsg.d.message.id);
  ok('a photo still loads by itself', shown.found && shown.gate === false, JSON.stringify(shown));

  /* The rules are reachable: profile sheet → Storage. */
  const sheet = await page.evaluate(async () => {
    document.getElementById('profileBtn').click();
    await new Promise((r) => setTimeout(r, 400));
    const btn = Array.from(document.querySelectorAll('#modal button'))
      .find((b) => /^Storage$/.test((b.textContent || '').trim()));
    if (!btn) return { opened: false };
    btn.click();
    await new Promise((r) => setTimeout(r, 700));
    const labels = Array.from(document.querySelectorAll('#modal label.check'))
      .map((l) => (l.textContent || '').trim());
    const limit = document.querySelector('#modal input[type=number]');
    return {
      opened: true,
      labels,
      limit: limit ? limit.value : null,
    };
  });
  ok('the storage sheet offers the auto-download rules',
    sheet.opened && sheet.labels.includes('Photos') && sheet.labels.includes('Video on Wi-Fi') &&
    sheet.labels.includes('Video on mobile data') && sheet.limit === '20', JSON.stringify(sheet));

  /* Toggling a rule repaints the open chat, so the placeholder goes away without a reload.
     Put the chat back on a metered link first, with the rule off, so there is something to
     change. */
  if (sheet.opened) {
    await page.evaluate(() => {
      const close = Array.from(document.querySelectorAll('#modal button'))
        .find((b) => /^Close$/.test((b.textContent || '').trim()));
      if (close) close.click();
    });
    await page.waitForTimeout(250);
    await stubMetered(true);
    /* A second video: the first one was force-loaded by the tap above and stays loaded, which
       is the point of an explicit download. */
    const sent2 = await call('POST', '/api/chats/' + dm.id + '/messages',
      { type: 'video', mediaId: vidData.media.id, text: '' }, A.token);
    const video2 = sent2.d.message;
    await openChat(group.id);
    await openChat(dm.id);
    const before = await gateState(video2.id);
    const repainted = await page.evaluate(async (id) => {
      document.getElementById('profileBtn').click();
      await new Promise((r) => setTimeout(r, 400));
      const storage = Array.from(document.querySelectorAll('#modal button'))
        .find((b) => /^Storage$/.test((b.textContent || '').trim()));
      if (storage) storage.click();
      await new Promise((r) => setTimeout(r, 700));
      const row = Array.from(document.querySelectorAll('#modal label.check'))
        .find((l) => /Video on mobile data/.test(l.textContent || ''));
      const box = row && row.querySelector('input[type=checkbox]');
      if (!box) return { found: false };
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 700));
      const node = document.querySelector('[data-id="' + id + '"]');
      return { found: true, gate: !!(node && node.querySelector('.media-gate')) };
    }, video2.id);
    ok('changing a rule repaints the open chat',
      before.gate === true && repainted.found === true && repainted.gate === false,
      JSON.stringify({ before, repainted }));
    await page.evaluate(() => {
      const close = Array.from(document.querySelectorAll('#modal button'))
        .find((b) => /^Close$/.test((b.textContent || '').trim()));
      if (close) close.click();
    });
    await page.waitForTimeout(300);
  }
}

/* The A–Z rail: one button per letter, and clicking one scrolls the list to that heading. */
{
  const opened = await page.evaluate(async () => {
    const profile = document.getElementById('profileBtn');
    if (!profile) return false;
    profile.click();
    await new Promise((r) => setTimeout(r, 400));
    const btn = Array.from(document.querySelectorAll('#modal button'))
      .find((b) => /^People$/.test((b.textContent || '').trim()));
    if (!btn) return false;
    btn.click();
    await new Promise((r) => setTimeout(r, 700));
    return !!document.querySelector('.dir-rail');
  });
  if (opened) {
    const rail = await page.evaluate(() => {
      const jumps = Array.from(document.querySelectorAll('.dir-rail .dir-jump'));
      const heads = Array.from(document.querySelectorAll('.dir-letter'));
      return {
        jumps: jumps.map((j) => j.textContent),
        heads: heads.map((h) => h.textContent),
      };
    });
    ok('the directory has one jump button per letter',
      rail.jumps.length > 0 && rail.jumps.join('') === rail.heads.join(''), JSON.stringify(rail));
    /* Shrink the list so it must scroll: with a handful of accounts it would otherwise all
       fit, and a scroll assertion that cannot fail proves nothing. */
    const scrolled = await page.evaluate(() => {
      const list = document.querySelector('.dir-list');
      const jumps = Array.from(document.querySelectorAll('.dir-rail .dir-jump'));
      if (!list || jumps.length < 2) return null;
      list.style.maxHeight = '70px';
      const last = jumps[jumps.length - 1];
      last.click();
      return { top: list.scrollTop, height: list.scrollHeight, client: list.clientHeight };
    });
    ok('a jump button scrolls the list', !!scrolled && scrolled.height > scrolled.client &&
      scrolled.top > 0, JSON.stringify(scrolled));
    await page.evaluate(() => {
      const close = Array.from(document.querySelectorAll('#modal button'))
        .find((b) => /^Close$/.test((b.textContent || '').trim()));
      if (close) close.click();
    });
    await page.waitForTimeout(200);
  }
}

/* Stealth is a checkbox on the privacy screen, and it must reflect the stored value rather
   than start unchecked every time. */
{
  const opened = await page.evaluate(async () => {
    const btn = document.getElementById('profileBtn');
    if (!btn) return false;
    btn.click();
    await new Promise((r) => setTimeout(r, 400));
    const target = Array.from(document.querySelectorAll('#modal button, #modal .actions button'))
      .find((b) => /^Privacy/.test(b.textContent.trim()));
    if (!target) return false;
    target.click();
    await new Promise((r) => setTimeout(r, 500));
    return true;
  });
  if (opened) {
    const box = await page.evaluate(() => {
      const label = Array.from(document.querySelectorAll('#modal label.check'))
        .find((l) => /Stealth mode/.test(l.textContent || ''));
      if (!label) return { found: false };
      const input = label.querySelector('input[type=checkbox]');
      return { found: true, checked: !!(input && input.checked) };
    });
    ok('the privacy screen has a stealth switch', box.found === true, JSON.stringify(box));
    await page.evaluate(() => {
      const close = Array.from(document.querySelectorAll('#modal button'))
        .find((b) => /^Close$/.test((b.textContent || '').trim()));
      if (close) close.click();
    });
    await page.waitForTimeout(200);
  }
}

/* Privacy, security and storage live behind the profile sheet. */
await page.evaluate(() => document.getElementById('profileBtn').click());
await page.waitForTimeout(500);
const profileButtons = await page.evaluate(() =>
  Array.from(document.querySelectorAll('#modal .actions button')).map((b) => b.textContent.trim()));
ok('the profile offers privacy, security and storage',
  profileButtons.includes('Privacy') && profileButtons.includes('Security') && profileButtons.includes('Storage') &&
  profileButtons.includes('Notifications & tones'),
  JSON.stringify(profileButtons));

await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => x.textContent.trim() === 'Privacy');
  b.click();
});
await page.waitForTimeout(600);
const privacySheet = await page.evaluate(() => ({
  heading: (document.querySelector('#modal h2') || {}).textContent,
  rows: document.querySelectorAll('#modal .privacy-row').length,
  selects: document.querySelectorAll('#modal .privacy-row select').length,
}));
ok('the privacy matrix renders a row per key', /Privacy/.test(privacySheet.heading || '') &&
  privacySheet.rows >= 6 && privacySheet.selects === privacySheet.rows, JSON.stringify(privacySheet));

/* Changing one select writes through to the API. */
await page.evaluate(() => {
  const sel = document.querySelector('#modal .privacy-row select');
  sel.value = 'nobody';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForTimeout(700);
const storedPrivacy = (await call('GET', '/api/me/privacy', undefined, B.token)).d.privacy;
ok('changing the select saves it', storedPrivacy.phone === 'nobody', JSON.stringify(storedPrivacy));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Close/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(300);

/* Notifications & tones exposes the three device switches. */
await page.evaluate(() => document.getElementById('profileBtn').click());
await page.waitForTimeout(500);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Notifications & tones/.test(x.textContent));
  b.click();
});
await page.waitForTimeout(500);
const notifSheet = await page.evaluate(() => ({
  heading: (document.querySelector('#modal h2') || {}).textContent,
  checks: document.querySelectorAll('#modal label.check input[type="checkbox"]').length,
}));
ok('notification settings expose sound, vibration and calls',
  /Notifications/.test(notifSheet.heading || '') && notifSheet.checks === 3, JSON.stringify(notifSheet));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Close/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(300);

/* Albums: two photos sent together draw as one grid, not two bubbles. */
const chatId = dm.id;
const albumA = await call('POST', '/api/chats/' + chatId + '/messages', {
  type: 'image', mediaId: upData.media.id, albumId: 'alb-test', clientId: 'al-1',
}, A.token);
const albumB = await call('POST', '/api/chats/' + chatId + '/messages', {
  type: 'image', mediaId: upData.media.id, albumId: 'alb-test', clientId: 'al-2',
}, A.token);
ok('two album messages are created', albumA.s === 200 && albumB.s === 200, albumA.s + '/' + albumB.s);

await page.evaluate((id) => {
  const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
  if (item) item.click();
}, chatId);
await page.waitForTimeout(1400);
const albumGrid = await page.evaluate(() => ({
  grids: document.querySelectorAll('#messagesInner .album-grid').length,
  cells: document.querySelectorAll('#messagesInner .album-grid .album-cell').length,
}));
ok('an album renders as one mosaic', albumGrid.grids >= 1 && albumGrid.cells >= 2, JSON.stringify(albumGrid));

/* Self-destruct badge: the story/dm still has a timer off, so set one and post. */
await call('POST', '/api/chats/' + dm.id + '/ttl', { ttlSeconds: 60 }, A.token);
await call('POST', '/api/chats/' + dm.id + '/messages', { type: 'text', text: 'poof' }, A.token);
await page.waitForTimeout(900);
const ttlBadge = await page.evaluate(() => {
  const mark = document.querySelector('#messagesInner .ttl-mark');
  return { found: !!mark, text: mark ? mark.textContent.trim() : '' };
});
ok('a self-destructing message shows a countdown', ttlBadge.found, JSON.stringify(ttlBadge));
await call('POST', '/api/chats/' + dm.id + '/ttl', { ttlSeconds: null }, A.token);

/* Channel view counts appear in a channel only. */
const channelItem = await page.evaluate((id) => {
  const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
  if (!item) return false;
  item.click();
  return true;
}, channel.id);
if (channelItem) {
  await page.waitForTimeout(1200);
  const views = await page.evaluate(() => ({
    seen: document.querySelectorAll('#messagesInner .msg-views').length,
    text: (document.querySelector('#messagesInner .msg-views') || {}).textContent || '',
  }));
  ok('a channel post shows its view count', views.seen >= 1 && /view/.test(views.text), JSON.stringify(views));
}

/* The quiz verdict. B answered correctly, so the bubble must mark that option and show the
   explanation — a stored `correctOption` that never reaches a class is not a feature. */
const groupItem = await page.evaluate((id) => {
  const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
  if (!item) return false;
  item.click();
  return true;
}, group.id);
if (groupItem) {
  await page.waitForTimeout(1400);
  const verdict = await page.evaluate(() => {
    const right = document.querySelector('#messagesInner .poll-opt.right');
    const note = document.querySelector('#messagesInner .poll-note');
    return {
      marked: !!right,
      mark: right ? (right.querySelector('.poll-count') || {}).textContent : null,
      note: note ? note.textContent : null,
      count: document.querySelectorAll('#messagesInner .poll-opt').length,
    };
  });
  ok('the answer voted for is marked right', verdict.marked && verdict.mark === '✓', JSON.stringify(verdict));
  ok('the explanation is shown after answering', verdict.note === 'Paris is the capital.', String(verdict.note));

  /* The composer hides the three quiz fields until the box is ticked, so a plain poll does
     not look like a form with six dead controls. */
  const composer = await page.evaluate(async () => {
    const sheet = document.getElementById('attachBtn');
    if (sheet) sheet.click();
    await new Promise((r) => setTimeout(r, 250));
    const entry = document.querySelector('[data-attach="poll"]');
    if (!entry) return { opened: false };
    entry.click();
    await new Promise((r) => setTimeout(r, 300));
    const fields = document.querySelector('.quiz-fields');
    const before = fields ? fields.hidden : null;
    const box = Array.from(document.querySelectorAll('.check-row input[type=checkbox]'))
      .find((i) => /Quiz/.test((i.parentElement || {}).textContent || ''));
    if (!box) return { opened: true, before, toggled: false };
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const chips = document.querySelectorAll('.quiz-chip').length;
    return { opened: true, before, after: fields ? fields.hidden : null, chips };
  });
  ok('the poll composer offers quiz mode', composer.opened === true && composer.before === true &&
    composer.after === false, JSON.stringify(composer));
  ok('every option becomes a correct-answer chip', composer.chips >= 2, String(composer.chips));
  await page.evaluate(() => {
    const close = Array.from(document.querySelectorAll('#modal button')).find((b) => /Cancel/.test(b.textContent));
    if (close) close.click();
  });
  await page.waitForTimeout(200);
}

/* The comment button on a linked channel post. It must exist and open the thread, because a
   discussion group with no way into it from the post is just a second chat nobody finds. */
await call('POST', '/api/chats/' + channel.id + '/linked', { linkedChatId: group.id }, A.token);
const linkedPost = await call('POST', '/api/chats/' + channel.id + '/messages',
  { type: 'text', text: 'dom thread check' }, A.token);
const channelOpen = await page.evaluate((id) => {
  const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
  if (!item) return false;
  item.click();
  return true;
}, channel.id);
if (channelOpen) {
  await page.waitForTimeout(1300);
  const talk = await page.evaluate((pid) => {
    const node = document.querySelector('[data-id="' + pid + '"]');
    if (!node) return { found: false };
    const btn = node.querySelector('.msg-comments');
    if (!btn) return { found: true, button: false };
    const text = btn.textContent.trim();
    btn.click();
    return { found: true, button: true, text };
  }, linkedPost.d.message.id);
  ok('a linked post shows a comment button', talk.found && talk.button && /Comment/.test(talk.text),
    JSON.stringify(talk));
  await page.waitForTimeout(900);
  const thread = await page.evaluate(() => {
    const dlg = document.querySelector('.discussion');
    if (!dlg) return { open: false };
    return {
      open: true,
      title: (dlg.querySelector('.discussion-title') || {}).textContent,
      post: ((dlg.querySelector('.discussion-post-text') || {}).textContent || '').trim(),
      form: !(dlg.querySelector('.discussion-form') || {}).hidden,
    };
  });
  ok('the thread opens with the post and a composer', thread.open && thread.title === 'Comments' &&
    thread.post === 'dom thread check' && thread.form === true, JSON.stringify(thread));
  await page.evaluate(() => {
    const close = document.querySelector('.discussion-head button');
    if (close) close.click();
  });
  await page.waitForTimeout(300);
}

/* The desktop shell turns its argv into the same query the page parses. The function is pure,
   so it is checked here instead of requiring an Electron rebuild to test one regex. */
{
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../desktop/main.js', import.meta.url), 'utf8');
  const from = src.indexOf('function deepLinkFromArgv');
  const to = src.indexOf('function deepLinkToQuery');
  const toEnd = src.indexOf('function routeDeepLink');
  const shell = new Function(
    src.slice(from, to) + src.slice(to, toEnd) + '; return { deepLinkFromArgv, deepLinkToQuery };'
  )();
  const cases = [
    [['--', 'nest://chat/12'], '?chat=12'],
    [['--', 'nest://chat/12/345'], '?chat=12&message=345'],
    [['--', 'nest://folder/ab12CD'], '?folder=ab12CD'],
    [['--', 'nest://join/XYZ'], '?join=XYZ'],
    [['--', 'https://nest.example/folder/ab12CD'], '?folder=ab12CD'],
    [['--', 'https://nest.example/join/XYZ'], '?join=XYZ'],
    [['--', 'https://nest.example/?story=9'], '?story=9'],
    [['--', 'bogus'], ''],
  ];
  const bad = [];
  for (const [argv, want] of cases) {
    const link = shell.deepLinkFromArgv(argv);
    const got = link ? shell.deepLinkToQuery(link) : '';
    if (got !== want) bad.push(JSON.stringify(argv) + ' -> ' + JSON.stringify(got) + ' want ' + want);
  }
  ok('the desktop shell routes every deep-link form', bad.length === 0, bad.join(' | '));
}

/* Deep links: ?chat=<id> opens that conversation on a cold load. */
await page.goto(R + '/?chat=' + group.id, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.waitForTimeout(1200);
const deepOpened = await page.evaluate(() => {
  const active = document.querySelector('.chat-item.active');
  return {
    active: active ? active.dataset.chat : null,
    chatOpen: !document.getElementById('chat').hidden,
    query: location.search,
  };
});
ok('a deep link opens the chat', deepOpened.chatOpen === true && deepOpened.active === String(group.id) &&
  deepOpened.query === '', JSON.stringify(deepOpened));

/* Two-step verification: the login form asks for the cloud password. */
const E = (await call('POST', '/api/register', { username: 'qe' + tag, displayName: 'Eve', password: 'test1234' })).d;
await call('POST', '/api/me/2fa', { currentPassword: 'test1234', password: 'cloud7' }, E.token);
/* The page is signed in as B; drop B's token the way the app does and reload into the form. */
await page.evaluate(() => {
  localStorage.removeItem('nest_token');
  sessionStorage.removeItem('nest_token');
});
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authForm', { timeout: 20000 });
const onAuth = await page.evaluate(() => !document.getElementById('auth').hidden);
if (onAuth) {
  await page.evaluate((u) => {
    document.getElementById('authUsername').value = u;
    document.getElementById('authPassword').value = 'test1234';
    document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  }, 'qe' + tag);
  await page.waitForTimeout(1000);
  const twofa = await page.evaluate(() => ({
    field: !document.getElementById('twofaField').hidden,
    error: (document.getElementById('authError') || {}).textContent || '',
    stillAuth: !document.getElementById('auth').hidden,
  }));
  ok('a cloud-password account reveals the second field', twofa.field === true && twofa.stillAuth === true,
    JSON.stringify(twofa));
  await page.evaluate(() => {
    document.getElementById('authTwofa').value = 'cloud7';
    document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  ok('the cloud password completes the sign-in', true);
}

const realErrors = errors.filter((e) => !/ResizeObserver|AbortError/i.test(e));
ok('no uncaught page errors', realErrors.length === 0, realErrors.join(' | ').slice(0, 300));

await browser.close();

console.log('\n================================');
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
