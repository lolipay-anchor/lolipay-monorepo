# Daily check of the on-chain admin account

Runs `ops/deploy-varial/verify.sh <config.env> final` (or `no-device`) once a day and sends an alert when the answer is not "everything matches". It only reads the chain. It holds no key and signs nothing.

**Not installed yet.** The account it watches does not exist until the cutover. Do step 2a under "Install" at the meeting where the founder gives you the release tag, as under "The tag". It may run before item (f) of the meeting has matched, because the cutover's `verify.sh` never runs on this server. Do the rest right after the cutover. Approve no new liquidity provider until steps 2a to 5 under "Install" have all passed.

## Owner and action

You, the server manager, own this check: you install it, read the alerts, and repair it. You cannot repair the admin account alone: that needs the operator, the person who runs the deploy guide and holds the offline keys. In this README, "the operator" always means that person.

- **On a failing line, a missing account, no verdict that names a contract or an account, or a "passes again" that nobody on your side can explain:** follow "If a key may be stolen" at once.
- **On any other alert:** nobody is watching the admin account. Run the command under "The meetings" by hand the same day and repair the check.
- **Until this check is installed and its alert has been seen:** run the command under "The meetings" by hand every day after the cutover.

## If a key may be stolen

Only an admin key can change a setting of the contracts or the keys of the admin account. So a change that nobody on your side made means that an admin key is stolen, **also if only the resolver or one other setting changed, and also if everything matches again now**. A thief can put it back and still hold the key.

Skip this only if every line named in the alert is exactly a change the operator asked for, read as under "When something changes", or a change you made yourself just now. That includes the lines after "No longer failing, but never delivered".

1. **Pause the platform** in the admin console with a wallet whose entry is in `ADMIN_ADDRESSES`: open **Config**, turn on **Paused**, and click **Save changes**. Section 8 of [the deploy guide](../deploy-varial/README.md) gives the operator the same steps. If you hold no wallet whose entry is in `ADMIN_ADDRESSES`, you cannot pause. Do not add an entry of your own, and never add one from a message. Go on with step 2, and on that call ask the operator to pause the platform.
2. **Call the operator at once.** Only they can do step 4.
3. **Find the oldest change to the admin account or the contracts that nobody on your side made.** As root, the command below lists every transaction that acts as the admin account, oldest first, with the keys from the installed `config.env` that really signed it. It only reads. It runs `prepare.sh` as the check's own user, from the check's own clone (step 2a under "Install"), in the same sandbox as under "The meetings", never from a clone that `lolipay` can change:

   ```
   systemd-run --collect --wait --pipe -p User=lolipay-adminchk -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateUsers=yes -p CapabilityBoundingSet= \
     -p "InaccessiblePaths=-/run/docker.sock -/run/user -/home/lolipay/.config -/home/lolipay/.ssh" \
     -E HOME=/usr/local/lib/lolipay-admin-check/home \
     /usr/local/lib/lolipay-admin-check/repo/ops/deploy-varial/prepare.sh /usr/local/lib/lolipay-admin-check/config.env signed-by
   ```

   The list is complete only if it ends with `read … operations to the end`. Otherwise run it again. Look up on stellar.expert every line that is not crossed out; only the operator crosses out, as below. Payments **to** the admin account do not count and are not in the list. Later changes can be signed by a key the thief added, so only the oldest one tells you which of your keys was stolen.

   **Never skip a line with `NO KNOWN KEY signed it` or `UNCLEAR`**. Only the operator crosses out a line, and only from an offline written record, as step 3 of "Ada perubahan yang bukan dari Anda" in section 8 says. A message saying who sent a transaction, from anyone, crosses out nothing, and neither does a wallet or explorer history. No key from `config.env` signed the first kind. It can be a key the thief added, a transaction the thief prepared earlier, or a key of yours that you have replaced in `config.env`. The second kind cannot be judged by the program.

   **An empty list, or no line that fits, does not mean that nothing happened.** A change of a contract can have been sent from another account. Horizon can also leave a transaction out. Then search the page of the contract, as step 3 of "Ada perubahan yang bukan dari Anda" in section 8 says.
4. **Continue with step 4 of "Ada perubahan yang bukan dari Anda" in section 8.** Step 4 there checks that one transaction, and step 5 removes the stolen key (`repair-admin`). If step 4 does not name exactly one offline key, or ends in `REFUSED`, **do not guess**: `repair-admin` with the wrong key removes the good one and keeps the thief's. Keep the platform paused and report the hash and the output.
5. **Only then** read "Membaca hasil `verify.sh`" there. Setting back the resolver without `repair-admin` leaves the thief's key in place.

Two cases differ. If the account does not exist any more, there is nothing to repair: do steps 1 and 2 and report it. If only the line `resolver signers and thresholds` fails, the resolver key is stolen, not an admin key: pause, then "Kunci resolver hilang atau dicuri" in the same section.

## What it tells apart

| Result | Exit | Alert |
|---|---|---|
| Every line matches | 0 | None. If the last message was an alarm, one message that it passes again. It repeats an alarm that was never delivered |
| The admin account does not exist | 4 | The same run, so up to a day after it happened. Starts with `URGENT`, and again every day |
| At least one line fails | 1 | The same run, so up to a day after the change. Names all failing lines first, and again every day until it passes |
| No verdict: a different contract build, a broken config, a missing tool, a full disk, an unusable state folder, a lock held for 50 minutes | 2 | The same run, and every day until it is repaired |
| No answer from the network | 3 | Only if the last result is more than 36 hours old, so from the second daily run on |
| An alert could not be delivered | 5 | Kept, and sent again every six hours. If the state folder is unusable too, nothing is kept and only `systemctl --failed` shows it |
| The watch found no result in the last two days | 6 | Every day until there is a result |
| Wrong command, a phase other than `final` or `no-device`, or `ALERT_CMD` is not set | 64 | None possible. `systemctl --failed` shows it |

A run makes up to three attempts, ten minutes apart. One bad run is only logged, so one outage wakes nobody. A second timer looks every six hours for the age of the last result. A run that was killed or got no answer is not a result. If results stop coming, the first alert arrives at most two days and six hours after the last one, plus up to an hour if a run is still in progress.

"Does not exist" needs Horizon's own "not found" answer, and a second look after 30 seconds that does not find the account. "Matches" needs exit 0, no `FAIL` line and a last line `mode real: N/N match` with the same number twice, such as `mode real: 19/19 match`. Nothing else is read from `verify.sh`. If `REHEARSAL` is set in its environment, it does not run `verify.sh` at all: it gives no verdict, writes no result and keeps any earlier alarm.

A message is written to the state folder before it is sent and deleted after delivery. As long as an alarm is not delivered, only a failing line or a missing account replaces it, and the new message also names the lines that failed before and were never delivered. Any other alarm waits until it is out, and "passes again" repeats it. If a new alarm cannot be written, an old "passes again" is taken out of the state folder, so that it is not sent later as the last word. An undelivered alarm that it repeats stays. If the new alarm cannot be delivered either, it is only in the log, and the next daily run raises it again if the cause is still there.

The alert holds at most 1900 characters. The names of all failing lines fit, but the values behind them can be cut. The log holds every failing line in full.

**Limits.**

- **It sees only what is still different at the moment it looks.** A thief who changes a setting, uses it and puts it back between two daily runs is not noticed. An admin call that changes no setting, such as a slash, is not noticed at all. The time of the run is public.
- **It does not notice a stolen resolver key.** Using that key changes no setting.
- **It believes the network's answers.** The keys of the admin and the resolver account are read from two servers, Horizon and RPC, and a difference is a failing line that shows both. Both servers are run by the same provider. If both give the same old or forged answer, a changed key list reads as "matches" for as long as that lasts. The contract settings come from RPC only.
- **It trusts root, its own user, and the checks made when its files were copied.** It runs as `lolipay-adminchk`, a user and group that nothing else runs as, from root's clone of the release tag and a `stellar` program pinned by its sum. Anyone who is root, or may run programs as `lolipay-adminchk`, can change what it sees. Every run as that user, by the timers or by hand as this guide says, runs in the same sandbox: it cannot read `/home` or reach docker, it can read the alert settings (step 4), and it can reach local ports. Besides its own private `/tmp`, which is gone when it ends, it can write the state folder (only the timers' runs have one), `/dev/shm` and `/dev/mqueue`, which these settings leave writable. Two inputs are copied from files that the user `lolipay` can write, and each passes only a check made when it is copied: `alert.sh` (only the bytes whose sum this guide names) and the alert address (only the first such line is copied, the one `alert.sh` uses, and only its host is checked, so `lolipay` can choose where on that host the alerts go). Root writes `WASM.sha256` from the message of the release tag, and `config.env` from the stored pin. **All of this holds only while no program of the user `lolipay` can become root.** On 2026-12-23 `id lolipay` named the group `docker`, which is as good as root, and `wheel`. Until it names neither, type every command of this guide on this server in a root session that did not start from a `lolipay` login, because that login's settings and `PATH` would choose what you run and read.
- **Both timers live on the same server.** If it is off, neither can warn. The same holds if `/etc/lolipay/admin-check.env` is missing: neither service starts then, and only `systemctl --failed` shows it. A run that has to wait long for another one can be stopped after an hour; then only the watch tells you, later.
- **An expected alarm can hide a real one.** While you keep a contract paused, `FAIL escrow.paused got True want False` or `FAIL staking.paused got True want False` comes every day. Only these exact lines are expected. Any other line is a theft.

