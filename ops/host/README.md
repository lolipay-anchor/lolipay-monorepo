# Host configuration

The serving layer — eight nginx sites, `nginx.conf`, the websocket upgrade map, the Cloudflare
real-IP include `cloudflare-realip.conf` and the systemd units — lived only on the VPS and in no
repository. Losing the machine meant rebuilding it from
memory. These are copies, kept here so that is no longer true.

**They are a record, not the source of truth.** Nothing deploys from this directory. If you
change something in `/etc`, copy it back here in the same commit, or the next person will trust
a file that has drifted. That is what happened from 2026-08-27 until the copies here were brought
level: the API site gained its `/auth` rate limit and the landing unit four `Environment=` keys,
the copies here kept the old versions, and in that time the restore steps below would have
reinstalled both regressions. Nothing
compares these copies automatically — `drift_report` in `ops/backup/` covers the seven backup
artifacts only — so compare by hand:

```bash
for f in ops/host/nginx/sites-available/*; do
  cmp "$f" "/etc/nginx/sites-available/$(basename "$f")" && echo "$(basename "$f") identical"
done
cmp ops/host/nginx/nginx.conf /etc/nginx/nginx.conf && echo nginx.conf identical
for c in ops/host/nginx/conf.d/*; do
  cmp "$c" "/etc/nginx/conf.d/$(basename "$c")" && echo "$(basename "$c") identical"
done
for u in ops/host/systemd/*; do
  cmp "$u" "/etc/systemd/system/$(basename "$u")" && echo "$(basename "$u") identical"
done
for s in $(ls /etc/nginx/sites-enabled); do
  [ -e "ops/host/nginx/sites-available/$s" ] || echo "no copy of site $s"
done
for c in $(ls /etc/nginx/conf.d); do
  [ -e "ops/host/nginx/conf.d/$c" ] || echo "no copy of conf.d $c"
done
for u in $(ls /etc/systemd/system | grep -F lolipay); do
  [ -e "ops/host/systemd/$u" ] || [ -e "ops/backup/$u" ] || echo "no copy of unit $u"
done
```

Every `cmp` must say `identical`, the site and `conf.d` loops must print nothing — the `cmp` loops
only compare the copies that exist here, so a file added on the host and never copied back is
caught by these two alone — and the unit loop must name
exactly the four probe units below and nothing else. On 2026-09-30 that is what the block prints:
13 `identical` lines — 7 sites, `nginx.conf`, the upgrade map and the 4 units tracked here — and
four `no copy of unit` lines: `lolipay-heartbeat.service`, `lolipay-heartbeat.timer`,
`lolipay-frontend-serving.service`, `lolipay-frontend-serving.timer`, on-box liveness probes that
exist on the host and are intentionally not tracked here (see below). The five backup units in
`ops/backup/` are not in the `cmp` loop above; `drift_report` compares them byte for byte on every
backup run, and the last loop only confirms they have a copy. From 2026-10-09 the block prints 15
`identical` lines: 8 sites (`lolipay-default` added), `nginx.conf`, 2 `conf.d` files
(`cloudflare-realip.conf` added) and the 4 units. (For a few hours that day a third,
`cloudflare-worker.conf`, was installed and tracked; it was removed — see below.)

## Layout

```
nginx/nginx.conf         the http block: the lolipay_auth_client rate-limit zone the API site references, and its key map
nginx/sites-available/   one file per subdomain; `lolipay` is the API, `lolipay-www` redirects www to the apex,
                         `lolipay-default` refuses every name that is not ours
nginx/conf.d/            the websocket upgrade map and the Cloudflare real-IP include, both in the http block
nginx/test-client-key.sh checks the rate-limit key map against the coordinator throttle's normalizeIp; run it
                         after editing the map or upgrading @nestjs/throttler
systemd/                 one unit per Next.js app
```

The five backup units are in `ops/backup/`, with their own install steps.

## The visitor's real IP behind Cloudflare

