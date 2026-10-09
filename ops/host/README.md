# Host configuration

The serving layer — eight nginx sites, `nginx.conf`, the websocket upgrade map and the systemd
units — lived only on the VPS and in no repository. Losing the machine meant rebuilding it from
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
for u in $(ls /etc/systemd/system | grep -F lolipay); do
  [ -e "ops/host/systemd/$u" ] || [ -e "ops/backup/$u" ] || echo "no copy of unit $u"
done
```

Every `cmp` must say `identical`, the site loop must print nothing, and the unit loop must name
exactly the four probe units below and nothing else. On 2026-09-30 that is what the block prints:
13 `identical` lines — 7 sites, `nginx.conf`, the upgrade map and the 4 units tracked here — and
four `no copy of unit` lines: `lolipay-heartbeat.service`, `lolipay-heartbeat.timer`,
`lolipay-frontend-serving.service`, `lolipay-frontend-serving.timer`, on-box liveness probes that
exist on the host and are intentionally not tracked here (see below). The five backup units in
`ops/backup/` are not in the `cmp` loop above; `drift_report` compares them byte for byte on every
backup run, and the last loop only confirms they have a copy. From 2026-10-09 the block prints
16 `identical` lines: 8 sites (`lolipay-default` added), `nginx.conf`, 3 `conf.d` files
(`cloudflare-realip.conf` and `cloudflare-worker.conf` added) and the 4 units.

## Layout

```
nginx/nginx.conf         the http block: the lolipay_auth_client rate-limit zone the API site references, and its key map
nginx/sites-available/   one file per subdomain; `lolipay` is the API, `lolipay-www` redirects www to the apex,
                         `lolipay-default` refuses every name that is not ours
nginx/conf.d/            the websocket upgrade map, the Cloudflare real-IP include and the CF-Worker map, all in the http block
nginx/test-client-key.sh checks the rate-limit key map against Python's ipaddress; run it after editing the map
systemd/                 one unit per Next.js app
```

The five backup units are in `ops/backup/`, with their own install steps.

## The visitor's real IP behind Cloudflare

Since 2026-10-09 the five lolipay.app names are proxied by Cloudflare, so every connection nginx
accepts comes from a Cloudflare edge. `conf.d/cloudflare-realip.conf` trusts `CF-Connecting-IP`
from Cloudflare's published ranges only, which rewrites `$remote_addr` — and with it the access
log, the `lolipay_auth_client` limit key and the `X-Forwarded-For` entry nginx appends — to the
visitor. The coordinator's throttle keys on Express's `req.ip`, which with `trust proxy` set to 1
(`http-setup.ts`) is that last `X-Forwarded-For` entry; it does not read `X-Real-IP`. A direct-to-origin client is not in those ranges, so a forged header is
ignored. The ranges are copied verbatim from https://www.cloudflare.com/ips-v4 and `/ips-v6`,
fetched 2026-10-09 (15 IPv4, 7 IPv6). The two directions of drift are not equally safe. If
Cloudflare adds a range, traffic from it is logged and limited by its edge address — the old
behaviour, never a spoofable one. If Cloudflare removes a range, this file still trusts it, and
whoever is later given those addresses can set `CF-Connecting-IP` to anything and choose their own
log line and rate-limit key. The check below catches both, and is run by hand rather than on a
timer. It sorts both sides and prints nothing while the file is current:

```bash
diff <(grep -oE '[0-9a-f:.]+/[0-9]+' /etc/nginx/conf.d/cloudflare-realip.conf | sort) \
  <({ curl -fsS https://www.cloudflare.com/ips-v4; echo; curl -fsS https://www.cloudflare.com/ips-v6; echo; } | grep -v '^$' | sort)
```

## What reaches the origin, and what is refused

Trusting `CF-Connecting-IP` from Cloudflare's ranges trusts every Cloudflare customer, not only
lolipay's zone. Three things narrow that, all in place since 2026-10-09:

- **`lolipay-default` is the `default_server`** on 80 and 443, IPv4 and IPv6. A name that is not
  ours gets `return 444` on 80; on 443 the TLS handshake is refused (`ssl_reject_handshake on`,
  nginx 1.19.4 or later; this host runs 1.24.0) unless the SNI is one of ours, and a request whose
  `Host` is not ours after a valid handshake also gets `444`. Before this, any unknown name fell
  through to the API site.
- **A request carrying `CF-Worker` gets `403`** on every port-443 lolipay site. Cloudflare sets that
  header on subrequests a Worker makes, so another customer's Worker cannot reach the origin
  through our names and set its own `CF-Connecting-IP`. lolipay runs no Worker: `git grep -nIi -E
  'cf-worker|wrangler|workers\.dev' -- . ':!*.md'` finds nothing (markdown is excluded because
  this paragraph names all three). The map is `conf.d/cloudflare-worker.conf`; the
  `if` is the first line of each site's 443 server.
- **The four Next.js apps listen on `127.0.0.1` only** (`-H 127.0.0.1` in each unit), so
  `admin` on 3002 and the rest are reachable through nginx and TLS, never on the public address.
  `deploy.sh` reads the port with `grep -oP 'next start -p \K[0-9]+'`, so `-p` must stay directly
  after `next start`.

Check, from this host:

```bash
curl -sk --resolve attacker.example:443:127.0.0.1 https://attacker.example/   # exit 35, handshake refused
curl -s -H 'Host: attacker.example' http://127.0.0.1/                          # exit 52, empty reply
curl -sk -o /dev/null -w '%{http_code}\n' --resolve api.lolipay.app:443:127.0.0.1 -H 'CF-Worker: x' https://api.lolipay.app/health   # 403
ss -ltn | grep -E ':300[1-4] '                                                 # every line 127.0.0.1
```

Two known gaps remain. Ports 80 and 443 are open to any address, so a client that skips Cloudflare
reaches nginx directly; a host firewall allowing only Cloudflare's ranges would close that, and is
not in place. And a Cloudflare zone that sends our SNI and `Host` to this origin is still accepted;
Authenticated Origin Pulls with a zone-level certificate would close that, and is not in place.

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

`nginx.conf` goes first: the `lolipay` site references `zone=lolipay_auth`, and without the zone
`nginx -t` fails for every site at once. A fresh nginx install also enables a `default` site,
which this host does not enable; the block removes it, and starts nginx if it is not running.

```bash
sudo cp ops/host/nginx/nginx.conf /etc/nginx/nginx.conf
sudo cp ops/host/nginx/conf.d/* /etc/nginx/conf.d/
sudo cp ops/host/nginx/sites-available/* /etc/nginx/sites-available/
sudo rm -f /etc/nginx/sites-enabled/default
for s in lolipay lolipay-admin lolipay-app lolipay-default lolipay-frontends lolipay-landing lolipay-lp lolipay-www; do
  sudo ln -sf "/etc/nginx/sites-available/$s" "/etc/nginx/sites-enabled/$s"
done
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
