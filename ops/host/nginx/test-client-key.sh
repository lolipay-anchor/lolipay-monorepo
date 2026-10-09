#!/bin/bash
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${1:-$HERE/nginx.conf}
IPJS=${2:-$HERE/../../../services/coordinator/node_modules/@nestjs/throttler/dist/ip.js}
[ -f "$IPJS" ] || { echo "no throttler ip.js at $IPJS"; exit 3; }
command -v node >/dev/null || { echo "node not on PATH"; exit 3; }
D=$(mktemp -d); trap '[ -f $D/pid ] && kill $(cat $D/pid); rm -rf $D' EXIT
mkdir -p $D/logs
awk '/map \$remote_addr \$lolipay_client_key \{/{f=1} f{print} f&&/^[[:space:]]*\}/{exit}' "$SRC" > $D/map.conf
[ -s $D/map.conf ] || { echo "no map extracted from $SRC"; exit 3; }
cat > $D/n.conf <<C
pid $D/pid; error_log $D/logs/e.log; daemon on;
events {}
http { access_log off; client_body_temp_path $D/b; proxy_temp_path $D/p; fastcgi_temp_path $D/f; uwsgi_temp_path $D/u; scgi_temp_path $D/s;
include $D/map.conf;
server { listen 127.0.0.1:18081; set_real_ip_from 127.0.0.1; real_ip_header X-Test; return 200 "\$remote_addr \$lolipay_client_key"; } }
C
/usr/sbin/nginx -p $D -c $D/n.conf -e $D/logs/e.log || { cat $D/logs/e.log; exit 3; }
sleep 0.5
IPJS="$IPJS" python3 - <<'PY'
import ipaddress, json, random, subprocess, urllib.request, sys
random.seed(7)
def ask(a):
    r = urllib.request.Request("http://127.0.0.1:18081/", headers={"X-Test": a})
    return urllib.request.urlopen(r).read().decode().split(" ")
def v6(words):
    return str(ipaddress.IPv6Address(sum(v << (16 * (7 - i)) for i, v in enumerate(words))))
cases = ["1.2.3.4", "203.0.113.9", "::1", "::2", "::", "::ffff:1.2.3.4", "::ffff:203.0.113.9", "::ffff:0:1.2.3.4",
         "::1.2.3.4", "2001:db8::1", "2001:db8::1:2:3:4:5", "fe80::1", "64:ff9b::1.2.3.4"]
for mask in range(256):
    for _ in range(3):
        w = [0 if mask >> i & 1 else random.choice([1, 0xf, 0xabc, random.randint(1, 0xffff)]) for i in range(8)]
        cases.append(v6(w))
        cases.append(v6(w[:4] + [random.randint(0, 0xffff) for _ in range(4)]))
for _ in range(64):
    v4 = ipaddress.IPv4Address(random.getrandbits(32))
    cases += [str(v4), "::ffff:" + str(v4)]
js = "const {normalizeIp}=require(process.env.IPJS);process.stdout.write(JSON.stringify(JSON.parse(require('fs').readFileSync(0)).map(a=>normalizeIp(a))))"
throttler = json.loads(subprocess.run(["node", "-e", js], input=json.dumps(cases), capture_output=True, text=True, check=True).stdout)
def nginx_spelling(t):
    if not t.endswith("/64"): return t
    return ":".join(format(int(g, 16), "x") for g in ipaddress.IPv6Address(t[:-3]).exploded.split(":")[:4])
assert len(throttler) == len(cases), (len(throttler), len(cases))
bad = 0; seen = set(); want_classes = set()
for a, t in zip(cases, throttler):
    ra, key = ask(a)
    seen.add(ra.count("::")); want_classes.add(t)
    if key != nginx_spelling(t):
        bad += 1; print("MISMATCH", a, "nginx_remote_addr=", ra, "nginx_key=", key, "throttler_key=", t)
print(f"cases={len(cases)} throttler_buckets={len(want_classes)} mismatches={bad} compressed_forms_seen={sorted(seen)}")
sys.exit(1 if bad else 0)
PY
