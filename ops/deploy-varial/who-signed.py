#!/usr/bin/env python3
import base64, binascii, hashlib, json, os, pathlib, re, subprocess, sys, tempfile, urllib.request

HORIZON = "https://horizon-testnet.stellar.org"
NETWORK = hashlib.sha256(b"Test SDF Network ; September 2015").digest()
ROLES = ("ADMIN", "ADMIN_BACKUP", "ADMIN_BACKUP_2")
OPENSSL = "openssl"
NAME_VALUE = "^[A-Z0-9_]+=[A-Za-z0-9:./_-]*$"
STELLAR = os.environ.get("WHO_SIGNED_STELLAR", "stellar")
KNOWN = [bytes.fromhex(text) for text in (
    "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
    "72")]


def stop(reason):
    sys.exit(f"REFUSED: {reason}")


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as answer:
        return json.load(answer)


def read_keys(path):
    try:
        text = pathlib.Path(path).read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        stop("cannot read the config file")
    lines = {}
    for number, line in enumerate(text.split("\n"), 1):
        if not line:
            continue
        if not re.fullmatch(NAME_VALUE, line):
            stop(f"config line {number} is not an allowed NAME=value")
        name, value = line.split("=", 1)
        if name in lines:
            stop(f"config line {number} names {name} a second time")
        lines[name] = value
    keys = {}
    for role in ROLES:
        if role == "ADMIN_BACKUP_2" and not lines.get(role):
            print("ADMIN_BACKUP_2 is empty in the config, so nobody looked for that key")
            continue
        if not re.fullmatch("G[A-Z2-7]{55}", lines.get(role, "")):
            stop(f"{role} in the config is not a public address")
        raw = base64.b32decode(lines[role])
        if binascii.crc_hqx(raw[:33], 0) != int.from_bytes(raw[33:], "little"):
            stop(f"{role} in the config is mistyped")
        keys[role] = raw[1:33]
    return lines, keys


def verifies(key, signature, message):
    with tempfile.TemporaryDirectory() as folder:
        names = [f"{folder}/{name}" for name in ("key", "signature", "message")]
        for name, data in zip(names, (bytes.fromhex("302a300506032b6570032100") + key, signature, message)):
            pathlib.Path(name).write_bytes(data)
        try:
            return subprocess.run([OPENSSL, "pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", names[0], "-rawin", "-sigfile", names[1], "-in", names[2]],
                                  capture_output=True).returncode == 0
        except OSError:
            return False