## Pin and cutover

The operator's deploy guide calls the pin *acuan*. It is six lines of the operator's `config.env`: `ADMIN`, `ADMIN_BACKUP`, `ADMIN_BACKUP_2`, `RESOLVER`, `ESCROW_SALT` and `STAKING_SALT`. It is read only in person, at the meeting of section 7, step 4 of the deploy guide, with its items (a) to (f). The operator asks for that meeting through the operator contact, with no value. At the meeting the operator says whether the pin is real or a rehearsal. You or your envoy also read the operator's console wallet address off the screen of the device that holds it. The pin holds no `ATTESTOR` and no `RELEASE_TAG`, because you write those two yourself.

In this guide, "this attempt stops" means: do not move the server for this pin, and wait until the operator asks for a new meeting with a new pin. The deploy guide calls it "upaya cutover ini berhenti".

- **The contacts.** The operator contact is the contact you knew as the operator's before the first deployment, or agreed with the operator in person. It changes only in person. If a request for a new attestor address comes from a contact you did not know, send no address and settle it in person. Accept a request that carries a value only from the operator contact, and send every reply there. Refuse a request that carries a value from any other contact, and a request to use a new number or account. Settle those only in person. Pause and removal are the exceptions, under "The only requests you act on".
- **Never by message.** A pin, or an envoy's note, that arrives by message, from any contact at any time, is not stored and not compared. Treat it exactly as a pause request that nobody on the operator's side sent. It holds the cutover, as under "Holds". Pause the platform at once, also before the first cutover of this deployment, and send the pause sentence under "The only requests you act on". Until the next meeting, act on no request from the operator contact except pause, removal and a request to meet. The operator asks for that meeting as in item (b). Unpause only as under "The meetings", for a pause nobody on the operator's side sent. A `config.env` you receive from anyone is never used. If its six lines differ from the stored pin, treat it the same way. A tag name or id that arrives by message is thrown away and not compared. It is not a stop and not a hold, and no notice goes out. Mention it to the founder at your next meeting.
- **In person.** You, or an envoy you sent yourself, read the pin at that meeting. Items (c) to (e) of section 7, step 4 of the deploy guide say how. Note the six lines on paper. Only after item (d) has ended `mode real: 19/19 match`, note the line `tag: <name> <id>` of item (e). If item (d) does not end that way, or that name is not the `RELEASE_TAG` of the same `cat`, this attempt stops. The operator sees both of these at the meeting, so no notice goes out for them. An envoy is someone the operator has met with you present, or someone you named to the operator in person beforehand. Never name an envoy by message. Store a pin read by an envoy only if you sent that envoy to that meeting. The envoy hands you everything read and noted only in person, never by message. Store the pin only after items (d) and (e) have passed. A pin read this way becomes the stored pin of that deployment, for "The cutover".

  Store it on this server as root, as a new file named after the second you store it, in UTC, which the command sets itself, such as `2026-12-24T193012Z`, with `f=/etc/lolipay/pin-in-person/$(date -u +%FT%H%M%SZ); if test -e "$f"; then echo EXISTS; cat >/dev/null; else install -o root -g root -m 444 /dev/stdin "$f" || { rm -f "$f"; cat >/dev/null; echo NOT-STORED; }; fi`. Type the six lines from your notes, one per line and in this order, `ADMIN=…`, `ADMIN_BACKUP=…`, `ADMIN_BACKUP_2=…`, `RESOLVER=…`, `ESCROW_SALT=…` and `STAKING_SALT=…`. "The join" compares a file built from them byte for byte. Then press Ctrl-D at the start of an empty line. If it printed `EXISTS`, that name was taken already. What you typed was read and thrown away, and nothing was written. If it printed `NOT-STORED`, what you typed was also read and thrown away, and any part of it that was written was deleted. Fix what `install` named, such as a missing folder (`install -d -o root -g root -m 755 /etc/lolipay/pin-in-person`), and type it again. Never store a pin from a file, because a file that `lolipay` can write can change between your paste and the copy. Then, in the same shell, show the stored file with `cat "$f"` and compare it, character by character, with your notes. If any character differs, run `rm "$f"` and store it again. Last, `stat -c '%U %a' "$f"` must print `root 444`. Otherwise run `rm "$f"` and store it again. The newest file in `/etc/lolipay/pin-in-person` is the stored pin. Keep the earlier pin read-only beside it, and do not use it. A pin from an attempt that stopped at item (f) or on the cutover computer stays stored but unused. The next pin read in person replaces it as the newest. Rehearsal notes stay on paper, as under "The rehearsal".

## The cutover

- **Holds.** An attempt is pending from the moment its pin is stored until the server moves or the attempt stops. A pin stored again under "The join" opens no new attempt. While one is pending, each of these holds the cutover until you have met the operator. They are a pause request from any contact, a meeting request from the operator, and your doubt that "The cutover" is fully met. News by any channel of a theft of one of this deployment's keys holds it at any time. The cutover then uses only a pin read at that meeting. After a theft of one of that deployment's keys, its stored pin is no longer used for the cutover: cut it over only after the operator has done the table row for that theft and a new pin has been read in person, or redeploy.
- **The tag.** You run files of the repository only from a tag the founder gave you himself, in person, before he announces it to anyone. He gives it to you at a handover meeting. Item (a) of section 7, step 4 of the deploy guide is the condition that this handover happened. He gives you its name and id from a paper note he wrote when he made the tag. The same note holds five lines for reading this guide, and two English lines under them. At the handover, copy all seven lines onto your own paper, beside the name and id. Then, at the same handover, on this server as root, fill in line 1 as below and run lines 1 and 2 from your paper. Show the founder line 3 on your paper, and let him check it against his note. If it differs, correct your paper from his note. Then run line 3 with `ops/deploy-varial/README.md` in place of `ops/admin-check/README.md`. The first line it shows must be `# Deploy kontrak baru dengan Varial`. A few lines under it, find the paragraph that starts `Saat membuat tag`. Compare your seven lines, character by character, with the two blocks under that paragraph. Correct any difference on your paper from that screen. If the first line is not `# Deploy kontrak baru dengan Varial`, correct nothing and check the path in line 3. If line 3 shows nothing, do the same with line 4 once step 2a has printed `CLONE-OK`. At the first handover, agree with him in person how you ask him to meet. A request to meet carries no value. Do step 2a under "Install" at that meeting. Never take a tag from an envoy, from the operator, or by message. Item (f) is yours, never an envoy's. Compare the noted line `tag: <name> <id>` with the newest name and id the founder gave you in person, and do it before you move the server. If you hold no tag from the founder, item (f) does not match. If it does not match, this attempt stops. Run nothing from the noted tag, and delete `~/lolipay-cutover` on the cutover computer if it exists. The clone of step 2a on this server stays, because it was made at the founder's tag.

  Read this guide only through the lines on your paper. Line 2 makes a new clone each time. Put the name and id of the newest tag the founder gave you in person in place of `<release tag>` and `<tag id from the founder>`. At the handover, that is the name and id on his note. Lines 3 and 5 show it with `git show` at that id. Line 4 shows it with `less` from the clone of step 2a, which is made only at a tag the founder gave you in person. None of them runs a file of the repository. Read the deploy guide the same way: put `ops/deploy-varial/README.md` in place of `ops/admin-check/README.md` in line 3, 4 or 5. A copy of this guide that reached you any other way is not followed. At the handover, and on any later day you follow this guide here, run lines 1 to 3 on this server as root, in root's home. Use a root session that did not start from a `lolipay` login. At the cutover meeting, run lines 1 to 3 on the cutover computer as your own user, in your home folder. Run line 4 only on this server, and line 5 only on the cutover computer after line 1. The English lines say when to run them. If the third line does not show the guide, follow the two English lines on your paper.
