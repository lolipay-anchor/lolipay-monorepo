#!/usr/bin/env python3
import sys, re, base64, binascii, traceback

PLACEHOLDER = re.compile(
    r"your[_-]?|example|sample|dummy|placeholder|changeme|<[^<>]+>|xxxx|test[_-]?key|redacted|\.\.\.",
    re.IGNORECASE,
)

PATTERNS = [
    (re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----"), "private key block"),
    (re.compile(r"(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])"), "Stellar secret seed"),
    (re.compile(r"0x[a-fA-F0-9]{64}(?![a-fA-F0-9])"), "raw hex private key"),
    (re.compile(r"AKIA[0-9A-Z]{16}(?![0-9A-Z])"), "AWS access key id"),
    (re.compile(r"(?=(AIza[0-9A-Za-z_\-]{35}))"), "Google API key"),
    (re.compile(r"(?=(xox[baprs]-[0-9A-Za-z-]{10,200}))"), "Slack token"),
    (re.compile(r"(?=((?<![A-Za-z]{2})sk-[A-Za-z0-9]{20}))"), "generic sk- key"),
    (re.compile(r"(?=sk-[A-Za-z0-9]*(sk-[A-Za-z0-9]{20}))"), "generic sk- key"),
    (re.compile(r"(?=((?<![A-Za-z]{2})sk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{20}))"), "generic sk- key"),
    (re.compile(r"(?=(gh[pousr]_[A-Za-z0-9]{30,36}))"), "GitHub token"),
    (re.compile(r"(?=(gh[pousr]_[A-Za-z0-9_]{30,36}))"), "GitHub token"),
    (re.compile(r"(?=(github_pat_[A-Za-z0-9_]{40,82}))"), "GitHub token"),
    (re.compile(r"(?i)(?:secret|private[_-]?key|seed|mnemonic|api[_-]?key|apikey|access[_-]?token|password|passwd|client[_-]?secret)\s*[:=]\s*['\"][^'\"\n]{8,}['\"]"), "hardcoded credential"),
]

SEED_AT = re.compile(r"(?=(S[A-Z2-7]{55}))")

def is_seed(s):
    raw = base64.b32decode(s)
    return raw[0] == 0x90 and binascii.crc_hqx(raw[:-2], 0) == int.from_bytes(raw[-2:], "little")

def main():
    text = sys.stdin.read()
    hits = []
    for line in text.splitlines():
        body = line[1:] if line.startswith("+") else line
        if any(is_seed(m.group(1)) for m in SEED_AT.finditer(body)):
            hits.append("Stellar secret seed")
            continue
        for pat, label in PATTERNS:
            if any(not PLACEHOLDER.search(m.group(1 if pat.groups else 0)) for m in pat.finditer(body)):
                hits.append(label)
                break
    if hits:
        sys.stderr.write("\nCOMMIT REJECTED - a possible secret was detected in the staged changes:\n")
        for h in sorted(set(hits)):
            sys.stderr.write("   - " + h + "\n")
        sys.stderr.write("\nMove the secret into .env (gitignored) and reference it through an env var.\n"
                         "If this is genuinely a false positive: git commit --no-verify\n\n")
        sys.exit(1)
    sys.exit(0)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(2)
