#!/usr/bin/env python3
import base64, binascii, hashlib, io, os, random, runpy, string, subprocess, sys, time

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
GHP = "gh" + "p_"
GHP_REAL = GHP + "Q7r" * 12
LT_PASS = "pass" + 'word = "'
PAT = "git" + "hub_pat_"
B = "Q7rK" * 30
SKD = "s" + "k-"
K48 = ("Q7rK9mZ2" * 7)[:48]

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
    ("ghp_glued_decoy_digits_before", GHP + "example" + "1" * 20 + GHP_REAL, 1),
    ("ghp_glued_digits_then_example_after", GHP_REAL + "1" * 20 + "example", 1),
    ("ghp_placeholder_past_char_200_refused", GHP + "a" * 250 + "example", 1),
    ("ghp_decoy_short_stays_quiet", GHP + "example" + "1" * 23, 0),
    ("gho_alone", "gh" + "o_" + "Q7r" * 12, 1),
    ("ghu_alone", "gh" + "u_" + "Q7r" * 12, 1),
    ("ghs_alone", "gh" + "s_" + "Q7r" * 12, 1),
    ("ghr_alone", "gh" + "r_" + "Q7r" * 12, 1),
    ("gho_after_env_name", "GH_TOKEN=" + "gh" + "o_" + "Q7r" * 12, 1),
    ("ghp_underscore_in_first_30", GHP + "Q7r" * 9 + "Q_" + "Q7r" * 2, 1),
    ("ghp_example_then_underscores_quiet", GHP + "example" + "_" * 23, 0),
    ("ghp_window_32_then_xxxx_quiet", GHP + B[:32] + "xxxx", 0),
    ("ghp_window_33_then_xxxx_refused", GHP + B[:33] + "xxxx", 1),
    ("ghp_underscore_window_quiet", GHP + B[:5] + "_" + B[:26] + "xxxx", 0),
    ("ghp_underscore_window_refused", GHP + B[:5] + "_" + B[:27] + "xxxx", 1),
    *[("gh" + c + "_alnum_30_then_underscore_xxxx", "gh" + c + "_" + B[:30] + "_xxxx", 1) for c in "pousr"],
    *[("gh" + c + "_underscore_after_5", "gh" + c + "_" + B[:5] + "_" + B[:30], 1) for c in "pousr"],
    ("github_pat_alone", PAT + "Q7r" * 7 + "Q_" + "Q7r" * 20, 1),
    ("github_pat_window_78_then_xxxx_quiet", PAT + B[:78] + "xxxx", 0),
    ("github_pat_window_79_then_xxxx_refused", PAT + B[:79] + "xxxx", 1),
    ("sk48_then_example", SKD + K48 + "example", 1),
    ("sk48_digits_then_example", SKD + K48 + "1" * 20 + "example", 1),
    ("sk_decoy_letters_sk48_then_example", SKD + "exampleabc" + SKD + K48 + "example", 1),
    ("sk_decoy_digits_sk48_then_example", SKD + "example123" + SKD + K48 + "example", 1),
    ("sk_window_16_then_xxxx_quiet", SKD + B[:16] + "xxxx", 0),
    ("sk_window_17_then_xxxx_refused", SKD + B[:17] + "xxxx", 1),
    ("sk_decoy_inner_window_16_then_xxxx_quiet", SKD + "exampleabc" + SKD + B[:16] + "xxxx", 0),
    ("sk_decoy_inner_window_17_then_xxxx_refused", SKD + "exampleabc" + SKD + B[:17] + "xxxx", 1),
    ("sk_ant_alone", SKD + "ant-api03-" + "Q7r" * 31, 1),
    ("sk_proj_alone", SKD + "proj-" + "Q7r" * 20, 1),
    ("sk_svcacct_alone", SKD + "svcacct-" + "Q7r" * 20, 1),
    ("sk_admin_alone", SKD + "admin-" + "Q7r" * 20, 1),
    ("sk_dashed_window_16_then_xxxx_quiet", SKD + "ant-" + B[:16] + "xxxx", 0),
    ("sk_dashed_window_17_then_xxxx_refused", SKD + "ant-" + B[:17] + "xxxx", 1),
    ("sk_dashed_two_letters_before", "ta" + "sk-ant-api03-" + "Q7r" * 31, 1),
    ("sk_dashed_glued_decoy_letters_before", "s" + "k-exampleabc" + "s" + "k-proj-" + "Q7r" * 20, 1),
    ("xox_real_dash_then_example", XOX + "1" * 12 + "-" + "2" * 12 + "-" + "Q7r" * 8 + "-example", 1),
    ("xox_dash_inside_window", XOX + "12345-67890-abc", 1),
    ("xoxp_alone", "xo" + "xp-" + "1" * 12, 1),
    ("sk_dashed_underscore_in_first_20", SKD + "ant-ab_" + "Q7r" * 10, 1),
    ("ghp_underscore_body_of_exactly_30", GHP + B[:5] + "_" + B[:24], 1),
    ("github_pat_body_of_40", PAT + B[:40], 1),
    ("github_pat_body_of_39_quiet", PAT + B[:39], 0),
    ("xox_window_6_then_xxxx_quiet", XOX + B[:6] + "xxxx", 0),
    ("xox_window_7_then_xxxx_refused", XOX + B[:7] + "xxxx", 1),
    ("credential_lt_x_lt_gt_not_placeholder", LT_PASS + "<x<>abcdefgh" + '"', 1),
    ("credential_lt_lt_gt_not_placeholder", LT_PASS + "<<>q7Rz9wKp" + '"', 1),
    ("credential_angle_placeholder_quiet", LT_PASS + "<api-token-1>" + '"', 0),
    ("xox_alone", XOX + "1" * 12, 1),
    ("credential_alone", "pass" + 'word = "q7Rz9wKp2m"', 1),
    ("credential_placeholder_decoy", "pass" + 'word = "change' + 'me12"', 0),
    ("sk_glued_decoy_digits_before", "s" + "k-example" + "1234567890123" + SK, 1),
    ("sk_glued_decoy_letter_digit_before", "s" + "k-example" + "a1b2c3d4e5f6g" + SK, 1),
    ("sk_glued_decoy_letters_before", "s" + "k-example" + "abcdefghijklm" + SK, 1),
    ("sk_placeholder_past_char_200_refused", "s" + "k-" + "a" * 250 + "example", 1),
    ("xox_placeholder_past_char_200_refused", XOX + "a" * 250 + "example", 1),
    ("xox_glued_decoy", "z" + XOX + "example-" + XOX + "1" * 12, 1),
    ("aiza_glued_example_decoy", "k=" + "AI" + "za" + "example" + AIZA + "b", 1),
    ("aiza_glued_dummy_decoy", "k=" + "AI" + "za" + "dummy_" + AIZA + "b", 1),
    ("aiza_glued_x4_decoy", "k=" + "AI" + "za" + "X" * 4 + AIZA + "b", 1),
]

