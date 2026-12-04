# Tests

Run against a throwaway data folder, never the phone's `data/`.

```bash
# 1. a server on a scratch database
rm -rf /tmp/nest-test
DATA_DIR=/tmp/nest-test PORT=4010 node server.js &

# 2. the browser tests need Playwright and a Firefox build
cd tests
npm i playwright   # once, in this folder
npx playwright install firefox

# 3. run them
node apitest.mjs      # server API: Saved Messages, archive, polls, pinned track
node pollanon.mjs     # anonymous polls really are anonymous
node ui.mjs           # chat-list patching, folders, archive, theme, poll, profile music
node saved.mjs        # Saved Messages, history paging, swipe-to-reply
node mobile.mjs       # 393 px phone layout, composer, edge-swipe back, light theme
node audio.mjs        # output sheet, Bluetooth, devicechange fallback
node call.mjs         # three-way mesh call, leave, PiP, 1:1 still works
node captest.mjs      # call ceilings: 6 audio / 4 video, refused above
node offline.mjs      # offline reload keeps the session; 401 signs out
node retry.mjs        # a failed send stays as a retry marker, one copy after retrying
node pollui.mjs       # anonymous poll in the UI, vote and withdraw
node avatars.mjs      # photo upload, media permissions, rendering at every size
node groupcall.mjs    # button visible in a group, mesh forms, screen share reaches peers
node clearall.mjs     # both clear scopes, admin rule, the other window updates live
node update.mjs       # /api/version and the "new version" bar
node polish.mjs       # Telegram-like row and bubble geometry, jump-to-latest pill
node layout.mjs       # image/video boxes, previews, stickers, call-over-story z-order
node messaging.mjs    # v6: rich text, quotes, forwards, silent, effects, view-once,
                      # scheduled sends, cloud drafts, folders, pin and reaction caps
node profiles.mjs     # profile sheet/editor, gallery, tabs, long names and bios
node upload.mjs       # a dropped 4 MB slice resumes and the file still arrives whole
node shells.mjs       # node --check on every entry point + javac for the native bridge
node premium.mjs      # stories, custom emoji, tags, invites, topics, privacy, 2FA, storage
node russian.mjs      # Russian UI, dates, message safety and the account's push language
```

Or all of them, with a fresh server per script:

```bash
./run-all.sh              # every suite
./run-all.sh call captest # only these
```

Each script prints `ok` / `FAIL` lines and exits non-zero on failure. They create
their own accounts, so the registration rate limit (10 per hour per IP) is the one
thing that will bite if you run the whole set repeatedly against the same server.
`run-all.sh` restarts a server with a fresh `DATA_DIR` before each script, which
resets the in-memory limiter; doing it by hand means remembering to restart.

## Upgrading an existing database

`migtest.mjs` is different: it checks that a database written by the previous release
opens unchanged. It needs a server seeded by the *old* code first.

```bash
# 1. run the *previous* release against a scratch folder and create some data.
#    Downloading the old tree is cleaner than stashing: the working copy stays untouched.
mkdir -p /tmp/nest-old-src && git archive HEAD | tar -x -C /tmp/nest-old-src
ln -s "$PWD/node_modules" /tmp/nest-old-src/node_modules
(cd /tmp/nest-old-src && DATA_DIR=/tmp/nest-old PORT=4021 node server.js &)
node tests/seed-old.mjs                       # prints TOKEN=…

# 2. stop that server, then restart the same folder with the new code
DATA_DIR=/tmp/nest-old PORT=4021 node server.js &
node tests/migtest.mjs <TOKEN>
```

It asserts that the old session still works, chats and history are intact, a Saved
Messages chat was backfilled, old messages read as plain unformatted text, and the new
columns and tables (entities, silent, effect, view-once, folders, drafts, scheduling)
accept writes on a database that predates them.

`R=http://host:port node <script>` points any of them at a different server.