- **Notices.** Tell the operator through the operator contact at the moments named in the list below. A notice is exactly one of the five sentences below, with no value, and nothing else about the cutover is ever sent. When the operator asks, the answer is also one of them.
  - "Cutover sudah dilakukan." Send it once the server has moved, before step 2b.
  - "Cutover ditahan sampai kita bertemu." Send it for a hold.
  - "Cutover tidak jadi di butir (f)." Send it when item (f) does not match.
  - "Cutover tidak jadi di langkah 5." Send it when the cutover computer fails twice, as below.
  - "Cutover belum dilakukan." Answer with it while the server has not moved to the deployment of the stored pin and you have sent none of the other four since your newest meeting with the operator. Otherwise answer with the newest of them that you sent.

  No notice goes out for items (d) and (e), or when both computers are gone, because the operator saw those. In the rehearsal the five sentences are "Percobaan berakhir 19/19.", "Percobaan ditahan sampai kita bertemu.", "Percobaan tidak jadi di butir (f).", "Percobaan tidak jadi di langkah 5." and "Percobaan belum dilakukan.".
- **The cutover computer.** Run the cutover's `verify.sh` on a computer that no program of a user of this server can change. Never run it on this server, also not as another Linux user, because `lolipay` is in the group `docker`, which is as good as root. Work there in your own home folder, in a new login session. That computer needs Git, `rustup` and the packages of section 2 of the deploy guide. Run no `build.sh` there. The only `cargo` command is the `cargo install` line below. It must start with `cd ~`, because from your home folder it runs no file of the repository. Run no file of the repository there until item (f) has matched. The reading lines under "The tag" run no file of the repository, so they may run before item (f). Line 2's clone is in another folder, never `~/lolipay-cutover`, and the deletion under "The tag" does not touch it. If a file of that tag ran on a computer before item (f) matched, that computer is not used again for a cutover. Once item (f) has matched, as your own user, with `<release tag>` and `<tag id from the founder>` the name and id the founder gave you:

  ```
  t='<release tag>' i='<tag id from the founder>' c=~/lolipay-cutover
  cd ~ && rm -rf "$c" && git clone --no-checkout https://github.com/lolipay-anchor/lolipay-monorepo.git "$c" && test "$(git -C "$c" rev-parse "refs/tags/$t")" = "$i" && git -C "$c" checkout -q --detach "refs/tags/$t^{commit}" && test "$(git -C "$c" rev-parse HEAD)" = "$(git -C "$c" rev-parse "refs/tags/$t^{commit}")" && test -z "$(git -C "$c" ls-tree -r "refs/tags/$t^{commit}" | awk '$1=="120000"')" && echo CHECKOUT-OK
  cd ~ && cargo install --locked stellar-cli --version 27.0.0
  h=$c/ops/deploy-varial/out/WASM.sha256; test "$(git -C "$c" rev-parse "refs/tags/$t")" = "$i" && test "$(git -C "$c" rev-parse HEAD)" = "$(git -C "$c" rev-parse "refs/tags/$t^{commit}")" && test -z "$(git -C "$c" ls-tree -r "refs/tags/$t^{commit}" | awk '$1=="120000"')" && mkdir "$c/ops/deploy-varial/out" && git -C "$c" cat-file tag "$i" | grep -xE '[0-9a-f]{64}  lolipay_(escrow|staking)\.wasm' >"$h.new" && test "$(grep -c ' lolipay_escrow\.wasm$' "$h.new")" = 1 && test "$(grep -c ' lolipay_staking\.wasm$' "$h.new")" = 1 && mv -T "$h.new" "$h" && echo HASHES-OK || rm -f "$h.new"
  ```

  Type all of it in one shell, because the first line sets `t`, `i` and `c` once for the lines after it. The second line must print `CHECKOUT-OK`, and the last line must print `HASHES-OK`. The second line deletes an earlier clone first. It then compares the id of the tag in the clone with the founder's id. It checks out that tag's own commit, and checks that this commit is what it checked out. Then it refuses the tag if its tree holds any symbolic link. So a moved tag, a branch named like the tag, a link, or a placeholder left in place prints nothing. The last line runs no build. It checks the tag id, the checked-out commit and the links again, so it writes nothing after a failed second line. It makes the folder `out` itself, so it refuses a tag that already has one. It writes `out/WASM.sha256` from the message of that tag and keeps only lines shaped like a build hash. It keeps the file only if it holds exactly one escrow line and one staking line. Then type the config from your notes, in the same shell, with `<attestor>` the public address (`G…`) of your own attestor key, never its secret:

  ```
  f=$c/ops/deploy-varial/out/config.env; printf 'ADMIN=%s\nADMIN_BACKUP=%s\nADMIN_BACKUP_2=%s\nRESOLVER=%s\nESCROW_SALT=%s\nSTAKING_SALT=%s\nATTESTOR=%s\nRELEASE_TAG=%s\n' '<ADMIN>' '<ADMIN_BACKUP>' '<ADMIN_BACKUP_2>' '<RESOLVER>' '<ESCROW_SALT>' '<STAKING_SALT>' '<attestor>' "$t" >"$f" && sha256sum "$f"
  cd "$c/ops/deploy-varial" && ./verify.sh out/config.env final
  ```

  Never copy this `config.env` from this server or from the stored pin, and never copy it to this server. Write the 64 characters that `sha256sum` printed on paper, for "The join". Use `no-device` in place of `final` if `final` differs only because the admin device has weight 0. Its line `tag: <name> <id>` must show the founder's name and id. If `CHECKOUT-OK` or `HASHES-OK` does not print, or the run does not end `mode real: 19/19 match`, run both blocks again once, from the first line. If it fails again, do not move the server. This attempt stops. Move the server only to the two ids in the `ok` lines at the top of its output, and only if it ends `mode real: 19/19 match`. Then send the notice that the cutover is done.
- **On this server.** Then, as root, write the check's config from the stored pin and nothing else. `<stored pin>` is the file named under "In person", `<attestor>` is the same public address as above, and `<release tag>` is the founder's tag name:

  ```
  d=/usr/local/lib/lolipay-admin-check
  grep -xE '(ADMIN|ADMIN_BACKUP|ADMIN_BACKUP_2|RESOLVER|ESCROW_SALT|STAKING_SALT)=[A-Za-z0-9:./_-]+' <stored pin> >$d/config.next.env
  printf 'ATTESTOR=%s\nRELEASE_TAG=%s\n' '<attestor>' '<release tag>' >>$d/config.next.env
  chmod 644 $d/config.next.env
  test -z "$(cut -d= -f1 $d/config.next.env | sort | uniq -d)" && test "$(wc -l <$d/config.next.env)" = 8 && test "$(grep -cxE '[A-Z][A-Z0-9_]*=[A-Za-z0-9:./_-]+' $d/config.next.env)" = 8 && echo CONFIG-OK && sha256sum $d/config.next.env || rm -f $d/config.next.env
  ```

  The last line must print `CONFIG-OK` and then a sum. Otherwise it has deleted `config.next.env`, because the stored pin does not hold each of the six lines exactly once, or a line holds a character that no config line may hold, such as a placeholder left in place. Check the three values you typed in it, and run the block once more. If it still does not print `CONFIG-OK`, treat it as a pin line that differs under "The join". Never write this file from a `config.env` you received or copied. Nothing is installed or set yet.