Since 2026-10-09 the five lolipay.app names are proxied by Cloudflare, so every connection nginx
accepts through them comes from a Cloudflare edge. `conf.d/cloudflare-realip.conf` trusts
`CF-Connecting-IP` from Cloudflare's published ranges only, which rewrites `$remote_addr` — and
with it the access log, the `lolipay_auth_client` limit key and the `X-Forwarded-For` entry nginx
appends — to the visitor. The coordinator's throttle keys on Express's `req.ip`, which with `trust
proxy` set to 1 (`http-setup.ts`) is that last `X-Forwarded-For` entry; it does not read
`X-Real-IP`. A direct-to-origin client is not in those ranges, so a forged header is ignored. The
ranges are copied verbatim from https://www.cloudflare.com/ips-v4 and `/ips-v6`, fetched 2026-10-09
(15 IPv4, 7 IPv6). The two directions of drift are not equally safe. If Cloudflare adds a range,
traffic from it is logged and limited by its edge address — the old behaviour, never a spoofable
one. If Cloudflare removes a range, this file still trusts it, and whoever is later given those
addresses can set `CF-Connecting-IP` to anything and choose their own log line and rate-limit key.
The check below catches both, and is run by hand rather than on a timer. It sorts both sides and
prints nothing while the file is current:

```bash
diff <(grep -oE '[0-9a-f:.]+/[0-9]+' /etc/nginx/conf.d/cloudflare-realip.conf | sort) \
  <({ curl -fsS https://www.cloudflare.com/ips-v4; echo; curl -fsS https://www.cloudflare.com/ips-v6; echo; } | grep -v '^$' | sort)
```

## What reaches the origin, and what is refused

Trusting `CF-Connecting-IP` from Cloudflare's ranges trusts every Cloudflare customer, not only
lolipay's zone. Two things narrow that, both in place since 2026-10-09:

- **`lolipay-default` is the `default_server`** on 80 and 443, IPv4 and IPv6. A name that is not
  ours gets `return 444` on 80; on 443 the TLS handshake is refused (`ssl_reject_handshake on`,
  nginx 1.19.4 or later; this host runs 1.24.0) unless the SNI is one of ours, and a request whose
  `Host` is not ours after a valid handshake also gets `444`. Before this, any unknown name fell
  through to the API site.
- **The four Next.js apps listen on `127.0.0.1` only** (`-H 127.0.0.1` in each unit), so
  `admin` on 3002 and the rest are reachable through nginx and TLS, never on the public address.
  `deploy.sh` reads the port with `grep -oP 'next start -p \K[0-9]+'`, so `-p` must stay directly
  after `next start`.

**Requests from Cloudflare Workers are accepted, on purpose.** For a few hours on 2026-10-09 every
port-443 site answered `403` to a request carrying `CF-Worker`, and that was removed the same day.
Cloudflare's HTTP request headers reference says a cross-zone Worker subrequest arrives with
`CF-Connecting-IP` set to `2a06:98c0:3600::103`, so another customer's Worker cannot choose its
own log line or rate-limit key; pointing another zone's Host or SNI at this origin is an
Enterprise-only override, and a name that is not ours is refused by `lolipay-default` anyway. The
`403` added nothing to those, and it refused every wallet hosted on a Worker on `stellar.toml`,
SEP-10 and SEP-24, which an anchor cannot do.

