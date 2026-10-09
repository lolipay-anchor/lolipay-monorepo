#!/bin/bash
set -u
SRC=${1:-$(dirname "$0")/nginx.conf}; D=$(mktemp -d); trap 'kill $(cat $D/pid) 2>/dev/null; rm -rf $D' EXIT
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
python3 - <<'PY'
import ipaddress, random, urllib.request, sys
random.seed(7)
def ask(a):
    r = urllib.request.Request("http://127.0.0.1:18081/", headers={"X-Test": a})
    return urllib.request.urlopen(r).read().decode().split(" ")
def want(a):
    ip = ipaddress.ip_address(a)
    if ip.version == 4: return str(ip)
    return ":".join(format(int(g, 16), "x") for g in ip.exploded.split(":")[:4])
cases = ["1.2.3.4", "203.0.113.9", "::1", "::", "::ffff:1.2.3.4", "2001:db8::1", "2001:db8::1:2:3:4:5", "fe80::1"]
for mask in range(256):
    for _ in range(3):
        w = [0 if mask >> i & 1 else random.choice([1, 0xf, 0xabc, random.randint(1, 0xffff)]) for i in range(8)]
        cases.append(str(ipaddress.IPv6Address(sum(v << (16 * (7 - i)) for i, v in enumerate(w)))))
bad = 0; seen = set()
for a in cases:
    ra, key = ask(a)
    seen.add(ra.count("::"))
    if key != want(a):
        bad += 1; print("MISMATCH", a, "nginx_remote_addr=", ra, "key=", key, "want=", want(a))
print(f"cases={len(cases)} mismatches={bad} compressed_forms_seen={sorted(seen)}")
sys.exit(1 if bad else 0)
PY
