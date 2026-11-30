# Publish the tunnels and the domain

Three separate things are often mixed up:

1. **A public address for this phone.** Done by a tunnel. Tuna and CloudPub both give you a
   HTTPS name and forward it to `localhost:3000`.
2. **Your own name in the address bar.** `newvisual.ru` instead of `xxx.tuna.am`. This needs
   the tunnel provider to accept the domain, and Tuna does that only on a paid plan for an
   apex domain. Free services can only **redirect** your domain to the tunnel address.
3. **Email on the same domain.** MX and SPF must keep working, so never point the apex NS
   records somewhere else.

Read the section you need.

---

## 1. Tunnel, free (Tuna)

```bash
tuna login --no-browser --insecure-storage
tuna domain list          # prints your permanent free name, e.g. abcdef.tuna.am
tuna http 3000 --subdomain abcdef
```

Put that command in a tmux window next to `node server.js`; if the tunnel dies, the app
looks offline even though the server is fine.

Check it from outside the phone:

```bash
curl -sI https://abcdef.tuna.am/ | head -3      # expect HTTP/2 200
```

---

## 2. Own domain, free: redirect

An apex domain cannot use a CNAME, and a plain DNS provider cannot return an HTTP redirect.
So you need a free **redirect service** that terminates HTTPS for `newvisual.ru` and sends
visitors to your tunnel. [redirect.pizza](https://redirect.pizza) does this on its free plan
(5 hostnames, 250 000 requests/month) and it accepts apex domains through A/AAAA records.

### 2.1 Create the redirect

1. Register at <https://redirect.pizza/register> (no card).
2. **Add redirect** → source hostname `newvisual.ru`, destination
   `https://abcdef.tuna.am` (your Tuna name from step 1).
3. Redirect type **308 permanent**, and enable **path forwarding** and **query parameter
   forwarding** so `newvisual.ru/?chat=12` keeps working.
4. Add a second redirect for `www.newvisual.ru` to the same destination (a source hostname
   is free on the plan).

The panel then shows the DNS records for your account. They are the same for everyone:

| Type | Name | Value | TTL |
| --- | --- | --- | --- |
| A | `@` (newvisual.ru) | `89.106.200.1` | 300 |
| AAAA | `@` (newvisual.ru) | `2a12:5240::1` | 300 |
| CNAME | `www` | `edge.redirect.pizza` | 300 |

Always copy the values from the panel: the addresses are theirs and may change. These are
not Beget's addresses — they belong to the redirect service, which is the point: the request
has to reach them, not Beget's parking page.

**If your DNS editor has no CNAME type** (some simplified editors only offer A/AAAA/MX/TXT,
and some only show CNAME after switching to an advanced mode): skip it and point `www` at
the same addresses instead. A second copy of the A/AAAA pair does exactly the same job, it
just does not follow the service if its IP changes:

| Type | Name | Value | TTL |
| --- | --- | --- | --- |
| A | `www` | `89.106.200.1` | 300 |
| AAAA | `www` | `2a12:5240::1` | 300 |

Then add `www.newvisual.ru` as another source hostname in the redirect panel. The apex
(`@`) can never be a CNAME anyway — DNS forbids it next to the NS/MX records.

### 2.2 Enter them at Beget

Beget → **Домены** → `newvisual.ru` → **DNS-записи** (the zone editor, not "nameservers").

- **Delete** the existing A record for `@` (Beget's parking IP) and any AAAA for `@`.
  A leftover A record next to the new one makes the redirect work only half the time.
- Add the A, AAAA and CNAME rows exactly as above. In Beget's editor the name field is
  `@` for the apex and `www` for the subdomain; leave the trailing dot off.
- **Keep** the `TXT` record `v=spf1 redirect=beget.com` and every `MX` record. They have
  nothing to do with the website and deleting them breaks mail.
- **Keep the NS records** at `ns1.beget.com` / `ns2.beget.com`. You are editing the zone,
  not moving it, so Beget keeps answering for the domain and the redirect service only
  gets the web traffic.

Save, then wait for the TTL (5 minutes here, up to an hour if the old record had a longer
one). Check:

```bash
dig +short newvisual.ru A        # 89.106.200.1
dig +short newvisual.ru AAAA     # 2a12:5240::1
dig +short www.newvisual.ru      # edge.redirect.pizza (or the two addresses)
curl -sI https://newvisual.ru/   # HTTP/2 308, location: https://abcdef.tuna.am/
```

Until step 2.1 is complete on the service side you get their `404 Unable to redirect` page
instead — that is not a DNS error, see 2.2.1.

### 2.2.1 `404 Unable to redirect` from redirect.pizza

That page is the service itself answering, so the DNS part is already done. It means: *the
request arrived, but no redirect exists for this hostname on the account*. Nothing is wrong
with Beget — do not touch the zone.

Checklist, in the redirect.pizza panel:

1. **Hostnames** — is there a row with exactly `newvisual.ru`? Not `https://newvisual.ru`,
   not `newvisual.ru/`, not `www.newvisual.ru` only. The field takes a bare hostname.
2. Is it **paused** or still a **draft**? A paused redirect answers exactly like this.
3. **Destination** — must be `https://<your-name>.tuna.am` (no trailing slash needed) and
   the tunnel must be running for the health check to pass.
4. Save, then wait a minute and reload. The row should go from *awaiting DNS* to a green
   check; HTTPS is issued right after.

Then `www` — it has no record at all yet (`dig +short www.newvisual.ru` is empty). Add
`www.newvisual.ru` as a second hostname and the A/AAAA pair for `www` in Beget (see above).

Verify:

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: newvisual.ru' http://89.106.200.1/
# 404 with no redirect_url  -> the hostname is still missing in the panel
# 308 https://…tuna.am/     -> done
```

### 2.3 What this does and does not give you


- `newvisual.ru` in the address bar → **works**: it redirects, HTTPS included, and the
  certificate is issued by the redirect service.
- `newvisual.ru` staying in the address bar → **no**. It jumps to `*.tuna.am`.
- Push notifications and the service worker are tied to the origin, so after the redirect
  the app runs on the `*.tuna.am` origin. That is fine, but the installed APK and the
  manifest's `newvisual.ru` deep link must point at the tunnel address instead. Set
  `server.url` in `mobile/capacitor.config.json` to the tunnel address, not to the domain.

If you want the domain to stay in the address bar you need one of:

- **Tuna Профи**, 299 ₽/mo, `tuna domain reserve newvisual.ru` (apex is supported, it asks
  for A records on their edge addresses);
- **CloudPub PRO**, 399 ₽/mo;
- **your own VPS** with Caddy or nginx and `ssh -R`, which is the only option where the
  domain, the certificate and the tunnel are all under your control.

---

## 3. Own domain on a tunnel, paid (Tuna)

Only after the plan is active:

```bash
tuna domain reserve newvisual.ru
```

It prints the A records (the apex cannot use a CNAME) or a CNAME if you use a subdomain.
Put them in Beget the same way as above, keep MX/SPF/NS, then:

```bash
tuna http 3000 --domain newvisual.ru
```

Tuna validates DNS and issues a Let's Encrypt certificate; the panel shows the status and
`tuna domain get newvisual.ru` prints the reason if it is stuck. Apex domains get no
failover, which is why Tuna recommends `www` + a redirect from the apex.

Then set `server.url` in `mobile/capacitor.config.json` to `https://newvisual.ru`, and
update the deep-link host in `mobile/AndroidManifest.template.xml` if it changes.

---

## 4. Checking the mail still works

After any DNS edit:

```bash
dig +short newvisual.ru MX      # still Beget's mail servers
dig +short newvisual.ru TXT     # "v=spf1 redirect=beget.com"
```

Send yourself a letter from another provider. If it bounces, an old A/AAAA record is
probably still cached, or an MX record was removed together with the old zone rows.