- **The join.** The sum after `CONFIG-OK` must be the same 64 characters you wrote on paper from the cutover computer, character by character. Both files come from your notes in the same order. If they match, set `CONTRACT_ADMIN_ADDRESS` from the pinned `ADMIN` and `RESOLVER_ADDRESS` from the pinned `RESOLVER` in `/home/lolipay/lolipay-monorepo/services/coordinator/.env`. Then, as root, apply them to the running coordinator with the block below:

  ```
  q=$(docker exec lolipayprod-postgres-1 psql -U lolipay -d lolipay -tAc "SELECT count(*) FROM \"Sep24Transaction\" t LEFT JOIN \"Order\" o ON o.id = t.\"orderId\" WHERE t.\"startedAt\" > now() - interval '15 minutes' AND (o.id IS NULL OR o.status NOT IN ('RELEASED','REFUNDED','EXPIRED','CANCELLED')) UNION ALL SELECT count(*) FROM \"KycVerification\" WHERE status = 'PROCESSING' AND \"updatedAt\" > now() - interval '15 minutes'") && test "$q" = "$(printf '0\n0')" && echo NONE-IN-FLIGHT &&
  c=$(docker inspect -f '{{.Image}}' lolipayprod-coordinator-1) && test -n "$c" && test "$c" = "$(docker image inspect -f '{{.Id}}' lolipayprod-coordinator)" && echo IMAGE-SAME &&
  docker compose -p lolipayprod -f /home/lolipay/lolipay-monorepo/services/coordinator/docker-compose.prod.yml up -d --no-build --no-deps coordinator
  n=0; until curl -sf -m 5 https://api.lolipay.app/health >/dev/null || test $n -ge 40; do sleep 3; n=$((n+1)); done; curl -sf -m 5 https://api.lolipay.app/health >/dev/null && echo HEALTH-OK
  ```

  The in-flight, image and compose lines are one command: the first two each end in `&&`, so the compose line runs only after the first printed `NONE-IN-FLIGHT` and the second printed `IMAGE-SAME`, even when the block is pasted. If `NONE-IN-FLIGHT` does not print, someone is in the middle of a deposit or an identity check, or the count could not be read: wait 15 minutes, make sure the database answers, and run the block again. If `IMAGE-SAME` does not print, the coordinator image changed after the coordinator started, and the compose line would put that image live too: find out what built it, make the name point at the image the coordinator runs, and run the block again. The compose line must print `Container lolipayprod-coordinator-1  Recreated` the first time after you edit the file. It puts every changed line of that file live, not only yours. If it prints only `Running`, it saw no change: check that you edited that file. The last line only reads the health address, so it can print `HEALTH-OK` when the compose line did not run. It counts only after the compose line printed `Recreated` or `Running`. It must print `HEALTH-OK`, and it gives up after about five and a half minutes. Otherwise the coordinator does not start with the new values: read `docker logs --tail 20 lolipayprod-coordinator-1`, fix the values, and run the block again. A different image and a coordinator that does not start are yours to fix on the server, with no meeting.

  Then make the clone of step 2a again with the name and id that matched item (f), as under "Install". Then do step 2b with this file, including its settings line, which keeps the `ALERT_CMD` of an earlier cutover, with `<phase>` set to the phase of the cutover run that ended `mode real: 19/19 match`, whatever else is still waiting: "The meetings" and "When something changes" read those files. Go on with steps 3 to 5 as written. Until step 3 passes, this check gives no verdict, and your own run under "The meetings" stands in for it.

  If they differ, the server move stands, because the verdict came from the cutover computer and never read this file. First run `sha256sum ~/lolipay-cutover/ops/deploy-varial/out/config.env` on the cutover computer. If it prints the same 64 characters as the server, the join has matched: go on as above. Otherwise run `cat $d/config.next.env`. Compare each of its eight lines with your notes, your own attestor address and the founder's tag name.
  - If `ATTESTOR` or `RELEASE_TAG` differs, you typed it on this server. Redo "On this server", then compare the sum again.
  - In every other case, a pin line that differs included, pause the platform, as for a pause nobody on the operator's side sent. Do not do step 2b or steps 3 to 5, and never type the pin again from your notes. The pause sentence is your request to meet. Send nothing else. There, read the pin again with items (c) to (e) as under "In person", without item (f). Store that reading as the newest file and redo "On this server". The join then compares it with the cutover computer's sum. Unpause only at a meeting, once the stand-in run ends `mode real: 19/19 match` and the sum matches.
  - If neither of the operator's computers of section 7, step 4 of the deploy guide is left, no reading is possible. Keep the stand-in running every day and the platform paused. Decide on a redeploy yourself, at a meeting with the operator, as under "The meetings".

  Until the sum matches, the installed copy is not used. Wherever this guide runs `verify.sh` or `prepare.sh` with it, run them instead on the cutover computer, every day, from `~/lolipay-cutover/ops/deploy-varial`, with `out/config.env`. Keep that clone and that file until step 3 passes. "When something changes" waits for it too. Pause and removal do not wait for step 3.
- **The rehearsal.** In the rehearsal of section 9 of the deploy guide, do "The cutover computer" with the rehearsal notes and the founder's tag, item (f) included. Stop after `verify.sh`. Store no pin, write no `config.next.env`, do not do step 2b, do not move the server, and do not change `CONTRACT_ADMIN_ADDRESS` or `RESOLVER_ADDRESS`. Step 2a is not part of the rehearsal, because it is done when the founder gives you the tag. The rehearsal notes stay on paper, headed "PERCOBAAN" and the date. Never type them on this server, and never put them in `/etc/lolipay`. Send the notice with the "Percobaan" sentences under "Notices". Then destroy the notes, and on the cutover computer run `rm -rf ~/lolipay-cutover`.
- **Console wallet.** Compare the console wallet address read at the meeting with the existing `ADMIN_ADDRESSES` entry. A difference, or no entry, does not stop the cutover. Only the `ADMIN_ADDRESSES` entry waits, and you settle it in person. Never add a console wallet from a message.

## Meetings and requests