def unsigned(envelope, signatures):
    return envelope[:len(envelope) - 4 - sum(8 + (len(s) + 3) // 4 * 4 for s in signatures)]


def moment(tx):
    if not re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", str(tx["created_at"])):
        stop("Horizon gave a time that is not a time. The list is not complete")
    return tx["created_at"]


def part(envelope, shown):
    body = unsigned(envelope, [base64.b64decode(text) for text in shown["signatures"]])
    rest, signatures = envelope[len(body) + 4:], []
    if body[:4] == bytes(4):
        body = bytes([0, 0, 0, 2, 0, 0, 0, 0]) + body[4:]
    digest = hashlib.sha256(NETWORK + body).digest()
    if digest.hex() != shown["hash"]:
        stop(f"transaction {shown['hash']!r} does not match its own hash. The list is not complete")
    while rest:
        size = int.from_bytes(rest[4:8], "big")
        signatures.append((rest[:4], rest[8:8 + size]))
        rest = rest[8 + (size + 3) // 4 * 4:]
    return body, digest, signatures


def signed_parts(tx):
    tx = {**tx, **tx.get("fee_bump_transaction", {})}
    envelope = base64.b64decode(tx["envelope_xdr"])
    body, digest, signatures = part(envelope, tx)
    yield digest, signatures
    if body[:4] == bytes([0, 0, 0, 5]):
        payer = 44 if body[4:8] == bytes([0, 0, 1, 0]) else 36
        yield part(body[4 + payer + 8:-4], tx["inner_transaction"])[1:]


def stellar(value, *command):
    try:
        return subprocess.run([STELLAR, *command], input=value, capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        stop("the stellar command cannot read a transaction. The list is not complete")


def authorized(tx, admin):
    if bytes(8) + base64.b32decode(admin)[1:33] not in base64.b64decode(tx["envelope_xdr"]):
        return
    envelope = json.loads(stellar(tx["envelope_xdr"], "tx", "decode"))
    envelope = envelope.get("tx_fee_bump", {}).get("tx", {}).get("inner_tx", envelope)
    for operation in envelope.get("tx", {}).get("tx", {}).get("operations", []):
        try:
            call = operation["body"]["invoke_host_function"]
        except (KeyError, TypeError):
            continue
        for entry in call["auth"]:
            if admin not in json.dumps(entry["credentials"]):
                continue
            try:
                [(kind, given)] = entry["credentials"].items()
                if given.get("address_credentials", given)["signature_expiration_ledger"] < tx["ledger"]:
                    continue
                preimage = {"network_id": NETWORK.hex(), "nonce": given["nonce"], "signature_expiration_ledger": given["signature_expiration_ledger"], "invocation": entry["root_invocation"]}
                form = {"address": {"soroban_authorization": preimage}, "address_v2": {"soroban_authorization_with_address": {**preimage, "address": given["address"]}}}[kind]
                if given["address"] != admin or entry["root_invocation"]["function"].get("contract_fn") != call["host_function"]["invoke_contract"]:
                    continue
                pairs = [{field["key"]["symbol"]: bytes.fromhex(field["val"]["bytes"]) for field in pair["map"]} for pair in given["signature"]["vec"]]
                pairs = [(pair["public_key"], pair["signature"]) for pair in pairs]
            except (AttributeError, KeyError, TypeError, ValueError):
                pairs = []
            if not pairs:
                yield None
            else:
                digest = hashlib.sha256(base64.b64decode(stellar(json.dumps(form), "xdr", "encode", "--type", "HashIdPreimage", "--input", "json", "--output", "single-base64"))).digest()
                yield from ((key, signature, digest) for key, signature in pairs)


def signers(tx, admin, keys, shown):
    parts = list(signed_parts(tx))
    if shown not in [digest.hex() for digest, _ in parts]:
        stop("Horizon answered with another transaction")
    entries = list(authorized(tx, admin))
    if None in entries:
        return None
    return [role for role, key in keys.items() if any(
        hint == key[-4:] and verifies(key, s, digest) for digest, signatures in parts for hint, s in signatures)
        or any(key == public and verifies(key, s, digest) for public, s, digest in entries)]


def show_one(number, admin, keys, addresses):
    if not re.fullmatch("[0-9a-f]{64}", number):
        stop("that is not a transaction hash")
    try:
        tx = fetch(f"{HORIZON}/transactions/{number}")
    except Exception as problem:
        stop(f"cannot read transaction {number} ({type(problem).__name__})")
    names = signers(tx, admin, keys, number)
    if names is None:
        stop("an authorization of the admin account in this transaction cannot be judged. Do not guess which key was stolen")
    for role in keys:
        print("SIGNED" if role in names else "no    ", role, addresses[role])
    print("this transaction succeeded" if tx["successful"] is True else "this transaction FAILED, so it changed no setting")


def main(arguments):
    if len(arguments) not in (1, 2):
        stop("usage: who-signed.py <config.env> [transaction hash]")
    addresses, keys = read_keys(arguments[0])
    admin = addresses["ADMIN"]
    if not verifies(*KNOWN):
        stop("this openssl cannot check a signature. It must be OpenSSL 3")
    if len(arguments) == 2:
        return show_one(arguments[1], admin, keys, addresses)
    cursor, seen, listed, first, last = "", 0, 0, "", None
    while True:
        try:
            page = fetch(f"{HORIZON}/accounts/{admin}/operations?join=transactions&order=asc&limit=200&cursor={cursor}")["_embedded"]["records"]
        except Exception as problem:
            stop(f"Horizon gave no answer after {seen} operations ({type(problem).__name__}). The list is not complete, run it again")
        if not page:
            break
        for operation in page:
            tx = operation["transaction"]
            if operation["source_account"] != admin or tx == last:
                continue
            last, listed = tx, listed + 1
            names = signers(tx, admin, keys, tx["hash"])
            print(moment(tx), tx["hash"], *(["UNCLEAR, do not guess: an authorization of the admin account cannot be judged"] if names is None else
                                            [word for role in names for word in (role, addresses[role])] or ["NO KNOWN KEY signed it"]))
        place = str(page[-1]["paging_token"])
        if not re.fullmatch("[0-9]{1,30}", place) or int(place) <= int(cursor or -1):
            stop("Horizon repeats its history. The list is not complete, run it again")
        first, seen, cursor = first or moment(page[0]["transaction"]), seen + len(page), place
    print(f"read {seen} operations to the end, the oldest from {first or 'never'}")
    if not listed:
        print("NONE of them acted as the admin account. That does not mean that nothing happened: a change can be sent from another account.")


if __name__ == "__main__":
    main(sys.argv[1:])