One consequence follows, and it is wider than `/auth`. Every cross-zone Worker request shares one
rate-limit bucket, the /64 `2a06:98c0:3600::/64`, in nginx on `/auth` and in the coordinator on
**every throttled route**: `HeartbeatThrottlerGuard`, which extends `ThrottlerGuard` and keeps its
address grouping, is registered as the global `APP_GUARD` in `services/coordinator/src/app.module.ts`
and only the Didit webhook route opts out (`SkipThrottle` appears in
`services/coordinator/src/kyc/didit-webhook.controller.ts` and nowhere else).
What matters is the routes a wallet's backend calls, which are the ones a Worker-hosted wallet reaches from that /64. The tightest are hourly: 60 an hour on
`POST /sep24/transactions/deposit/interactive` and `/sep24/transactions/withdraw/interactive`
(`services/coordinator/src/sep24/sep24.controller.ts:88`, `:103`) and 40 an hour on SEP-12
`PUT /customer` (the `@Put()` handler in `services/coordinator/src/kyc/sep12.controller.ts`). SEP-10 `/auth` is 120 a
minute in the coordinator (`services/coordinator/src/sep10/sep10.controller.ts:11`, `:18`) and
10 a second, burst 20, in nginx. The popup's own routes, such as `interactive/:id/fund-tx` and
`release-tx`, are outside that bucket: the popup's scripts fetch them from the depositor's browser
(`services/coordinator/src/sep24/sign-script.ts`) with the session cookie the popup set, so
legitimate requests to them never come from a Worker. One free Worker can spend the allowances
above and lock every Worker-hosted wallet out of them for the rest of the window. This is accepted on testnet. The upgrade path is to key that one prefix by
`$http_cf_worker` (the Worker's zone) in both layers: in the nginx map, and in the coordinator's
throttle tracker, which is a source change for the `backend-engineer`.

Two Cloudflare settings this depends on:

- **Same-zone Worker subrequests are the one path where the header is the sender's.** Cloudflare's
  HTTP request headers reference says that in a same-zone Worker subrequest `CF-Connecting-IP` is
  copied from `X-Real-IP`, which the Worker script can set to anything. Anyone can create a zone
  whose name points at this origin and run a Worker on it, so such a request arrives from
  Cloudflare's ranges with a chosen address. **`lolipay-default` is the only control on that
  path until step 5 below**: the request carries the other zone's SNI and `Host`, and is refused. Do not loosen
  `lolipay-default`, and do not add a `server_name` that is not ours to any site.
- **Pseudo IPv4 (Network settings) must stay `Off` or `Add header`.** `Overwrite headers` replaces
  `CF-Connecting-IP` with a pseudo IPv4 address from Class E for an IPv6 visitor, which both layers
  then key as one IPv4 address, so the /64 grouping in both layers no longer applies.

Check, from this host:

```bash
curl -sk --resolve attacker.example:443:127.0.0.1 https://attacker.example/   # exit 35, handshake refused
curl -s -H 'Host: attacker.example' http://127.0.0.1/                          # exit 52, empty reply
curl -sk -o /dev/null -w '%{http_code}\n' --resolve lolipay.app:443:127.0.0.1 -H 'CF-Worker: x' https://lolipay.app/.well-known/stellar.toml   # 200
ss -ltn | grep -E ':300[1-4] '                                                 # every line 127.0.0.1
```

## `lolipay.app/evidence/` — public images for funder documents

Since 2026-10-10 the `lolipay-landing` site serves `https://lolipay.app/evidence/<file>` from
`/var/www/lolipay-evidence/` (root-owned, directory 0755, files 0644), so a Google Doc can import
screenshots by URL. Only names ending in `.png`, `.jpg` or `.jpeg` are served, the extension matched in
any letter case (the file name itself is still case-sensitive on disk); everything else under the
prefix, the bare `/evidence/` included, is a 404 from nginx (`^~` keeps it away from the Next.js
proxy), and there is no listing. Any path with a component starting with a dot is a 404, and so is a
symlink (`disable_symlinks on`; nginx's own 403 for it is mapped to 404), so only regular files placed
here are served. Anything put here is public to the whole internet, so nothing goes
in but images meant for a reader. nginx sends `Cache-Control: max-age=3600` and `nosniff`; as
measured that day Cloudflare rewrote the browser-facing header to `max-age=14400` (most likely the zone's
Browser Cache TTL; the setting was not read), and its edge kept serving a deleted file (`cf-cache-status: HIT`) — so a file
removed here can stay public for an hour, longer in a browser, unless it is purged in Cloudflare.
Cloudflare caches the 404 as well (measured in review on 2026-10-10: a second request for a missing name came back
`404`, `cf-cache-status: HIT`, `max-age=14400`), so **install the file first, then request its URL —
never request a name before its file exists**, or the edge can keep answering 404 after the upload.
Install with `sudo install -m 0644 -o root -g root <src> /var/www/lolipay-evidence/<name>`. To test a
guard without seeding the edge, ask the origin directly:
`curl -s -o /dev/null -w '%{http_code}\n' --resolve lolipay.app:443:127.0.0.1 https://lolipay.app/evidence/<name>`.
The directory is in no backup set; an empty one only means every image 404s. Check with
`curl -sI https://lolipay.app/evidence/` (must be 404, not Next.js's 308).

## Known gaps, and how to close them

Two gaps remain, both open on 2026-10-09.

- **`www.lolipay.app` is not proxied.** Its DNS record is grey-cloud and resolves to this host's
  public address, so the origin's address is published, and a client that connects to it directly
  reaches every site, the API included, without passing Cloudflare.
- **Anything that leaves from Cloudflare's ranges is trusted to set `CF-Connecting-IP`.** That is
  meant for proxied HTTP, but a Spectrum application or any other path that relays a raw TCP
  stream from those ranges arrives with whatever header the sender wrote, and chooses its own log
  line and rate-limit key.

Proxying `www` alone does not close either: the address stays in DNS history. The fix is three
parts, in this order. None of it is applied, because the first steps are in the Cloudflare
dashboard.

1. **Cloudflare: SSL/TLS mode is Full (strict).** Authenticated Origin Pulls requires Full or
   higher.
2. **Cloudflare: proxy `www.lolipay.app`** (orange cloud). Then, from this host:
   `dig +short @1.1.1.1 www.lolipay.app` returns only Cloudflare addresses, and
   `sudo certbot renew --dry-run --cert-name www.lolipay.app` passes — its webroot challenge on
   port 80 now arrives through Cloudflare.
3. **Make a client certificate for zone-level Authenticated Origin Pulls.** Cloudflare's zone-level
   setup page (updated 2026-04-16) requires your own certificate: a CA, and a leaf signed by it
   with `basicConstraints=CA:FALSE`. The Cloudflare-provided certificate is the separate *global*
   setting, which Cloudflare's own page says is shared across all Cloudflare accounts and proves
   only that a request came from Cloudflare's network — not enough for the second gap. Generate
   both the CA and the leaf, and both their private keys, on a machine other than this host; nginx
   needs only the CA's certificate. Keep the CA's private key off this host and out of every
   repository.
4. **Cloudflare: upload the leaf and its key** under SSL/TLS → Origin Server → Authenticated
   Origin Pulls → Zone-level, **then switch Zone-level on.** This is safe before nginx changes:
   Cloudflare offers the certificate only when the origin asks for one. Once the upload is
   accepted, delete the local copies of the leaf and its key; Cloudflare holds the only one it
   needs, and a new leaf can be signed from the CA if it is ever replaced.
5. **nginx: require it on every port-443 site except `lolipay-default`** — the five proxied
   names and `www`. Copy the CA certificate (not its key) to `/etc/nginx/cloudflare-aop-ca.pem`,
   add to each of those six `server` blocks

   ```
   ssl_client_certificate /etc/nginx/cloudflare-aop-ca.pem;
   ssl_verify_client on;
   ```

   copy the edited site files back here, then
   `sudo nginx -t && sudo systemctl reload nginx`, and grep `/var/log/nginx/error.log` for a new
   `[emerg]` — a reload exits 0 even when nginx rejects the configuration. If any public URL
   stops answering, take the two lines out and reload; that is the whole rollback.
6. **Prove it.** Every public URL still answers through Cloudflare. From this host, a request
   that skips Cloudflare is refused:

   ```bash
   curl -sk -o /dev/null -w '%{http_code}\n' --resolve api.lolipay.app:443:127.0.0.1 https://api.lolipay.app/health   # 400, no certificate
   curl -sk -o /dev/null -w '%{http_code}\n' --resolve www.lolipay.app:443:127.0.0.1 -H 'Host: api.lolipay.app' https://www.lolipay.app/health   # 421
   ```

   The second line is the one that matters: nginx chooses TLS settings by SNI and the site by
   `Host`, so a client could otherwise shake hands as `www` and then ask for the API. nginx
   refuses that with `421` when the site the `Host` selects verifies client certificates; this
   was checked on nginx 1.24.0 with a throwaway two-site configuration on 2026-10-09, which also
   answered `400` without a certificate and `200` with one. In that test the `www` site did not
   verify, so the `421` comes from the API site verifying; `www` is in step 5 so that it, too,
   refuses a client that skips Cloudflare.
7. **Firewall: 80 and 443 from Cloudflare's ranges only.** `ufw` is installed and inactive. The
   ranges are taken from `cloudflare-realip.conf`, the file the range check above keeps current,
   so the firewall and nginx trust the same list. SSH is allowed first so enabling it cannot lock
   the host out. The block counts the ranges it extracts against the file's `set_real_ip_from`
   lines (22 on 2026-10-09: 15 IPv4, 7 IPv6) and against the rules `ufw` accepted, and enables
   nothing unless all three agree. The coordinator, MinIO and Postgres publish nothing on a public
   address (`ss -ltn`), so Docker's own rules do not bypass this.

   ```bash
   F=/etc/nginx/conf.d/cloudflare-realip.conf
   R=$(grep -oE '[0-9a-f:.]+/[0-9]+' "$F"); N=$(printf '%s\n' "$R" | grep -c .)
   if [ "$N" -gt 0 ] && [ "$N" -eq "$(grep -c '^set_real_ip_from ' "$F")" ]; then
     if sudo ufw allow 22/tcp && sudo ufw default deny incoming && sudo ufw default allow outgoing; then
       ok=0; for r in $R; do sudo ufw allow proto tcp from "$r" to any port 80,443 && ok=$((ok+1)); done
       if [ "$ok" -eq "$N" ]; then sudo ufw enable; else echo "only $ok of $N rules added, not enabled"; fi
     else
       echo "ssh/default rules failed, not enabled"
     fi
   else
     echo "extracted $N ranges, file disagrees, nothing changed"
   fi
   ```

   From a machine outside Cloudflare, a connection to the origin's address on 443 then times out.
   Rollback is `sudo ufw disable`, which removes every rule from the running firewall at once.
   When the range check reports a change, update `cloudflare-realip.conf` first, then re-run the
   block, and remove the rule for any range Cloudflare dropped with `sudo ufw delete allow proto
   tcp from <range> to any port 80,443`.

`nginx.conf` logs in `combined_host`: the combined format with `"$host"` appended, so traffic can
be split by subdomain. Fields 1–9 are unchanged, so `awk '$9==...'` on the status still works.

## Restoring after a rebuild

Certificates come before anything in the block below. Six of the eight site files — all but
`lolipay-frontends`, a port-80 redirect, and `lolipay-default`, which refuses the handshake and
needs no certificate — reference a certificate under `/etc/letsencrypt` and
include two files certbot keeps there, `options-ssl-nginx.conf` and `ssl-dhparams.pem`, so the
block's `nginx -t` cannot pass until all of them exist. `certbot certonly --standalone` issues
certificates but never writes those two files; the nginx plugin writes them, and only after it has
checked that the configuration it finds already loads (certbot 2.9.0, the version on this host).
One way through, not rehearsed: on a fresh install, while the stock `default` site is still
enabled, issue each lineage listed further down with the authenticator listed for it — the nginx
plugin's first run writes the two files — or restore all of `/etc/letsencrypt` from a copy, which
none of the backups in `ops/backup/` holds; then run the block.

`nginx -t` passes only once `nginx.conf`, `conf.d/` and the sites are all in place: the `lolipay`
site references `zone=lolipay_auth_client` from `nginx.conf` and `$lolipay_connection_upgrade`
from `conf.d/lolipay-upgrade.conf`, and without either it fails for every site at once. A fresh
nginx install also enables a `default` site, which this host does not enable; the block removes
it, and starts nginx if it is not running.

```bash
sudo cp ops/host/nginx/nginx.conf /etc/nginx/nginx.conf
sudo cp ops/host/nginx/conf.d/* /etc/nginx/conf.d/
sudo cp ops/host/nginx/sites-available/* /etc/nginx/sites-available/
sudo rm -f /etc/nginx/sites-enabled/default
for s in lolipay lolipay-admin lolipay-app lolipay-default lolipay-frontends lolipay-landing lolipay-lp lolipay-www; do
  sudo ln -sf "/etc/nginx/sites-available/$s" "/etc/nginx/sites-enabled/$s"
done
sudo install -d -m 0755 -o root -g root /var/www/lolipay-evidence
sudo nginx -t && sudo systemctl reload-or-restart nginx

sudo cp ops/host/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now lolipay-web lolipay-lp lolipay-admin lolipay-landing
```

Then the backup units, from `ops/backup/README.md`. The two on-box liveness probes described below
are intentionally not tracked here and come back by hand.

TLS is not here. Certificates are issued by certbot and live in `/etc/letsencrypt`, and the site
files reference them, so a rebuilt host needs them before these configs load. There are four
lineages for the six names: `api.lolipay.app`; `app.lolipay.app`, which also carries
`admin.lolipay.app` and `lp.lolipay.app`; `lolipay.app`; and `www.lolipay.app`. The first three
renew through the nginx authenticator (`certbot --nginx`); `www.lolipay.app` renews through the
webroot at `/var/www/html`, which is why `lolipay-www` serves `/.well-known/acme-challenge/` from
there on port 80. `certbot.timer` does the renewing.

## The two probes — on the host, intentionally not tracked here

`lolipay-heartbeat.timer` runs `lolipay-heartbeat.service` every two minutes: it asks
`https://api.lolipay.app/health` the way a user would and pages after three consecutive
failures. `lolipay-frontend-serving.timer` runs `lolipay-frontend-serving.service` every five
minutes: it checks that each of the four Next.js apps is serving the build its last deploy
recorded, and pages after three consecutive bad probes. Both are `oneshot` units run as `lolipay`,
and both are on-box liveness probes that exist on the host and are intentionally not tracked here:
they and the scripts they run belong to the host's local tooling, which stays out of this
repository and out of every backup archive.

Two things follow. A rebuilt host does not get them from this directory — they come back by hand.
And **both run on this host**: a machine that is down cannot report itself down, and nothing off
the box watches it. As of 2026-09-30 the heartbeat has never posted an alert — its journal has
`DOWN` lines but no `ALERT POSTED` line — and the frontend probe has posted once: four alerts at
2026-09-21 15:19 UTC, when no deploy had yet recorded a build for any of the four (all four
`BLIND`), and four recovery notices at 17:52. The pattern below is lowercase on purpose: an
all-lowercase `-g` matches regardless of case, and an uppercase one misses `recovery notice
posted`.

```bash
sudo journalctl -u lolipay-heartbeat.service --no-pager -g posted
sudo journalctl -u lolipay-frontend-serving.service --no-pager -g posted
```

## What is not here

The coordinator, Postgres and MinIO run under docker compose — project `lolipayprod` on
`services/coordinator/docker-compose.prod.yml`, three containers — and are restored from
`ops/backup/README.md`, not from this directory. None of the three containers declares a
healthcheck (`docker inspect --format '{{json .Config.Healthcheck}}' <name>` prints `null` for
all three), so `Up` in `docker ps` says the process exists, not that it answers.

## The API site, and why it looks the way it does

Three things in `nginx/sites-available/lolipay` were corrected on 2026-08-22 and should not be
reverted; the `/auth` rate-limit block added on 2026-08-27 is explained in `ops/nginx/README.md`.

**`client_max_body_size 6m`** — the default is 1 MB while the application accepts 5 MB uploads.
A payment-proof photo from a phone is routinely between the two, so nginx rejected it with an
HTML 413 the API client could not parse. The provider saw a generic failure and believed the
proof had been filed. Six is deliberately above the application's own limit, so the application
is the one that answers, in JSON.

**`Connection $lolipay_connection_upgrade`** — this was previously the literal string
`upgrade` on every request. Ordinary HTTP calls then carried an upgrade header with nothing to
upgrade to, which defeats upstream keepalive. The map sends `upgrade` only when the client
actually asked for one, and `close` otherwise.

**`proxy_read_timeout 60s` on `location /`** — it was 3600s for everything, so any stalled
plain HTTP request held a worker connection for an hour. The long timeout now applies only to
the websocket block, which genuinely needs it.

**`location /socket.io/`** — the websocket block, and the one place that forwards the `Upgrade`
header. It is for socket.io, which the coordinator's realtime gateway serves under the namespace
`/ws` and the clients open with `io(baseUrl + '/ws')`; a socket.io namespace is not an HTTP path,
and every request for it arrives at `/socket.io/`. Until 2026-09-30 this block was written as
`location /ws`, matched nothing, and every upgrade fell through to `location /`, which forwards no
`Upgrade` header. So from 2026-08-22, when `521df7e` moved the `Upgrade` header off `location /`
into a `/ws` block no request reaches, until 2026-09-30, no websocket could connect through nginx;
before that `location /` forwarded it. Nothing looked broken, because socket.io's long-polling
requests to the same path were served through `location /` all along. The one line was changed by
hand at 20:27 UTC on 2026-09-30, and the first `101 Switching Protocols` lines in the logs kept on
this host (from 2026-09-16, as of 2026-10-01) are the two right after it, at 20:28:58 and 20:29:16. Check with
`sudo zgrep -h socket.io /var/log/nginx/access.log* | awk '$9==101'`.