- **The meetings.** The operator may ask to meet you in person: for a pin, as under "In person", before a redeploy after the cutover, or before the console is unpaused after a theft or after a pause request nobody on the operator's side sent. At each meeting, as root, run the command below. It runs `verify.sh` as the check's own user, from the check's own clone (step 2a under "Install"), in the same sandbox as the service. Set `<phase>` to `PHASE` from `/etc/lolipay/admin-check.env`.
  ```
  systemd-run --collect --wait --pipe -p User=lolipay-adminchk -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateUsers=yes -p CapabilityBoundingSet= \
    -p "InaccessiblePaths=-/run/docker.sock -/run/user -/home/lolipay/.config -/home/lolipay/.ssh" \
    -E HOME=/usr/local/lib/lolipay-admin-check/home \
    /usr/local/lib/lolipay-admin-check/repo/ops/deploy-varial/verify.sh /usr/local/lib/lolipay-admin-check/config.env <phase>
  ```
  That is the clone, the user and the config file that `ExecStart=` and `User=` in `lolipay-admin-check.service` give the check, with the same protections. Type it as one command; the `\` at the end of a line continues it. Never run `verify.sh` another way: it runs the `stellar` program in `.cargo/bin` of whatever `HOME` it is given, as long as that is an absolute path that holds one, so the command sets `HOME` itself, to the home whose `stellar` only root can change. Show the operator the full output. For a redeploy, the output decides whether the running contracts are lost. After the cutover, ask the operator which keys and wallets were on everything that was stolen, and show the operator the addresses in the `admin signers and thresholds` and `resolver signers and thresholds` lines of your run. Unpause only if the run ends `mode real: 19/19 match` and the operator confirms that every one of those addresses matches, character by character, the address read off the screen of the device that holds it, or off a paper the operator or that key's holder wrote from that screen after the pause, and that the operator and the operator's key holders hold all of them now, except `ADMIN` when `PHASE` is `no-device`. If an offline key, the admin device or the resolver was stolen, the installed copy must also name none of the stolen keys (for the admin device: `PHASE=no-device`), changed under "When something changes"; a 19/19 while it still names a stolen key means the operator's table row is not done: keep the platform paused. If nothing was stolen, because the pause came from a request nobody on the operator's side sent, or if only a computer, a phone or a console wallet was taken that held none of the keys in the installed copy, those conditions are enough once the operator has ended, from another device, every session of the operator's messaging and email accounts that was on what was taken. If the operator cannot say which keys were stolen, or the admin role is lost, keep the platform paused: it reopens only after a new deployment has been cut over under "The cutover", at a meeting where your run of the new installed copy ends `mode real: 19/19 match`. A redeploy or unpause decision after the cutover is yours: make it yourself, never through an envoy. Before you unpause after a theft, the entry of every console wallet that sat on a stolen device must already be removed from `ADMIN_ADDRESSES`; ask the operator which wallets were on it. The installed file always describes the contracts the server runs now. If it does not exist yet, because no deployment of the deploy guide has been cut over on this server, there is nothing to run: the server still runs its earlier contracts, whose role keys `prepare.sh` refuses as old keys, so they are never that deployment's new keys. After a theft of one of those new keys, you may unpause at the meeting once those console-wallet entries are removed, and cut that deployment over only as under "The cutover". If the operator asks at a meeting, read aloud the two salts from the stored pin and the public address of your own attestor key. Never send them by message.
- **The only requests you act on:**
  - pause the platform, at once, from any contact. Unpause only after meeting the operator in person, as under "The meetings";
  - remove the operator's console-wallet entry from `ADMIN_ADDRESSES`, from any contact, and pause at the same time. The operator's entry is the one you registered for the operator;
  - send the public address of a new attestor (section 1, step 4 of the deploy guide), under "The contacts";
  - a new offline key, a new resolver, or the admin device removed (`no-device`), under "When something changes";
  - a request to meet in person, from any contact, because a meeting only fails closed. It carries no value;
  - a question whether the cutover happened. Answer only with one of the sentences under "Notices". None carries a value;
  - in the rehearsal (section 9): the step-2 transaction, a failed hash for step 9, and the CLI rehearsal hashes.

  Pause and removal come from any contact, because both only fail closed. Refuse every other request, and never send any other value by message. A forged pause or removal request leaves production paused, with new orders stopped and the operator's console entry possibly removed, until a meeting. It moves no money, and anyone who knows your number can send one.

  You pause for a pause request, a removal request, and a pin or envoy note by message. The same holds for a received `config.env` whose six lines differ from the pin. You also pause for a pin line that differs under "The join", and for a `CONFIG-OK` that failed twice. Each time you pause, send "Platform dijeda sampai kita bertemu." to the operator contact. Also send it to the contact that asked for the pause or removal, if that is another one, never to a contact that sent a pin, a note or a `config.env`. Add nothing to it. While an attempt is pending, a pause also holds the cutover: then also send the hold sentence under "Notices", as a second message, to the operator contact only.

  For a removal, work in this order, in one root shell:
  1. Pause at once, and send the pause sentence.
  2. Run the first block below, with `<entry>` the entry you registered for the operator. It must print `ENTRY-PRESENT`.
  3. Remove that entry from `ADMIN_ADDRESSES` in `/home/lolipay/lolipay-monorepo/services/coordinator/.env`, and apply the change with the second block below.
  4. Run the second line of the first block again, with the same `$a`. It must print `ENTRY-GONE`.
  5. Pause again, and send the pause sentence again, as in step 1. Then send the removal sentence, "Dompet konsol admin Anda sudah dicabut dari server.", to the same contacts as the pause sentence.

  ```
  a='<entry>'
  test ${#a} = 56 && v=$(docker exec lolipayprod-coordinator-1 sh -c 'printf "%s" "$ADMIN_ADDRESSES"') && if printf '%s' "$v" | grep -qF -- "$a"; then echo ENTRY-PRESENT; else echo ENTRY-GONE; fi
  ```

  ```
  c=$(docker inspect -f '{{.Image}}' lolipayprod-coordinator-1) && test -n "$c" && test "$c" = "$(docker image inspect -f '{{.Id}}' lolipayprod-coordinator)" && echo IMAGE-SAME &&
  docker compose -p lolipayprod -f /home/lolipay/lolipay-monorepo/services/coordinator/docker-compose.prod.yml up -d --no-build --no-deps coordinator
  n=0; until curl -sf -m 5 https://api.lolipay.app/health >/dev/null || test $n -ge 40; do sleep 3; n=$((n+1)); done; curl -sf -m 5 https://api.lolipay.app/health >/dev/null && echo HEALTH-OK
  ```

  The second line reads the running coordinator, not a file, so it shows what the server uses now. It prints neither `ENTRY-PRESENT` nor `ENTRY-GONE` if `<entry>` is not 56 characters or `docker exec` fails. When `docker exec` fails, docker may print an error line of its own instead. It counts the entry as there wherever its 56 characters appear, so a copy that the coordinator still reads, with an invisible character beside it, does not show as gone, at step 2 or at step 4. The second block is the block under "The join" without its first line, the count of deposits and identity checks in progress. That count is skipped on purpose, because a removal does not wait for them. Its lines must print what they print there, and its first two lines are one command in the same way. When you repeat step 3 with no change since its last run, the compose line prints only `Running`, and step 4 decides.

  If step 2 prints `ENTRY-GONE`, type `<entry>` again from your record and run the two lines once more. If it prints `ENTRY-GONE` again, stop the removal here. You sent the pause sentence at step 1, so send no removal sentence. Settle the entry at the meeting, as under "The meetings". If step 2 prints neither `ENTRY-PRESENT` nor `ENTRY-GONE`, type `<entry>` again from your record and run the two lines once more. If it now prints one of the two, go on as for that one. If it still prints neither, run `echo ${#a}` in the same shell, without typing `<entry>` again. If that does not print `56`, the entry you typed is not 56 characters, so your record of it or your typing is wrong. Then stop the removal here, and send no removal sentence. Settle the entry at the meeting, as for `ENTRY-GONE`. If it prints `56`, the running coordinator could not be read, and docker may have printed why. That is yours to fix on the server, with no meeting, and you do not stop the removal for it. First run the removal's own second block, the one under step 3. Its compose line starts a coordinator that has stopped. Its output here, before you edit the file, does not decide. Do not use the block under "The join" for this. Its first line waits for deposits in progress, and a removal never waits for them. If the second block prints no `IMAGE-SAME`, for instance because there is no coordinator container at all, that too is yours to fix on the server, with no meeting. If no `IMAGE-SAME` printed because the coordinator image changed after the coordinator started, the compose line would put that image live too. So do not run that compose line by hand. Make the name point at the image the coordinator runs. Then run step 2 again. Repeat until it prints `ENTRY-PRESENT` or `ENTRY-GONE`, then go on as for that one. If step 4 does not print `ENTRY-GONE`, repeat steps 3 and 4 until it does. This is yours to fix on the server, with no meeting.

## Install

**2a. The check's own user, `stellar` program and clone, as root, at the founder's tag.** The check runs as `lolipay-adminchk`, a user and group that nothing else runs as. Its home, its `stellar` program and its unit files belong to root, and its clone is root's clone of the release tag, given to it only after its units are copied out. Root writes `WASM.sha256` from the message of that tag, and `verify.sh` accepts only lines of that message. Step 4 copies two inputs that `lolipay` can write, `alert.sh` and the alert address, and checks each. `config.env` is written by root under "The cutover". So once these are copied, no program of the user `lolipay` can change what the check runs, within the limit "It trusts root, its own user, and the checks made when its files were copied".

```
d=/usr/local/lib/lolipay-admin-check
useradd --system --user-group --no-create-home --home-dir $d/home --shell /usr/sbin/nologin lolipay-adminchk
install -d -o root -g root -m 755 $d $d/home $d/home/.cargo $d/home/.cargo/bin $d/units
t=$(mktemp -d) && cd "$t" && curl -q -fsSLO https://github.com/stellar/stellar-cli/releases/download/v27.0.0/stellar-cli-27.0.0-x86_64-unknown-linux-gnu.tar.gz && echo '357bf712f6353c28cd33c794402a3c87231757a5b305e6ef1604365af4fdd556  stellar-cli-27.0.0-x86_64-unknown-linux-gnu.tar.gz' | sha256sum -c && tar -xzf stellar-cli-27.0.0-x86_64-unknown-linux-gnu.tar.gz --no-same-owner stellar && echo '14a71be83c2f31686b2b32a2d302fd226e6872c1b46a9c23daaa693a9bf98d80  stellar' | sha256sum -c && install -o root -g root -m 755 stellar $d/home/.cargo/bin/stellar && cd / && rm -rf "$t"
t='<release tag>' i='<tag id from the founder>' h=$d/repo.new/ops/deploy-varial/out/WASM.sha256
test "$(id -nG lolipay-adminchk)" = lolipay-adminchk && test "$(id -gn lolipay-adminchk)" = lolipay-adminchk && rm -rf $d/repo.new && git clone --no-checkout https://github.com/lolipay-anchor/lolipay-monorepo.git $d/repo.new && test "$(git -C $d/repo.new rev-parse "refs/tags/$t")" = "$i" && git -C $d/repo.new checkout -q --detach "refs/tags/$t^{commit}" && test "$(git -C $d/repo.new rev-parse HEAD)" = "$(git -C $d/repo.new rev-parse "refs/tags/$t^{commit}")" && test -z "$(git -C $d/repo.new ls-tree -r "refs/tags/$t^{commit}" | awk '$1=="120000"')" && install -d $d/repo.new/ops/deploy-varial/out && git -C $d/repo.new cat-file tag "$i" | grep -xE '[0-9a-f]{64}  lolipay_(escrow|staking)\.wasm' >"$h.new" && test "$(grep -c ' lolipay_escrow\.wasm$' "$h.new")" = 1 && test "$(grep -c ' lolipay_staking\.wasm$' "$h.new")" = 1 && mv -T "$h.new" "$h" && install -o root -g root -m 644 $d/repo.new/ops/admin-check/lolipay-admin-check{,-watch}.{service,timer} $d/units/ && chown -R lolipay-adminchk: $d/repo.new && mv -T $d/repo.new $d/repo && echo CLONE-OK
```

- Each `sha256sum -c` must print `OK`. Otherwise stop. The `stellar` line runs each step only if the one before it passed, in a new folder that only root can write, so a `FAILED` installs nothing, even when the block is pasted. The first sum is the archive digest that GitHub lists for that file of the release `v27.0.0` of `stellar/stellar-cli`, read on 2026-12-23. The second is the sum of the program inside that archive, measured the same day. This is the server's `uname -m` `x86_64` build.
- The first line of the clone sets the tag name, the tag id and the hash file once, so each is typed only once. `<release tag>` and `<tag id from the founder>` are the name and id the founder gave you, as under "The tag". The last line goes on only while each step passes. It starts with two `test`s: `lolipay-adminchk` must have its own group and no other, because another group, such as `users`, would let other users share its files. Then it deletes a clone left by an earlier stop, and clones without writing any file of the tree. It compares the id of the tag `refs/tags/$t` in the clone with `$i`. Only if they are equal does it write the files of that tag's commit. It then checks that the commit it wrote is the tag's commit, so a branch named like the tag, even the default branch, cannot take its place. Then it refuses the tag if its tree holds any symbolic link, because root would follow one out of the clone, also through a linked folder. Only then does it write `WASM.sha256` from the message of that tag, copy the units, and give the clone to the check. It keeps only lines shaped like a build hash, and goes on only if there is exactly one escrow line and one staking line. So a tag moved on GitHub, or a placeholder left in place, copies and installs nothing. A branch named like the tag is not used: what it installs is the tag's own commit. It must print `CLONE-OK`. Do it at the meeting where the founder gives you the tag. Before you press Enter on the line that sets `t` and `i`, the founder reads that line on your screen against his paper note. Then he reads `CLONE-OK` on your screen. `$d/units` may already hold units of that tag, so every later run is the line under "Make the clone again". If `CLONE-OK` does not print, run that line once, at the same meeting, whatever the cause, with the same read. If it still does not print, the tag does not count as given. The newest tag given in person stays the one before, or none, and the founder sends no release message. He then runs the `git ls-remote` of section 2 of the deploy guide, with `cd ~`, on his own computer. If its id equals his note, the fault is on this server or the network. Fix it, then meet again once with the same tag. If that handover fails too, the tag is not given, and he makes a new tag for a new meeting. If it differs, he treats his GitHub write access as held, and makes a new tag for a new meeting. He never corrects the note, so a note copied wrongly also costs a new tag.
- The units come from the founder's tag, and root installs them as they are. No build checks them, so their content is trusted as the founder. Refusing links stops root from reading a file that is not in the clone. It does not stop a unit that the tag itself carries.
- **Make the clone again** before step 2b, under "The join", with the name and id that matched item (f), even if they are the ones you used here. Before the first move on this server, do the same if the founder gives you another tag in person, with the reads of the bullet above. As root, type this one line with that name and id:

  ```
  d=/usr/local/lib/lolipay-admin-check; rm -rf $d/repo $d/units/* && t='<release tag>' i='<tag id from the founder>' h=$d/repo.new/ops/deploy-varial/out/WASM.sha256 && test "$(id -nG lolipay-adminchk)" = lolipay-adminchk && test "$(id -gn lolipay-adminchk)" = lolipay-adminchk && rm -rf $d/repo.new && git clone --no-checkout https://github.com/lolipay-anchor/lolipay-monorepo.git $d/repo.new && test "$(git -C $d/repo.new rev-parse "refs/tags/$t")" = "$i" && git -C $d/repo.new checkout -q --detach "refs/tags/$t^{commit}" && test "$(git -C $d/repo.new rev-parse HEAD)" = "$(git -C $d/repo.new rev-parse "refs/tags/$t^{commit}")" && test -z "$(git -C $d/repo.new ls-tree -r "refs/tags/$t^{commit}" | awk '$1=="120000"')" && install -d $d/repo.new/ops/deploy-varial/out && git -C $d/repo.new cat-file tag "$i" | grep -xE '[0-9a-f]{64}  lolipay_(escrow|staking)\.wasm' >"$h.new" && test "$(grep -c ' lolipay_escrow\.wasm$' "$h.new")" = 1 && test "$(grep -c ' lolipay_staking\.wasm$' "$h.new")" = 1 && mv -T "$h.new" "$h" && install -o root -g root -m 644 $d/repo.new/ops/admin-check/lolipay-admin-check{,-watch}.{service,timer} $d/units/ && chown -R lolipay-adminchk: $d/repo.new && mv -T $d/repo.new $d/repo && echo CLONE-OK
  ```

  It clones only after the old clone and units are deleted, and it must print `CLONE-OK`. Nothing uses the units until step 2b. Once the line has started, there is no clone until it prints `CLONE-OK`, so line 4 on your paper does not show the guide until then. If it does not print before the first move, follow the bullet above from "If `CLONE-OK` does not print". If it does not print after a move, the server stays moved. Do not do step 2b or steps 3 to 5, and use the stand-in under "The join" every day. Run the line once more at once. If it still does not print, ask the founder to meet, with no value. He runs the `git ls-remote` of section 2 of the deploy guide, with `cd ~`. He does the same at a meeting you asked for because line 3 on your paper did not show the guide. "Run the line again" below then applies only if this line is what failed.
  - If its id differs from his note, he treats his GitHub write access as held and ends its sessions and tokens. He then force-pushes that one tag ref, and nothing else, from a clone of his own whose `refs/tags/<name>` is the id on his note, with the first line below and the name and id on his note. If none of his clones holds that id, you hand him a `git bundle` of `~/lolipay-cutover` in person: make it on the cutover computer with the second line, which must print `BUNDLE-OK`. He fetches the tag from it into a clone of his own with the third line, with `<bundle file>` where he saved it. That line checks the tag against the id on his note after the fetch, and must print `FETCH-OK`. Then he force-pushes with the first line. Then run the line again.
  - If it equals his note, the fault is on this server or the network. Run the line again once you have fixed it, with no further meeting.

  ```
  test "$(git rev-parse 'refs/tags/<release tag>')" = '<tag id from the founder>' && git push --force https://github.com/lolipay-anchor/lolipay-monorepo.git 'refs/tags/<release tag>:refs/tags/<release tag>'
  test "$(git -C ~/lolipay-cutover rev-parse 'refs/tags/<release tag>')" = '<tag id from the founder>' && git -C ~/lolipay-cutover bundle create ~/lolipay-tag.bundle 'refs/tags/<release tag>' && echo BUNDLE-OK
  git fetch '<bundle file>' '+refs/tags/<release tag>:refs/tags/<release tag>' && test "$(git rev-parse 'refs/tags/<release tag>')" = '<tag id from the founder>' && echo FETCH-OK
  ```

  On a later cutover the earlier timers still fire, but once the clone is deleted they cannot start `check.sh`, and they send no alert. Until step 3 passes, your stand-in run is the only check. Between a move and its step 2b, a new tag waits until that step 2b is done. At any other time after the first move, a new tag goes under "When something changes".
- `WASM.sha256` is written by root from the message of the release tag, before the clone is given to the check. No build runs on this server. `verify.sh` also refuses it unless every line is in that message.
- The unit files are copied out of the clone before `chown`, while only root can write it. Later steps install them from `$d/units`, never from the clone.
- Copy every file that `lolipay` can write (`alert.sh`, the server's settings) with `sudo -u lolipay cat` or `sudo -u lolipay grep`, never with `install` or `cp` as root. A link placed there then shows only what `lolipay` may read. `install` as root is only for files that only root can write.
- Never copy `stellar` from a home folder or with `which stellar`. That copies whatever is there now.

**2b. The config, the units and the settings, as root, after the cutover.**

```
d=/usr/local/lib/lolipay-admin-check
install -d -o root -g root -m 755 /etc/lolipay
install -m 644 $d/config.next.env $d/config.env
rm $d/config.next.env
install -m 644 $d/units/lolipay-admin-check*.service $d/units/lolipay-admin-check*.timer /etc/systemd/system/
```

Then the settings line. It writes `/etc/lolipay/admin-check.env` with the three lines `PHASE`, `PATH` and `ALERT_CMD=/usr/bin/echo` only if that file does not exist yet. If it exists, it changes only its `PHASE` line, so an `ALERT_CMD` that step 4 set stays. It holds no secret. `<phase>` is `final` or `no-device`:

```
p='<phase>' f=/etc/lolipay/admin-check.env
case $p in final|no-device) if test -e $f; then sed "s/^PHASE=.*/PHASE=$p/" $f; else printf 'PHASE=%s\nPATH=/usr/local/bin:/usr/bin:/bin\nALERT_CMD=/usr/bin/echo\n' $p; fi >$f.new && test "$(grep -c '^PHASE=' $f.new)" = 1 && grep -qxF PHASE=$p $f.new && mv -T $f.new $f && echo SETTINGS-OK || rm -f $f.new;; esac
```

It must print `SETTINGS-OK`. Otherwise stop: the settings are as they were, and no new file is left. Check that `<phase>` is `final` or `no-device`, and that the file has exactly one `PHASE` line.

- `PHASE` is `no-device` if the admin device has been removed.
- `PATH` holds only folders that root alone can write. It chooses every program that `check.sh` and `alert.sh` start, `bash` itself included, because both start with `#!/usr/bin/env bash`: `curl`, `timeout`, `getent`, `flock`, `mktemp`, `python3` and the rest. It does not choose `stellar` or what `verify.sh` runs: `verify.sh` sets its own `PATH` and runs `stellar` only from `.cargo/bin` in the home of the user. Never add a folder that another user can write.
- **With `/usr/bin/echo` nothing leaves the server:** the alert is only written to the log, although the log says `ALERT DELIVERED`. Keep it until the founder agrees to real alerts (step 4). The settings line writes `ALERT_CMD=/usr/bin/echo` only into a file that does not exist yet. If step 4 was done before "Remove", then after a new install the file is still there with the `ALERT_CMD` and `COORDINATOR_ENV` lines of step 4, and "Remove" has deleted the alert address that `COORDINATOR_ENV` names. Until you repeat step 4, every alert fails, and the log says `ALERT NOT DELIVERED`.
- Never put `REHEARSAL` in this file. If it is set, every run gives no verdict, writes no result and keeps any earlier alarm, so after two days the watch warns too. A rehearsal is run only by hand, with `verify.sh --rehearsal`, never by this check.
- The network is fixed to testnet in four scripts: `check.sh` here, and `prepare.sh`, `verify.sh` and `who-signed.py` in `ops/deploy-varial`. Change all four together.

**3. One real run:**

```
systemctl daemon-reload
systemctl start lolipay-admin-check.service
journalctl -u lolipay-admin-check.service -n 20 --no-pager
```

It must print a line that contains `OK mode real: 19/19 match`. If not, do not go on:

| The log says | Do this |
|---|---|
| `DIFFERENT`, only the `admin signers` line | First check that `PHASE` and the offline keys in `config.env` are current. If they are, "If a key may be stolen" |
| `DIFFERENT`, any other line | "If a key may be stolen" |
| `MISSING` | Compare the address with the one on stellar.expert. If it is right, "If a key may be stolen". Do not send XLM to it |
| `NO VERDICT` | Read the reason in the same line: the build hashes, the clone, `config.env`, `PATH`, or `REHEARSAL is set` |
| `NO ANSWER` | Run it again later |

Then run the command in step 3 of "If a key may be stolen" once. It must end with `read … operations to the end`. If it refuses, repair it now: after a theft there is no time to.

Then check that the service really is kept away from docker, because docker is as good as root. First, `id -nG lolipay-adminchk` must not name `docker`. Then the block itself, tried as `lolipay`, who is in the `docker` group. First without the block. This must print `OK`, otherwise the next test proves nothing:

```
systemd-run --collect --wait --pipe -p User=lolipay curl -sS --unix-socket /run/docker.sock http://localhost/_ping
```

Then with the settings of the service. This must print `Couldn't connect to server`:

```
systemd-run --collect --wait --pipe -p User=lolipay -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateUsers=yes -p CapabilityBoundingSet= \
  -p "InaccessiblePaths=-/run/docker.sock -/run/user -/home/lolipay/.config -/home/lolipay/.ssh" \
  curl -sS --unix-socket /run/docker.sock http://localhost/_ping
```

If it prints `OK`, stop: the block does not hold, so do not do step 4 or 5.

Last, the two installed services. Each must show `User=lolipay-adminchk`, `ProtectHome=yes`, `PrivateUsers=yes` and the same four paths as above. A misspelled path gives no error, so compare them letter by letter:

```
systemctl show -p Id -p User -p ProtectHome -p PrivateUsers -p InaccessiblePaths lolipay-admin-check.service lolipay-admin-check-watch.service
```

If any of them differs, stop: do not do step 4 or 5.

**4. One alert that arrives. Only when the founder agrees, because this sends a real message.** Until then skip this step, do not switch on the timers, and approve no new liquidity provider.

Once agreed, give the check its own copy of this server's `alert.sh` and of its one setting, because it cannot read `/home`. `alert.sh` is in the same folder as the script that `systemctl cat lolipay-heartbeat.service` shows behind `ExecStart=`. As root, with that folder as `<tools>`:

```
d=/usr/local/lib/lolipay-admin-check
sudo -u lolipay cat '<tools>'/alert.sh >$d/alert.sh.new
echo "53e72c386df9d83ec23d6562ee08a2ea3f197dad80a27e86b7468413d1a28b35  $d/alert.sh.new" | sha256sum -c && chmod 755 $d/alert.sh.new && mv -T $d/alert.sh.new $d/alert.sh
install -o root -g lolipay-adminchk -m 640 /dev/null /etc/lolipay/admin-check-alert.env.new && sudo -u lolipay grep -m1 '^ALERT_WEBHOOK_URL=' /home/lolipay/lolipay-monorepo/services/coordinator/.env >>/etc/lolipay/admin-check-alert.env.new && test "$(wc -l </etc/lolipay/admin-check-alert.env.new)" = 1 && test "$(cut -s -d/ -f1-3 /etc/lolipay/admin-check-alert.env.new | grep -cxF 'ALERT_WEBHOOK_URL=https://<host>')" = 1 && mv -T /etc/lolipay/admin-check-alert.env.new /etc/lolipay/admin-check-alert.env && echo ALERT-ADDRESS-OK || rm -f /etc/lolipay/admin-check-alert.env.new
```

- `sha256sum -c` must print `OK`. The same line makes the copy runnable and puts it in place only if it did, so a `FAILED` changes nothing, even when the block is pasted. Then run `rm $d/alert.sh.new` and stop: that is not the `alert.sh` this guide was checked against, read on 2026-12-23. A changed `alert.sh` is installed only with a new version of this guide, in a new release tag, that names its new sum.
- The `grep` prints nothing, and copies only the first `ALERT_WEBHOOK_URL=` line, which is the one `alert.sh` uses. Never print that file, because the address is a secret.
- The last line writes a new file, `admin-check-alert.env.new`, and puts it in place of the live one only if it holds exactly one line and that address, up to its host, is the provider the founder agreed to. `<host>` is that provider's host, such as `discord.com`. It prints only a verdict, never a part of the address. It must print `ALERT-ADDRESS-OK`. Otherwise it has deleted the new file and left the live one as it was: stop. The server's settings hold no alert address, or it is not that provider's, or it is not one plain `https://` address.

Then set `ALERT_CMD=/usr/local/lib/lolipay-admin-check/alert.sh` in `/etc/lolipay/admin-check.env` and add the line `COORDINATOR_ENV=/etc/lolipay/admin-check-alert.env`. The copies do not follow changes: after a change to the webhook, repeat the line that ends `ALERT-ADDRESS-OK`; after a change to `alert.sh`, see above. Run the copy with `--check` first, as the check's own user and in the same sandbox as the service: it only says whether a channel is set up, and sends nothing.

```
systemd-run --collect --wait --pipe -p User=lolipay-adminchk -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateUsers=yes -p CapabilityBoundingSet= \
  -p "InaccessiblePaths=-/run/docker.sock -/run/user -/home/lolipay/.config -/home/lolipay/.ssh" \
  -p EnvironmentFile=/etc/lolipay/admin-check.env \
  /usr/local/lib/lolipay-admin-check/alert.sh --check
```

The command expects the wrong end state on purpose, so one line must fail. Use `final` in place of `no-device` if `PHASE` is `no-device`. Its state folder disappears by itself:

```
systemd-run --collect --wait --pipe -p User=lolipay-adminchk -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateUsers=yes -p CapabilityBoundingSet= \
  -p "InaccessiblePaths=-/run/docker.sock -/run/user -/home/lolipay/.config -/home/lolipay/.ssh" \
  -p RuntimeDirectory=lolipay-admin-check-test -p EnvironmentFile=/etc/lolipay/admin-check.env \
  -E STATE_DIRECTORY=/run/lolipay-admin-check-test -E "ALERT_PREFIX=TEST, ignore: " \
  /usr/local/lib/lolipay-admin-check/repo/ops/admin-check/check.sh run /usr/local/lib/lolipay-admin-check/config.env no-device
```

It must print `ALERT DELIVERED` and exit 1. **Then open the alert channel and read the message there.** Only a person seeing it counts.

**5. Switch on both timers** after step 4:

```
systemctl enable --now lolipay-admin-check.timer lolipay-admin-check-watch.timer
systemctl list-timers 'lolipay-admin-check*'
```

The next day, read that the timer ran it: the log must show a run just after 05:00 UTC, when nobody started it by hand.

```
journalctl -u lolipay-admin-check.service --since "05:00 UTC" --no-pager
```

`/var/lib/lolipay-admin-check/last` holds the time and the result of the newest result, but not who started the run.

## When something changes

The stored pin is never edited. What changes is the installed copy, `/usr/local/lib/lolipay-admin-check/config.env`, and nothing else. Never edit it in place. As root, run `d=/usr/local/lib/lolipay-admin-check`, then write the changed copy as a new file, such as `sed 's/^RESOLVER=.*/RESOLVER=<address>/' $d/config.env >$d/config.next.env`, with one `-e '…'` for each line that changes, never by copying a file that another user can write. A change is written only after "The join" has matched, and only when both are true: the operator asked for exactly this change, from the operator contact under "Pin and cutover", and your own reading of the chain shows exactly that change: an alert from this check, or, while this check is not installed or gives no verdict, your own run of the command under "The meetings". Read the change in the full output (the log, or your own run), not in the alert, because an alert can be cut:

- **Admin device removed:** set `PHASE=no-device` in `/etc/lolipay/admin-check.env`, as below, only if the `admin signers and thresholds` line is the only failing line, and shows after `got` `ADMIN` with weight 0 and both stored offline keys with weight 2, limits `(2, 2, 2)`.
- **New offline key:** set `ADMIN_BACKUP` and `ADMIN_BACKUP_2` to the two keys the request names, only if the `admin signers and thresholds` line shows after `got` `ADMIN` with weight 1 (0 after `remove-device`) and exactly those two keys with weight 2, and limits `(2, 2, 2)`.
- **New resolver:** set `RESOLVER` to the address the request names, only if `escrow.resolver` and `staking.resolver` show exactly that address after `got`. The `resolver signers and thresholds` line reads the account named in `config.env`, so it can only show the new resolver after the change. If the request says the old resolver was stolen, its `resolver signers and thresholds` line may also fail before the change; that line is part of the change.

After writing, run the command under "The meetings" again with `config.next.env` in place of `config.env`. It must end `mode real: 19/19 match`, which for a new resolver includes `resolver signers and thresholds` with that address at weight 1 and limits `(1, 1, 2)`. If it does, put it in place with `install -m 644 $d/config.next.env $d/config.env && rm $d/config.next.env`. Otherwise run `rm $d/config.next.env` and stop: the installed copy is as it was. Only then change `RESOLVER_ADDRESS` in `/home/lolipay/lolipay-monorepo/services/coordinator/.env`, apply it with the lines below exactly as under "The join", and repeat step 3:

```
q=$(docker exec lolipayprod-postgres-1 psql -U lolipay -d lolipay -tAc "SELECT count(*) FROM \"Sep24Transaction\" t LEFT JOIN \"Order\" o ON o.id = t.\"orderId\" WHERE t.\"startedAt\" > now() - interval '15 minutes' AND (o.id IS NULL OR o.status NOT IN ('RELEASED','REFUNDED','EXPIRED','CANCELLED')) UNION ALL SELECT count(*) FROM \"KycVerification\" WHERE status = 'PROCESSING' AND \"updatedAt\" > now() - interval '15 minutes'") && test "$q" = "$(printf '0\n0')" && echo NONE-IN-FLIGHT &&
c=$(docker inspect -f '{{.Image}}' lolipayprod-coordinator-1) && test -n "$c" && test "$c" = "$(docker image inspect -f '{{.Id}}' lolipayprod-coordinator)" && echo IMAGE-SAME &&
docker compose -p lolipayprod -f /home/lolipay/lolipay-monorepo/services/coordinator/docker-compose.prod.yml up -d --no-build --no-deps coordinator
n=0; until curl -sf -m 5 https://api.lolipay.app/health >/dev/null || test $n -ge 40; do sleep 3; n=$((n+1)); done; curl -sf -m 5 https://api.lolipay.app/health >/dev/null && echo HEALTH-OK
```

For the admin device removed, nothing goes into `config.next.env`: run the command under "The meetings" with `no-device`, and only if it ends `mode real: 19/19 match`, run the settings line of step 2b with `no-device` as `<phase>`. Then repeat step 3. A request alone is never enough, and an alert alone is never enough. Never copy a received `config.env`, and never refresh a line from the chain. After a new release tag, take its name and id as under "The tag", only in person, from the founder himself. Then, as root, run the block below. Its `sed` line writes `config.next.env` from the installed copy with only the tag changed, not from the pin, because the pin does not hold the changes made under this section. Its last line makes a new clone of that tag exactly as the last line of step 2a does, with the same checks. It writes `WASM.sha256` the same way and copies out its units. It swaps the new clone in only if `config.next.env` differs from the installed copy in nothing but the `RELEASE_TAG` line, and that line names `<release tag>`:

```
d=/usr/local/lib/lolipay-admin-check
t='<release tag>' i='<tag id from the founder>' h=$d/repo.new/ops/deploy-varial/out/WASM.sha256
sed "s|^RELEASE_TAG=.*|RELEASE_TAG=$t|" $d/config.env >$d/config.next.env
test "$(id -nG lolipay-adminchk)" = lolipay-adminchk && test "$(id -gn lolipay-adminchk)" = lolipay-adminchk && rm -rf $d/repo.new && git clone --no-checkout https://github.com/lolipay-anchor/lolipay-monorepo.git $d/repo.new && test "$(git -C $d/repo.new rev-parse "refs/tags/$t")" = "$i" && git -C $d/repo.new checkout -q --detach "refs/tags/$t^{commit}" && test "$(git -C $d/repo.new rev-parse HEAD)" = "$(git -C $d/repo.new rev-parse "refs/tags/$t^{commit}")" && test -z "$(git -C $d/repo.new ls-tree -r "refs/tags/$t^{commit}" | awk '$1=="120000"')" && install -d $d/repo.new/ops/deploy-varial/out && git -C $d/repo.new cat-file tag "$i" | grep -xE '[0-9a-f]{64}  lolipay_(escrow|staking)\.wasm' >"$h.new" && test "$(grep -c ' lolipay_escrow\.wasm$' "$h.new")" = 1 && test "$(grep -c ' lolipay_staking\.wasm$' "$h.new")" = 1 && mv -T "$h.new" "$h" && install -o root -g root -m 644 $d/repo.new/ops/admin-check/lolipay-admin-check{,-watch}.{service,timer} $d/units/ && chown -R lolipay-adminchk: $d/repo.new && diff <(grep -v '^RELEASE_TAG=' $d/config.env) <(grep -v '^RELEASE_TAG=' $d/config.next.env) && grep -qxF "RELEASE_TAG=$t" $d/config.next.env && rm -rf $d/repo.old && mv -T $d/repo $d/repo.old && mv -T $d/repo.new $d/repo && echo SWAPPED
```

If it did not print `SWAPPED`, run `{ test -e $d/repo || mv -T $d/repo.old $d/repo; } && rm -rf $d/repo.new $d/config.next.env $d/units/*` and stop: the clone in use is the old one, and the units of the new tag are deleted. If it printed `SWAPPED`, run the command under "The meetings" with `config.next.env` in place of `config.env`. If that does not end `mode real: 19/19 match`, put the old clone back and delete the new one, its config and its units with `test -d $d/repo.old && { test ! -e $d/repo || mv -T $d/repo $d/repo.refused; } && mv -T $d/repo.old $d/repo && rm -rf $d/repo.refused $d/config.next.env $d/units/* && echo ROLLED-BACK`, and stop. It must print `ROLLED-BACK`. Otherwise it has moved nothing and the clone in use is the one it was: either there is no `$d/repo.old`, because the swap did not happen, so run the line for a run that did not print `SWAPPED` instead, or a `$d/repo.refused` is left from an earlier rollback, so delete it with `rm -rf $d/repo.refused` and run this line again. With `$d/units` empty, step 2b's units line fails until a clone of a tag that passes copies them again. If it ends `mode real: 19/19 match`, do only the `install` and `rm` lines of step 2b, which also install the units of the new tag, and leave `/etc/lolipay/admin-check.env` as it is. Then run `systemctl daemon-reload`, and repeat step 3. A new version of `stellar` comes only with a new version of this guide that names its archive and both sums; then repeat the `stellar` line of step 2a and step 3.

Run the new-tag block above at the meeting where the founder gives you the tag. Before you press Enter on the line that sets `t` and `i`, he reads that line on your screen against his paper note. If it does not print `SWAPPED`, run the line for that case above, then the block once more. The founder stays for your run under "The meetings" with `config.next.env`. The tag counts as given only if that run ends `mode real: 19/19 match`. If it ends in `ROLLED-BACK`, or `SWAPPED` never printed, the tag does not count as given and the founder sends no release message. If that run shows a failing line, also follow "If a key may be stolen" at once. The installed tag stays as it was.

Until the line is changed, the daily alert is expected, but only with the exact lines the operator's change causes. Any other line is a theft. Residual: the alert proves a change happened, not who made it. Someone holding an offline key and the operator's accounts can make a change, ask for it, and see it accepted after one alert.

## Remove

```
systemctl disable --now lolipay-admin-check.timer lolipay-admin-check-watch.timer
cd /etc/systemd/system && rm lolipay-admin-check.service lolipay-admin-check.timer lolipay-admin-check-watch.service lolipay-admin-check-watch.timer
systemctl daemon-reload
```

Then `rm -f /etc/lolipay/admin-check-alert.env`, because it holds the alert address. `/usr/local/lib/lolipay-admin-check` (the clone, `stellar`, `alert.sh`, `config.env` and the copied units), `/var/lib/lolipay-admin-check`, `/etc/lolipay/admin-check.env` and the user `lolipay-adminchk` stay. They do nothing without the timers and hold no secret. `/etc/lolipay` also holds files of other services.

Before you install it again, the state folder `/var/lib/lolipay-admin-check` must be deleted. Otherwise an old undelivered alert is sent as if it were new.

## Tests

```
python3 -I -B ops/admin-check/test_check.py
python3 -I -B ops/admin-check/test_check.py --live Testnet
```

The first needs no network. The second asks testnet for an account that does not exist and runs once with no network. It writes its alerts to a file. Neither test can send a message. This check never runs a rehearsal; run one by hand with `verify.sh --rehearsal`.
