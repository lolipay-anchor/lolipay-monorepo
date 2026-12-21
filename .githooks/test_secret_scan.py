#!/usr/bin/env python3
import base64, binascii, hashlib, os, subprocess, sys

SCANNER = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "secret_scan.py")


def rc(line, enc="utf-8:surrogateescape"):
    data = ("+" + line + "\n").encode("utf-8", "surrogateescape")
    env = {**os.environ, "PYTHONIOENCODING": enc}
    return subprocess.run([sys.executable, SCANNER], input=data, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env).returncode


def strkey(version, body):
    payload = bytes([version]) + body
    return base64.b32encode(payload + binascii.crc_hqx(payload, 0).to_bytes(2, "little")).decode()


def seed_spelling(word):
    for i in range(10**7):
        key = strkey(18 << 3, hashlib.sha256(str(i).encode()).digest())
        if word in key[1:]:
            return key


SEED = strkey(18 << 3, bytes(range(32)))
PUB = strkey(6 << 3, bytes(range(32)))
TYPO = SEED[:-1] + ("A" if SEED[-1] != "A" else "B")
PLACEHOLDER_SEED = seed_spelling("X" * 4)
V91 = strkey(0x91, bytes(range(32)))
SHAPE = "S" + "B" * 55
AIZA = "AI" + "za" + "b" * 34
SK = "s" + "k-" + "Q7r" * 8
XOX = "xo" + "xb-"

ROWS = [
    ("aiza_alone", AIZA + "b", 1),
    ("aiza_underscore_then_dash", "k=" + AIZA + "_-x", 1),
    ("aiza_dash_then_alnum", "k=" + AIZA + "-x", 1),
    ("aiza_dash_then_quote", 'k="' + AIZA + '-"', 1),
    ("aiza_dash_then_alnum_upper", "k=AI" + "za" + "B" * 34 + "-x", 1),
    ("aiza_decoy_alone", "AI" + "za" + "example" + "b" * 28, 0),
    ("seed_alone", SEED, 1),
    ("seed_quoted", '"' + SEED + '"', 1),
    ("seed_x_before", "x" + SEED, 1),
    ("seed_base32_before", "A" + SEED, 1),
    ("seed_base32_after", SEED + "Z", 1),
    ("seed_digit2_before", "2" + SEED, 1),
    ("seed_pct3D_before", "secret%3D" + SEED, 1),
    ("seed_pct22_around", "q=%22" + SEED + "%22", 1),
    ("seed_pct0A_before", "x%0A" + SEED, 1),
    ("seed_pubkey_then_seed", PUB + SEED, 1),
    ("seed_then_pubkey", SEED + PUB, 1),
    ("seed_json_newline", '"a\\n' + SEED + '\\n"', 1),
    ("seed_spelling_placeholder", PLACEHOLDER_SEED, 1),
    ("seed_spelling_placeholder_base32_before", "A" + PLACEHOLDER_SEED, 1),
    ("pubkey_alone_not_seed", PUB, 0),
    ("pubkey_base32_before_not_seed", "A" + PUB, 0),
    ("version_0x91_base32_before_not_seed", "A" + V91, 0),
    ("seed_typo_alone", TYPO, 1),
    ("accepted_gap_seed_typo_base32_before", "A" + TYPO, 0),
    ("shape_not_checksum_base32_before", "A" + SHAPE, 0),
    ("clean_text", "hello world", 0),
    ("sk_word_task", "id: task-" + "a1" * 11, 0),
    ("sk_word_disk", "disk-" + "a1" * 11, 0),
    ("sk_word_risk", "risk-" + "a1" * 11, 0),
    ("sk_alone", SK, 1),
    ("sk_quoted", '"' + SK + '"', 1),
    ("sk_digit_before", "1" + SK, 1),
    ("sk_underscore_before", "_" + SK, 1),
    ("sk_one_letter_before", "x" + SK, 1),
    ("sk_escaped_newline_before", 'v="\\n' + SK + '"', 1),
    ("sk_escaped_tab_before", 'v="\\t' + SK + '"', 1),
    ("sk_pct3D_before", "k%3D" + SK, 1),
    ("sk_pct0A_before", "x%0A" + SK, 1),
    ("sk_key_pct3D_before", "key%3D" + SK, 1),
    ("sk_capital_letter_before", "Q" + SK, 1),
    ("sk_space_before", " " + SK, 1),
    ("sk_word_desk", "desk-" + "a1" * 11, 0),
    ("sk_word_mask", "mask-" + "a1" * 11, 0),
    ("accepted_gap_sk_two_letters_before", "key" + SK, 0),
    ("akia_alone", "AK" + "IA" + "B" * 16, 1),
    ("hex_key_alone", "0" + "x" + "ab" * 32, 1),
    ("ghp_alone", "gh" + "p_" + "a" * 32, 1),
    ("xox_alone", XOX + "1" * 12, 1),
    ("credential_alone", "pass" + 'word = "q7Rz9wKp2m"', 1),
    ("credential_placeholder_decoy", "pass" + 'word = "change' + 'me12"', 0),
    ("xox_glued_decoy", "z" + XOX + "example-" + XOX + "1" * 12, 1),
    ("aiza_glued_example_decoy", "k=" + "AI" + "za" + "example" + AIZA + "b", 1),
    ("aiza_glued_dummy_decoy", "k=" + "AI" + "za" + "dummy_" + AIZA + "b", 1),
    ("aiza_glued_x4_decoy", "k=" + "AI" + "za" + "X" * 4 + AIZA + "b", 1),
]

fails = 0
for name, line, want in ROWS:
    got = rc(line)
    fails += got != want
    print(f"{name:42} rc={got} want={want} {'ok' if got == want else 'FAIL'}")
got = rc("\udcff", enc="ascii")
fails += got != 2
print(f"{'crash_exits_2':42} rc={got} want=2 {'ok' if got == 2 else 'FAIL'}")
print(f"{len(ROWS) + 1} rows, {fails} FAIL")
sys.exit(1 if fails else 0)