def load(path):
    try:
        main = runpy.run_path(path, run_name="gate").get("main")
    except Exception as e:
        print(f"gate: cannot load scanner: {e!r}")
        sys.exit(2)
    if not callable(main):
        print("gate: scanner has no main()")
        sys.exit(2)

    def run(line):
        saved = sys.stdin, sys.stderr
        sys.stdin, sys.stderr = io.StringIO("+" + line + "\n"), io.StringIO()
        try:
            main()
        except SystemExit as e:
            return 0 if e.code is None else e.code
        except Exception:
            return 2
        finally:
            sys.stdin, sys.stderr = saved
        return 0

    return run


R = random.Random(7)
ALNUM = string.ascii_letters + string.digits


def rs(n, alphabet=ALNUM):
    return "".join(R.choice(alphabet) for _ in range(n))


SHAPES = {
    "seed": ("S", "EXAMPLE", strkey(18 << 3, hashlib.sha256(b"q").digest())),
    "aiza": ("AI" + "za", "example", "AI" + "za" + rs(35, ALNUM + "_-")),
    "aiza_dashend": ("AI" + "za", "example", "AI" + "za" + rs(34) + "-"),
    "akia": ("AK" + "IA", "EXAMPLE", "AK" + "IA" + rs(16, string.ascii_uppercase + string.digits)),
    "xox": ("xo" + "xb-", "example", "xo" + "xb-" + rs(30)),
    "sk": ("s" + "k-", "example", "s" + "k-" + rs(40)),
    "skproj": ("s" + "k-", "example", "s" + "k-proj-" + rs(40)),
    "ghp": ("gh" + "p_", "example", "gh" + "p_" + rs(36)),
    "hex": ("0" + "x", "example", "0" + "x" + rs(64, string.digits + "abcdef")),
    "pem": ("-----BEGIN ", "example", "-----BEGIN " + "PRIVATE KEY-----"),
    "gho": ("gh" + "o_", "example", "gh" + "o_" + rs(36)),
    "ghu": ("gh" + "u_", "example", "gh" + "u_" + rs(36)),
    "ghs": ("gh" + "s_", "example", "gh" + "s_" + rs(36)),
    "ghr": ("gh" + "r_", "example", "gh" + "r_" + rs(36)),
    "ghpat": ("git" + "hub_pat_", "example", "git" + "hub_pat_" + rs(22) + "_" + rs(59)),
    "skant": ("s" + "k-", "example", "s" + "k-ant-api03-" + rs(80, ALNUM + "_-")),
}
PREFIXES = ["", " ", '"', "'", "=", ":", "x", "A", "2", "_", "-", "%3D", "%22", "\\n", "\\t", "Bearer ", "key=", "task", "S", '{"k":"', "//", "\u00e9", "<decoy>", "<decoy-apart>", "<decoy-long>"]
SUFFIXES = ["", '"', "x", "Z", "-", "_", "-x", "\\n", "%22", ".", ",", "2", "S"]
OWN_ALPHABET = "a fixed-length key followed by a character of its own alphabet reads as one longer string"
ACCEPTED = [
    ("sk", "task", "*", "two letters before sk- are let through so words like task and disk stay quiet", "852"),
    ("akia", "*", "Z", OWN_ALPHABET, "856"),
    ("akia", "*", "2", OWN_ALPHABET, "856"),
    ("akia", "*", "S", OWN_ALPHABET, "856"),
    ("hex", "*", "2", OWN_ALPHABET, "856"),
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

scan = load(SCANNER)
used = [0] * len(ACCEPTED)
cells = misses = stale = 0
for shape, (family, word, token) in SHAPES.items():
    for pre in PREFIXES:
        text = {"<decoy>": family + word, "<decoy-long>": family + word + "1" * 30, "<decoy-apart>": family + word + token[len(family + word):] + " "}.get(pre, pre)
        for suf in SUFFIXES:
            cells += 1
            got = scan(text + token + suf)
            hits = [i for i, a in enumerate(ACCEPTED) if all(x in ("*", y) for x, y in zip(a[:3], (shape, pre, suf)))]
            for i in hits:
                used[i] += 1
            if hits and got != 0:
                stale += 1
                print(f"grid STALE accepted {shape} {pre!r} {suf!r} rc={got} row {ACCEPTED[hits[0]][4]}")
            elif not hits and got != 1:
                misses += 1
                print(f"grid MISS {shape} {pre!r} {suf!r} rc={got}")
unused = [a for a, n in zip(ACCEPTED, used) if n == 0]
for a in unused:
    print(f"grid UNUSED accepted {a[:3]} row {a[4]}")
print(f"grid {cells} cells, {misses} unaccepted miss, {stale} stale accepted, {len(unused)} unused accepted")

SLOW = [
    ("xox_placeholder_200k_under_1s", ("xo" + "xb-xxxx") * 22223),
    ("sk_short_bodies_32k_under_1s", ("s" + "k-12345") * 4000 + "example"),
    ("credential_lt_160k_under_1s", LT_PASS + "<" * 160000 + '"'),
    ("credential_lt_160k_example_under_1s", LT_PASS + "<" * 160000 + 'example"'),
    ("ghp_short_bodies_165k_under_1s", (GHP + "a" * 29) * 5000 + "example"),
    ("ghp_prefix_run_200k_under_1s", (GHP + "xxxx") * 25000),
    ("github_pat_prefix_run_200k_under_1s", (PAT + "xxxx") * 13000),
    ("sk_dashed_prefix_run_200k_under_1s", (SKD + "ant-xxxx1") * 15000),
    ("sk_decoy_then_run_of_sk_160k_under_1s", "s" + "k-example" + "sk" * 80000),
]
slow = 0
for name, line in SLOW:
    start = time.perf_counter()
    got = scan(line)
    took = time.perf_counter() - start
    slow += took >= 1
    print(f"{name:42} rc={got} {took:.3f}s {'ok' if took < 1 else 'FAIL'}")
sys.exit(1 if fails or misses or stale or unused or slow else 0)
