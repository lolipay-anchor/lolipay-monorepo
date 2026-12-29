import base64, json, os, pathlib, random, re, shutil, stat, subprocess, sys, tempfile, time, unittest

HERE = pathlib.Path(__file__).resolve().parent
VARIAL = HERE.parent / "deploy-varial"
LIVE = "--live" in sys.argv
ADMIN = "GCTPI2ZVTT67XXCJP2GF5I3L4PRYYYKM7OY7NQA2W5VZYSAW6UOU2RCN"
DAY = 86400
HOUR = 3600

CURL = """#!/usr/bin/env bash
echo "$*" >>"$FAKE/curl-args"
out=/dev/stdout url=
while (($#)); do case $1 in -o) out=$2; shift;; http*) url=$1;; esac; shift; done
net=$(cat "$FAKE/net")
case $net in
  down) printf 'cannot connect\\nFORGED OK 19/19 match\\033[2K\\n' >&2; echo 000; exit 6;;
  full) echo 200; exit 23;;
  html) echo '<html>not found</html>' >"$out"; printf 404; exit 0;;
  other) echo '{"id":"somebody else"}' >"$out"; printf 200; exit 0;;
  rpc-down) [[ $url == *horizon* ]] || exit 7;;
  gone*) echo '{"type":"https://stellar.org/horizon-errors/not_found","status":404}' >"$out"; printf 404
    [[ $net != gone-then-* ]] || echo "${net#gone-then-}" >"$FAKE/net"
    exit 0;;
esac
if [[ $url == *horizon* ]]; then echo "{\\"id\\":\\"${url##*/}\\"}" >"$out"; printf 200
else echo '{"result":{"status":"healthy"}}'; fi
"""
SLEEP = """#!/usr/bin/env bash
echo "$1" >>"$FAKE/slept"
"""
TIMEOUT = """#!/usr/bin/env bash
echo "$1 ${2##*/}" >>"$FAKE/limits"
exec /usr/bin/timeout "$@"
"""
VERIFY = """#!/usr/bin/env bash
echo "$*" >>"$FAKE/verified"
echo "$HOME" >>"$FAKE/homes"
mode=real; [[ $1 != --rehearsal ]] || mode=REHEARSAL
n=$(wc -l <"$FAKE/verified")
file=$FAKE/verify.$n; [[ -f $file ]] || file=$FAKE/verify
source "$file"
"""
ALERT = """#!/usr/bin/env bash
[[ ! -f $FAKE/alert-killed ]] || { rm "$FAKE/alert-killed"; p=$PPID; [[ $(ps -o comm= "$p") != timeout ]] || p=$(ps -o ppid= "$p"); kill -9 $p; exit 1; }
[[ ! -f $FAKE/alert-down ]] || exit 1
printf '%s\\0' "$1" >>"$FAKE/alerts"
"""
PASS = 'echo "ok   a b"; echo "mode $mode: 19/19 match"'
FAIL = 'echo "FAIL admin signers and thresholds got X want Y"; echo "mode $mode: 18/19 match"; exit 1'
REFUSE = 'echo "REFUSED: the code of lolipay_escrow on chain is abc" >&2; exit 1'

ROWS = ["escrow.admin", "escrow.resolver", "escrow.usdc_token", "escrow.fiat_attestor", "escrow.default_platform_wallet", "escrow.default_platform_fee_bps",
        "escrow.dispute_window", "escrow.paused", "escrow.early_release_providers", "staking.admin", "staking.resolver", "staking.admin != resolver", "staking.usdc_token",
        "staking.escrow_contract", "staking.min_stake", "staking.cooldown_secs", "staking.paused", "admin signers and thresholds, no-device", "resolver signers and thresholds"]


def failing(*rows):
    return "".join(f'echo "FAIL {row} got {"G" * 56} want {"C" * 56}"; ' for row in rows) + "exit 1"


def script(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.state = self.tmp / "state"
        self.state.mkdir()
        self.config = self.tmp / "config.env"
        self.config.write_text(f"ADMIN={ADMIN}\n")
        (self.tmp / "admin-check").mkdir()
        shutil.copy(HERE / "check.sh", self.tmp / "admin-check/check.sh")

    def go(self, *args, **env):
        base = {"PATH": os.environ["PATH"], "HOME": str(self.state), "STATE_DIRECTORY": str(self.state)}
        done = subprocess.run([self.tmp / "admin-check/check.sh", *args], env={**base, **self.env, **env}, capture_output=True, text=True, timeout=600)
        self.log = done.stdout + done.stderr
        return done.returncode


class Fakes(Case):
    def setUp(self):
        super().setUp()
        for name, text in (("curl", CURL), ("sleep", SLEEP), ("timeout", TIMEOUT)):
            script(self.tmp / "bin" / name, text)
        script(self.tmp / "alert", ALERT)
        script(self.tmp / "deploy-varial/verify.sh", VERIFY)
        self.net("up")
        self.verify(PASS)
        self.env = {"FAKE": str(self.tmp), "ALERT_CMD": str(self.tmp / "alert"), "PATH": f"{self.tmp}/bin:{os.environ['PATH']}"}

    def net(self, value):
        (self.tmp / "net").write_text(value)

    def verify(self, text, attempt=None):
        (self.tmp / (f"verify.{attempt}" if attempt else "verify")).write_text(text)

    def alerts(self):
        path = self.tmp / "alerts"
        return path.read_text().split("\0")[:-1] if path.exists() else []

    def lines(self, name):
        path = self.tmp / name
        return path.read_text().splitlines() if path.exists() else []

    def channel(self, works):
        (self.tmp / "alert-down").unlink(missing_ok=True) if works else (self.tmp / "alert-down").touch()

    def run_check(self, phase="final", **env):
        return self.go("run", str(self.config), phase, **env)

    def later(self, seconds):
        for name in ("last", "alerted"):
            path = self.state / name
            if path.exists():
                then, _, rest = path.read_text().partition(" ")
                path.write_text(f"{int(then) - seconds} {rest}".rstrip() + "\n")


class Offline(Fakes):
    def test_all_lines_pass_is_silent(self):
        self.assertEqual(self.run_check(), 0, self.log)
        self.assertEqual(self.alerts(), [])
        self.assertEqual(self.lines("verified"), [f"{self.config} final"])

    def test_no_device_is_handed_to_the_verifier(self):
        self.assertEqual(self.run_check("no-device"), 0)
        self.assertEqual(self.lines("verified"), [f"{self.config} no-device"])

    def test_a_failing_line_alerts_at_once_with_that_line(self):
        self.verify(FAIL)
        self.assertEqual(self.run_check(), 1)
        self.assertEqual(len(self.lines("verified")), 1)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("FAIL admin signers and thresholds got X want Y", self.alerts()[0])

    def test_many_failing_lines_do_not_push_a_name_out_of_the_alert_or_the_log(self):
        self.verify(f'echo "FAIL escrow.early_release_providers got {["G" * 56] * 20} want []"; {FAIL}')
        self.run_check()
        for text in (self.alerts()[0], self.log):
            self.assertIn("FAIL admin signers and thresholds", text)
        self.assertIn("thresholds got X want Y", self.log)

    def test_an_alarm_names_the_steps_in_the_guide(self):
        section = "If a key may be stolen"
        self.assertIn(f"## {section}\n", (HERE / "README.md").read_text())
        for text in (FAIL, PASS, REFUSE):
            self.verify(text)
            self.run_check()
        self.net("gone")
        self.run_check()
        self.assertEqual([section in a for a in self.alerts()], [True] * 4)

    def test_outside_text_cannot_forge_a_log_line(self):
        self.verify("printf 'REFUSED: x\\nFORGED OK 19/19 match\\033[2K\\n' >&2; exit 1")
        for code in (2, 3):
            self.assertEqual(self.run_check(), code)
            self.assertIn("FORGED", self.log)
            self.assertEqual([l for l in self.log.splitlines() if l.startswith("FORGED")], [])
            self.assertNotIn("\033", self.log)
            self.later(2 * DAY)
            self.net("down")
        self.assertEqual(len(self.alerts()), 2)
        for text in self.alerts():
            self.assertIsNone(re.search(r"[\x00-\x1f]", text))

    def test_a_failing_line_alerts_even_if_the_verifier_exits_0(self):
        self.verify('echo "FAIL x"; echo "mode real: 19/19 match"')
        self.assertEqual(self.run_check(), 1)

    def test_a_failing_line_alerts_again_the_next_day(self):
        self.verify(FAIL)
        self.run_check()
        self.run_check()
        self.assertEqual(len(self.alerts()), 2)

    def test_a_missing_account_is_urgent_after_a_second_look(self):
        self.net("gone")
        self.assertEqual(self.run_check(), 4)
        self.assertEqual(self.lines("verified"), [])
        self.assertEqual(self.lines("slept"), ["30"])
        self.assertEqual(len(self.alerts()), 1)
        self.assertTrue(self.alerts()[0].startswith("URGENT"))
        self.assertIn("Do not send XLM", self.alerts()[0])

    def test_a_single_404_followed_by_the_account_is_not_urgent(self):
        self.net("gone-then-up")
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.alerts(), [])

    def test_a_contradicted_404_is_forgotten(self):
        self.net("gone-then-up")
        self.verify(REFUSE)
        self.assertEqual(self.run_check(), 2)

    def test_a_single_404_that_nothing_contradicts_is_urgent_and_says_so(self):
        self.net("gone-then-down")
        self.assertEqual(self.run_check(), 4)
        self.assertIn("only once", self.alerts()[0])

    def test_two_404s_do_not_say_that_there_was_only_one(self):
        self.net("gone")
        self.run_check()
        self.assertNotIn("only once", self.alerts()[0])

    def test_an_account_that_vanishes_during_the_verifier_is_missing(self):
        self.verify('echo gone >"$FAKE/net"; ' + REFUSE)
        self.assertEqual(self.run_check(), 4)

    def test_an_account_that_vanishes_in_the_last_attempt_is_missing(self):
        self.verify(REFUSE)
        self.verify('echo gone >"$FAKE/net"; ' + REFUSE, attempt=3)
        self.assertEqual(self.run_check(), 4)

    def test_an_answer_that_is_not_about_the_account_is_no_answer(self):
        for net in ("html", "other"):
            self.run_check()
            self.net(net)
            self.assertEqual(self.run_check(), 3, net)
            self.assertEqual(self.alerts(), [])
            self.net("up")

    def test_one_run_without_an_answer_is_logged_and_silent(self):
        self.run_check()
        self.later(DAY)
        self.net("down")
        self.assertEqual(self.run_check(), 3)
        self.assertEqual(self.lines("slept"), ["600", "600"])
        self.assertEqual(self.alerts(), [])
        self.assertIn("NO ANSWER", self.log)

    def test_the_second_daily_run_without_an_answer_alerts(self):
        self.run_check()
        self.net("down")
        self.later(DAY)
        self.run_check()
        self.later(DAY)
        self.assertEqual(self.run_check(), 3)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("NOT an all-clear", self.alerts()[0])

    def test_no_answer_without_any_earlier_result_alerts(self):
        self.net("down")
        self.assertEqual(self.run_check(), 3)
        self.assertEqual(len(self.alerts()), 1)

    def test_an_answer_between_two_network_failures_starts_again(self):
        self.run_check()
        for net in ("down", "up", "down"):
            self.later(DAY)
            self.net(net)
            self.run_check()
        self.assertEqual(self.alerts(), [])

    def test_a_network_failure_that_passes_on_the_second_attempt_is_ok(self):
        self.verify('echo "REFUSED: cannot read account ADMIN" >&2; exit 1', attempt=1)
        self.assertEqual(self.run_check(), 0)

    def test_a_refusal_while_rpc_is_down_is_no_answer(self):
        self.net("rpc-down")
        self.verify(REFUSE)
        self.assertEqual(self.run_check(), 3)

    def test_a_refusal_while_the_network_answers_alerts_after_three_attempts(self):
        self.verify(REFUSE)
        self.assertEqual(self.run_check(), 2)
        self.assertEqual(len(self.lines("verified")), 3)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("the code of lolipay_escrow on chain is abc", self.alerts()[0])

    def test_two_refusals_decide_even_if_one_attempt_had_no_answer(self):
        self.verify(REFUSE)
        self.verify('echo rpc-down >"$FAKE/net"; ' + REFUSE, attempt=1)
        self.verify('echo up >"$FAKE/net"; ' + REFUSE, attempt=2)
        self.assertEqual(self.run_check(), 2)

    def test_one_refusal_between_network_failures_is_no_answer(self):
        self.verify(REFUSE, attempt=1)
        self.verify('echo down >"$FAKE/net"; ' + REFUSE, attempt=2)
        self.assertEqual(self.run_check(), 3)

    def test_a_full_count_with_another_exit_code_is_not_ok(self):
        self.verify('echo "mode real: 19/19 match"; exit 1')
        self.assertEqual(self.run_check(), 2)

    def test_exit_0_without_a_full_count_is_not_ok(self):
        for text in ("true", 'echo "mode real: 18/19 match"', 'echo "mode real: 0/0 match"', 'echo "19/19 match"', 'echo "mode REHEARSAL: 19/19 match"', 'echo "mode real: 19/19 match "'):
            self.verify(text)
            self.assertEqual(self.run_check(), 2, text)

    def test_a_config_without_an_admin_is_not_ok_even_if_the_verifier_passes(self):
        self.config.write_text("ADMIN=\n")
        self.assertEqual(self.run_check(), 2)

    def test_a_missing_verifier_or_config_is_not_ok(self):
        (self.tmp / "deploy-varial/verify.sh").unlink()
        self.assertEqual(self.run_check(), 2)
        self.config.unlink()
        self.assertEqual(self.run_check(), 2)
        self.assertEqual(len(self.alerts()), 2)

    def test_everything_that_can_hang_has_a_time_limit(self):
        self.verify(REFUSE)
        self.run_check()
        self.assertEqual(set(self.lines("limits")), {"300 verify.sh", "60 alert"})
        self.assertEqual([c for c in self.lines("curl-args") if "--max-time 30" not in c or "--max-filesize 2000000" not in c], [])

    def test_an_unusable_temporary_folder_alerts_the_same_day(self):
        self.assertEqual(self.run_check(TMPDIR=str(self.tmp / "none")), 2)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("cannot write", self.alerts()[0])

    def test_a_temporary_folder_that_refuses_files_alerts_the_same_day(self):
        script(self.tmp / "bin/mktemp", '#!/usr/bin/env bash\nmkdir "$FAKE/shut"; chmod 500 "$FAKE/shut"; echo "$FAKE/shut"\n')
        self.assertEqual(self.run_check(), 2)
        self.assertIn("cannot write", self.alerts()[0])

    def test_a_disk_that_fills_up_during_the_run_alerts_the_same_day(self):
        self.net("full")
        self.assertEqual(self.run_check(), 2)
        self.assertEqual(len(self.alerts()), 1)

    def test_a_state_folder_that_cannot_be_written_alerts_the_same_day(self):
        (self.state / "lock").touch()
        self.state.chmod(0o500)
        self.addCleanup(self.state.chmod, 0o700)
        self.assertEqual(self.run_check(), 2)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("cannot write", self.alerts()[0])
        self.channel(False)
        self.assertEqual(self.run_check(), 5)

    def test_an_alarm_is_told_even_if_it_cannot_be_kept(self):
        (self.state / "pending.new").symlink_to("/dev/full")
        self.verify(FAIL)
        self.assertEqual(self.run_check(), 1)
        self.assertEqual(len(self.alerts()), 1)

    def test_a_lock_that_cannot_be_opened_is_told(self):
        (self.state / "lock").mkdir()
        for args in (("run", str(self.config), "final"), ("watch",)):
            self.assertEqual(self.go(*args), 2)
        self.assertEqual(len(self.alerts()), 2)
        self.assertIn("NOT an all-clear", self.alerts()[0])
        self.channel(False)
        self.assertEqual(self.go("watch"), 5)

    def test_without_a_state_folder_it_does_not_use_another_one(self):
        self.assertEqual(self.go("watch", STATE_DIRECTORY=""), 2)

    def test_a_lock_that_is_never_released_is_told(self):
        script(self.tmp / "bin/flock", '#!/usr/bin/env bash\necho "$*" >>"$FAKE/flock-args"\nexit 1\n')
        self.assertEqual(self.go("watch"), 2)
        self.assertEqual(self.lines("flock-args"), ["-w 3000 9"])
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("lock", self.alerts()[0])

    def test_the_watch_waits_for_a_run_in_progress(self):
        self.verify(f'touch "$FAKE/started"; /usr/bin/sleep 1; {PASS}')
        env = {"HOME": str(self.state), "STATE_DIRECTORY": str(self.state), **self.env}
        running = subprocess.Popen([self.tmp / "admin-check/check.sh", "run", self.config, "final"], env=env, stdout=subprocess.DEVNULL, start_new_session=True)
        def stop():
            try:
                os.killpg(running.pid, 9)
            except ProcessLookupError:
                pass
            running.wait()
        self.addCleanup(stop)
        deadline = time.monotonic() + 10
        while not (self.tmp / "started").exists():
            self.assertIsNone(running.poll(), "check.sh ended before the run started")
            self.assertLess(time.monotonic(), deadline, "the run did not start within 10 seconds")
            time.sleep(0.01)
        self.assertEqual(self.go("watch"), 0, self.log)
        self.assertEqual(running.wait(), 0)

    def test_each_result_is_recorded_under_its_name(self):
        for text, name in ((PASS, "ok"), (FAIL, "changed"), (REFUSE, "refused")):
            self.verify(text)
            self.run_check()
            self.assertEqual((self.state / "last").read_text().split()[2:], [name])
        self.net("gone")
        self.run_check()
        self.assertEqual((self.state / "last").read_text().split()[2:], ["missing"])

    def test_the_record_is_replaced_and_never_rewritten_in_place(self):
        self.run_check()
        old = (self.state / "last").read_text()
        os.link(self.state / "last", self.tmp / "old")
        self.verify(FAIL)
        self.run_check()
        self.assertEqual((self.tmp / "old").read_text(), old)

    def test_recovery_is_told_once_and_only_after_an_alert(self):
        self.verify(FAIL)
        self.run_check()
        self.verify(PASS)
        self.run_check()
        self.run_check()
        self.assertEqual(len(self.alerts()), 2)
        self.assertIn("passes again", self.alerts()[1])

    def test_an_undelivered_alarm_is_delivered_once_by_the_watch(self):
        self.channel(False)
        self.verify(FAIL)
        self.assertEqual(self.run_check(), 5)
        self.assertEqual(self.go("watch"), 5)
        self.channel(True)
        self.assertEqual(self.go("watch"), 0)
        self.assertEqual(self.go("watch"), 0)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("FAIL admin signers", self.alerts()[0])

    def test_an_old_all_clear_never_follows_a_newer_alarm(self):
        self.verify(FAIL)
        self.run_check()
        self.channel(False)
        self.verify(PASS)
        self.assertEqual(self.run_check(), 5)
        self.channel(True)
        self.verify(FAIL)
        self.run_check()
        self.go("watch")
        self.assertEqual(["passes again" in a for a in self.alerts()], [False, False])

    def undelivered_all_clear(self):
        self.verify(FAIL)
        self.run_check()
        self.channel(False)
        self.verify(PASS)
        self.run_check()

    def test_an_old_all_clear_is_dropped_if_the_new_alarm_cannot_be_kept(self):
        self.undelivered_all_clear()
        (self.state / "pending.new").symlink_to("/dev/full")
        self.verify(FAIL)
        self.assertEqual(self.run_check(), 5)
        self.channel(True)
        self.go("watch")
        self.assertEqual([a for a in self.alerts() if "passes again" in a], [])

    def test_an_all_clear_that_repeats_an_alarm_becomes_that_alarm_if_the_new_one_cannot_be_kept(self):
        self.channel(False)
        self.undelivered_all_clear()
        self.assertIn("FAIL admin signers", (self.state / "pending").read_text())
        (self.state / "pending.new").symlink_to("/dev/full")
        self.assertEqual(self.run_check(TMPDIR=str(self.tmp / "none")), 5)
        self.channel(True)
        self.go("watch")
        self.assertEqual(len(self.alerts()), 1)
        self.assertNotIn("passes again", self.alerts()[0])
        self.assertIn("FAIL admin signers", self.alerts()[0])

    def test_an_old_all_clear_is_dropped_if_the_folder_became_read_only(self):
        self.undelivered_all_clear()
        self.state.chmod(0o500)
        self.addCleanup(self.state.chmod, 0o700)
        self.channel(True)
        self.assertEqual(self.run_check(), 2)
        self.go("watch")
        self.assertEqual(["passes again" in a for a in self.alerts()], [False, False])

    def test_a_delivered_alarm_is_not_sent_again_if_it_cannot_be_deleted(self):
        self.channel(False)
        self.verify(FAIL)
        self.run_check()
        self.state.chmod(0o500)
        self.addCleanup(self.state.chmod, 0o700)
        self.channel(True)
        self.go("watch")
        self.go("watch")
        self.assertEqual(len(self.alerts()), 1)

    def test_no_verdict_never_replaces_an_undelivered_finding(self):
        for net, text, finding in (("up", FAIL, "FAIL admin signers"), ("gone", PASS, "URGENT")):
            self.channel(False)
            self.net(net)
            self.verify(text)
            self.run_check()
            self.net("up")
            self.verify(REFUSE)
            self.assertEqual(self.run_check(), 5)
            self.channel(True)
            self.assertEqual(self.run_check(), 2)
            self.assertIn(finding, self.alerts()[-1])
            self.run_check()
            self.assertIn("no verdict", self.alerts()[-1])

    def test_a_finding_replaces_an_undelivered_warning_and_stands_alone(self):
        for net, finding in (("up", "FAIL admin signers"), ("gone", "URGENT")):
            self.channel(False)
            self.net("up")
            self.verify(REFUSE)
            self.run_check()
            self.channel(True)
            self.net(net)
            self.verify(FAIL)
            self.run_check()
            self.assertIn(finding, self.alerts()[-1])
            self.assertNotIn("no verdict", self.alerts()[-1])

    def days(self, *steps):
        for works, net, text in steps:
            self.channel(works)
            self.net(net)
            self.verify(text)
            self.run_check()
        return "".join(self.alerts()[-1:])

    def test_a_finding_names_what_failed_earlier_and_was_never_delivered(self):
        both, one = failing("escrow.paused", "admin signers and thresholds, final"), failing("escrow.paused")
        text = self.days((False, "up", both), (True, "up", one))
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("FAIL escrow.paused got", text)
        self.assertIn("No longer failing, but never delivered: FAIL admin signers and thresholds, final.", text)
        self.assertNotIn("No longer failing", self.days((True, "up", one)))

    def test_an_earlier_finding_is_still_named_after_more_undelivered_days(self):
        theft, other = failing("escrow.resolver"), failing("escrow.paused")
        for between in ((False, "up", other), (False, "up", PASS), (False, "up", REFUSE), (False, "gone", PASS)):
            text = self.days((False, "up", theft), between, (True, "up", failing("staking.paused")))
            self.assertIn("No longer failing, but never delivered: ", text)
            self.assertIn("FAIL escrow.resolver", text)
            self.assertEqual("FAIL escrow.paused" in text, between[2] == other)
            self.assertEqual("FAIL admin account missing" in text, between[1] == "gone")

    def test_a_missing_account_names_what_failed_before_and_was_never_delivered(self):
        text = self.days((False, "up", failing("escrow.resolver")), (True, "gone", PASS))
        self.assertTrue(text.startswith("URGENT"))
        self.assertIn("Failed before that, never delivered: FAIL escrow.resolver.", text)

    def test_an_account_that_vanishes_while_the_verifier_runs_is_named_later(self):
        for vanish in (PASS.replace("19/19", "18/19") + "; exit 1", "exit 1"):
            text = self.days((False, "up", f'echo gone >"$FAKE/net"; {vanish}'), (True, "up", failing("escrow.paused")))
            self.assertIn("No longer failing, but never delivered: FAIL admin account missing.", text)
            self.assertIn("FAIL escrow.paused got", text)

    def test_a_vanished_account_does_not_hide_behind_an_older_finding(self):
        text = self.days((False, "up", failing("escrow.resolver")), (False, "up", f'echo gone >"$FAKE/net"; {REFUSE}'), (True, "up", failing("escrow.paused")))
        self.assertIn("FAIL admin account missing", text)
        self.assertIn("FAIL escrow.resolver", text)

    def test_a_name_inside_another_name_is_still_named(self):
        text = self.days((False, "up", failing("staking.admin != resolver")), (True, "up", failing("staking.admin")))
        self.assertIn("never delivered: FAIL staking.admin != resolver.", text)

    def test_a_long_state_file_does_not_push_the_failing_line_out(self):
        (self.state / "owed").write_text("FAIL " + "x" * 5000 + "\n")
        for net, name in (("up", "FAIL escrow.paused got"), ("gone", "pause the platform")):
            (self.state / "owed").write_text("FAIL " + "x" * 5000 + "\n")
            self.assertIn(name.lower(), self.days((True, net, failing("escrow.paused"))).lower())

    def test_a_number_in_a_state_file_is_never_run(self):
        canary = self.tmp / "canary"
        for name in ("last", "alerted"):
            for text in ("limits[$(touch${IFS}$CANARY)0]", "limits[$(touch${IFS}$CANARY)0] 2026 ok", "-1", "08 2026 ok", "9" * 40):
                (self.state / name).write_text(text + "\n")
                for net in ("up", "down"):
                    self.net(net)
                    self.run_check(CANARY=str(canary))
                    (self.state / name).write_text(text + "\n")
                    self.go("watch", CANARY=str(canary))
                    self.assertNotIn("value too great", self.log)
                self.assertFalse(canary.exists(), text)

    def test_a_delivered_finding_is_not_named_again_if_the_folder_became_read_only(self):
        self.days((False, "up", failing("escrow.resolver")), (False, "up", failing("escrow.paused")))
        self.state.chmod(0o500)
        self.addCleanup(self.state.chmod, 0o700)
        self.channel(True)
        self.go("watch")
        self.state.chmod(0o700)
        self.assertNotIn("escrow.resolver", self.days((True, "up", failing("escrow.paused"))))

    def test_all_19_names_fit_in_every_message(self):
        for steps in (((True, "up", failing(*ROWS)),), ((False, "up", failing(*ROWS)), (True, "up", failing(ROWS[0]))), ((False, "up", failing(*ROWS[1:])), (True, "up", failing(ROWS[0]))),
                      ((False, "up", failing(*ROWS)), (False, "up", failing(ROWS[0])), (True, "up", PASS)), ((False, "up", failing(*ROWS)), (True, "gone", PASS))):
            text = self.days(*steps)
            self.assertEqual([row for row in ROWS if f"FAIL {row}" not in text], [])
            self.assertLessEqual(len(text), 1900)

    def test_an_undelivered_finding_survives_every_later_message_and_stays_short(self):
        self.channel(False)
        self.verify(f'echo "FAIL escrow.early_release_providers got {["G" * 56] * 20} want []"; {FAIL}')
        self.run_check()
        long = f'echo "REFUSED: {"x" * 3000}" >&2; exit 1'
        for text in (PASS, long) * 3:
            self.verify(text)
            self.run_check()
        self.channel(True)
        for text, word in ((REFUSE, "no verdict"), (PASS, "passes again")):
            self.verify(text)
            self.run_check()
            self.assertIn(word, self.alerts()[-1])
            if text == REFUSE:
                self.assertIn("FAIL admin signers", self.alerts()[-1])
                self.assertEqual(self.alerts()[-1].count("NEVER DELIVERED"), 1)
                self.assertLessEqual(len(self.alerts()[-1]), 1950)

    def test_an_alarm_put_back_in_a_read_only_folder_is_not_replaced_later(self):
        self.channel(False)
        self.undelivered_all_clear()
        self.state.chmod(0o500)
        self.addCleanup(self.state.chmod, 0o700)
        self.assertEqual(self.run_check(), 5)
        self.state.chmod(0o700)
        self.verify(REFUSE)
        self.assertEqual(self.run_check(), 5)
        self.channel(True)
        self.go("watch")
        self.assertIn("FAIL admin signers", self.alerts()[0])

    def test_an_undelivered_alarm_stays_if_the_all_clear_cannot_be_kept(self):
        self.channel(False)
        self.verify(FAIL)
        self.run_check()
        (self.state / "pending.new").symlink_to("/dev/full")
        self.verify(PASS)
        self.assertEqual(self.run_check(), 5)
        self.verify(REFUSE)
        self.assertEqual(self.run_check(), 5)
        self.channel(True)
        self.go("watch")
        self.assertIn("FAIL admin signers", self.alerts()[0])

    def test_a_good_run_replaces_an_undelivered_alarm_with_the_all_clear(self):
        self.channel(False)
        self.verify(FAIL)
        self.run_check()
        self.channel(True)
        self.verify(PASS)
        self.assertEqual(self.run_check(), 0)
        self.go("watch")
        self.assertEqual(["passes again" in a for a in self.alerts()], [True])
        self.assertIn("changed", self.alerts()[0])
        self.assertIn("FAIL admin signers and thresholds got X want Y", self.alerts()[0])

    def test_an_undelivered_all_clear_is_told_once(self):
        self.verify(FAIL)
        self.run_check()
        self.channel(False)
        self.verify(PASS)
        self.run_check()
        self.channel(True)
        self.go("watch")
        self.run_check()
        self.assertEqual(["passes again" in a for a in self.alerts()], [False, True])

    def test_a_run_without_an_answer_still_delivers_an_older_alarm(self):
        self.channel(False)
        self.verify(FAIL)
        self.run_check()
        self.channel(True)
        self.net("down")
        self.assertEqual(self.run_check(), 3)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("FAIL admin signers", self.alerts()[0])

    def test_silence_never_replaces_an_undelivered_finding(self):
        for silence in (lambda: self.run_check(), lambda: self.go("watch")):
            self.net("gone")
            self.channel(False)
            self.run_check()
            self.net("down")
            self.later(2 * DAY + 60)
            self.assertEqual(silence(), 5)
            self.channel(True)
            silence()
            self.assertTrue(self.alerts()[-1].startswith("URGENT"), self.alerts())

    def test_silence_replaces_an_undelivered_all_clear(self):
        for silence in (lambda: self.run_check(), lambda: self.go("watch")):
            self.channel(True)
            self.net("up")
            self.verify(FAIL)
            self.run_check()
            self.channel(False)
            self.verify(PASS)
            self.run_check()
            self.net("down")
            self.later(2 * DAY + 60)
            self.channel(True)
            silence()
            self.assertIn("NOT an all-clear", self.alerts()[-1])
            self.assertEqual(sum("passes again" in a for a in self.alerts()), 0)

    def test_a_run_killed_while_it_sends_is_told_by_the_watch(self):
        (self.tmp / "alert-killed").touch()
        self.net("gone")
        self.assertEqual(self.run_check(), -9)
        self.assertEqual(self.alerts(), [])
        self.assertEqual(self.go("watch"), 0)
        self.assertEqual(len(self.alerts()), 1)
        self.assertTrue(self.alerts()[0].startswith("URGENT"))
        self.net("up")
        self.run_check()
        self.assertIn("passes again", self.alerts()[1])

    def test_the_prefix_marks_a_test_alert(self):
        self.verify(FAIL)
        self.run_check(ALERT_PREFIX="TEST ")
        self.assertTrue(self.alerts()[0].startswith("TEST "))

    def test_a_planted_curlrc_in_home_is_ignored(self):
        (self.tmp / "bin/curl").unlink()
        (self.state / ".curlrc").write_text(f'trace-ascii = "{self.tmp}/curlrc-was-read"\n')
        self.assertEqual(self.run_check(https_proxy="http://127.0.0.1:9", HTTPS_PROXY="http://127.0.0.1:9"), 3, self.log)
        self.assertIn("Horizon code 000", self.log)
        self.assertFalse((self.tmp / "curlrc-was-read").exists())

    def test_every_curl_call_ignores_the_config_files(self):
        self.verify(REFUSE)
        self.run_check()
        calls = self.lines("curl-args")
        self.assertEqual(len([c for c in calls if "horizon" in c]), 6)
        self.assertEqual(len([c for c in calls if "soroban" in c]), 3)
        self.assertEqual([c for c in calls if not c.startswith("-q ")], [])

    def test_watch_is_silent_before_two_days(self):
        self.run_check()
        self.later(2 * DAY - 60)
        self.assertEqual(self.go("watch"), 0)
        self.assertEqual(self.alerts(), [])

    def test_watch_warns_after_two_days_and_repeats_daily(self):
        self.run_check()
        self.later(2 * DAY + 60)
        for look in range(12):
            self.assertEqual(self.go("watch"), 6)
            self.later(6 * HOUR)
        self.assertEqual(len(self.alerts()), 3)
        self.assertIn("no result for two days", self.alerts()[0])

    def test_watch_warns_when_there_is_no_usable_record(self):
        self.assertEqual(self.go("watch"), 6)
        for spoil in (lambda: (self.state / "last").write_text(""), lambda: self.later(-DAY)):
            self.run_check()
            spoil()
            self.assertEqual(self.go("watch"), 6)

    def test_watch_warns_when_the_record_of_the_last_alarm_is_in_the_future(self):
        (self.state / "alerted").write_text(f"{int(time.time()) + DAY}\n")
        self.go("watch")
        self.assertEqual(len(self.alerts()), 1)

    def test_watch_retries_an_undelivered_warning(self):
        self.channel(False)
        self.assertEqual(self.go("watch"), 5)
        self.channel(True)
        self.assertEqual(self.go("watch"), 6)
        self.assertEqual(len(self.alerts()), 1)

    def test_a_run_without_an_answer_does_not_count_as_a_result(self):
        self.run_check()
        self.net("down")
        self.later(DAY)
        self.run_check()
        self.assertEqual(self.alerts(), [])
        self.later(DAY + 60)
        self.assertEqual(self.go("watch"), 6)
        self.assertEqual(len(self.alerts()), 1)

    def test_wrong_usage_or_setup_has_its_own_exit_code(self):
        for args in ((), ("run",), ("run", "x"), ("watch", "x"), ("other",), ("run", str(self.config), "deploy"), ("run", str(self.config), "")):
            self.assertEqual(self.go(*args), 64, args)
        self.assertEqual(self.lines("verified"), [])
        self.assertEqual(self.run_check(ALERT_CMD=""), 64)
        self.assertIn("ALERT_CMD", self.log)


def random_address():
    raw = bytes([6 << 3]) + random.randbytes(32)
    crc = 0
    for byte in raw:
        crc ^= byte << 8
        for _ in range(8):
            crc = (crc << 1 ^ 0x1021 if crc & 0x8000 else crc << 1) & 0xFFFF
    return base64.b32encode(raw + crc.to_bytes(2, "little")).decode()


PRINTER = re.search(r"<<'PY'\n(.*?)\nPY\n", (VARIAL / "verify.sh").read_text(), re.S).group(1)
PASSWD_HOME = subprocess.run(["getent", "passwd", str(os.getuid())], capture_output=True, text=True).stdout.split(":")[5]
STELLAR = pathlib.Path(PASSWD_HOME, ".cargo/bin/stellar")


def git(root, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false",
                    "-c", "init.defaultBranch=main", "-C", str(root), *args], check=True, capture_output=True)


class RealVerifier(Fakes):
    def setUp(self):
        super().setUp()
        self.keys = {name: random_address() for name in ("ADMIN", "ADMIN_BACKUP", "ADMIN_BACKUP_2", "RESOLVER", "ATTESTOR", "PLATFORM_WALLET")}
        self.config.write_text("".join(f"{k}={v}\n" for k, v in self.keys.items() if k != "PLATFORM_WALLET")
                               + f"ESCROW_SALT={'1' * 64}\nSTAKING_SALT={'2' * 64}\nRELEASE_TAG=not-this-tag\n")

    def printed(self, mode="real", resolver=None):
        k, work = self.keys, self.tmp / "printer"
        work.mkdir(exist_ok=True)
        token, escrow = "C" + "A" * 55, "C" + "B" * 55
        files = {
            "lolipay_escrow": {"admin": k["ADMIN"], "resolver": resolver or k["RESOLVER"], "usdc_token": token, "fiat_attestor": k["ATTESTOR"],
                               "default_platform_wallet": k["PLATFORM_WALLET"], "default_platform_fee_bps": 30, "dispute_window": 86400, "paused": False,
                               "early_release_providers": []},
            "lolipay_staking": {"admin": k["ADMIN"], "resolver": k["RESOLVER"], "usdc_token": token, "escrow_contract": escrow, "min_stake": "100000000",
                                "cooldown_secs": 432000, "paused": False},
            "ADMIN": {"signers": [{"key": k[n], "weight": w} for n, w in (("ADMIN", 1), ("ADMIN_BACKUP", 2), ("ADMIN_BACKUP_2", 2))],
                      "thresholds": {"low_threshold": 2, "med_threshold": 2, "high_threshold": 2}},
            "ADMIN.rpc": {"entries": [{"val": {"account": {"account_id": k["ADMIN"], "thresholds": "01020202",
                                                           "signers": [{"key": k["ADMIN_BACKUP"], "weight": 2}, {"key": k["ADMIN_BACKUP_2"], "weight": 2}]}}}]},
            "RESOLVER": {"signers": [{"key": k["RESOLVER"], "weight": 1}], "thresholds": {"low_threshold": 1, "med_threshold": 1, "high_threshold": 2}},
            "RESOLVER.rpc": {"entries": [{"val": {"account": {"account_id": k["RESOLVER"], "thresholds": "01010102", "signers": []}}}]},
        }
        for name, value in files.items():
            (work / f"{name}.json").write_text(json.dumps(value))
        done = subprocess.run([sys.executable, "-I", "-", str(work), token, escrow, k["ADMIN"], k["RESOLVER"], k["ATTESTOR"], k["PLATFORM_WALLET"], "30", "86400",
                               "100000000", "432000", k["ADMIN_BACKUP"], k["ADMIN_BACKUP_2"], "final", mode], input=PRINTER, capture_output=True, text=True)
        self.assertEqual(done.stderr, "")
        return done.stdout, done.returncode

    def replay(self, out, code, prefix=""):
        (self.tmp / "printed").write_text(prefix + out)
        self.verify(f'cat "$FAKE/printed"; exit {code}')

    def kit(self, tags=1, hashes=True, message="release"):
        root = self.tmp / "clone"
        varial = root / "ops/deploy-varial"
        varial.mkdir(parents=True)
        for name in ("verify.sh", ".gitignore"):
            shutil.copy2(VARIAL / name, varial / name)
        git(root, "init", "-q")
        git(root, "add", "-A")
        git(root, "commit", "-qm", "kit")
        for n in range(tags):
            git(root, "tag", "-a", f"t882-{n}", "-m", message)
        if hashes:
            (varial / "out").mkdir()
            (varial / "out/WASM.sha256").write_text(f"{'0' * 64}  lolipay_escrow.wasm\n")
        script(root / "ops/admin-check/check.sh", (HERE / "check.sh").read_text())
        return root

    def fake_home(self):
        home = self.tmp / "home"
        script(home / ".cargo/bin/stellar", f'#!/usr/bin/env bash\ntouch "{self.tmp}/home-stellar-ran"\nexit 1\n')
        script(self.tmp / "bin/getent", f'#!/usr/bin/env bash\necho "x:x:{os.getuid()}:{os.getgid()}::{home}:/bin/sh"\n')
        return home

    def run_in(self, root, **env):
        base = {"PATH": f"{self.tmp}/bin:{os.environ['PATH']}", "HOME": str(self.state), "STATE_DIRECTORY": str(self.state), **self.env, **env}
        done = subprocess.run([root / "ops/admin-check/check.sh", "run", str(self.config), "final"], env=base, capture_output=True, text=True, timeout=600)
        self.log = done.stdout + done.stderr
        return done.returncode

    def test_break_1_the_real_last_line_passes_and_nothing_else_does(self):
        out, code = self.printed()
        self.assertEqual((out.splitlines()[-1], code), ("mode real: 19/19 match", 0))
        self.replay(out, code)
        self.assertEqual(self.run_check(), 0, self.log)
        self.assertIn("OK mode real: 19/19 match, admin ", self.log)
        self.replay(*self.printed(mode="REHEARSAL"))
        self.assertEqual(self.run_check(), 2, self.log)
        self.replay(*self.printed(resolver=random_address()))
        self.assertEqual(self.run_check(), 1, self.log)
        self.assertIn("DIFFERENT (final) FAIL escrow.resolver FAIL escrow.resolver got ", self.log)

    def test_the_fakes_end_like_the_real_verifier(self):
        out, _ = self.printed()
        script(self.tmp / "fake", f"#!/usr/bin/env bash\nmode=real\n{PASS}\n")
        self.assertEqual(subprocess.run([self.tmp / "fake"], capture_output=True, text=True).stdout.splitlines()[-1], out.splitlines()[-1])

    def test_break_2_the_copied_files_of_the_install_guide_never_pass(self):
        self.fake_home()
        script(self.tmp / "deploy-varial/verify.sh", (VARIAL / "verify.sh").read_text())
        (self.tmp / "deploy-varial/out").mkdir()
        (self.tmp / "deploy-varial/out/WASM.sha256").write_text(f"{'0' * 64}  lolipay_escrow.wasm\n")
        self.assertEqual(self.run_check(), 2, self.log)
        self.assertIn("REFUSED: git cannot list the files that are not in the commit", self.log)
        self.assertEqual(len(self.alerts()), 1)

    def test_break_3_only_the_stellar_in_the_passwd_home_is_run(self):
        self.fake_home()
        root = self.kit(message=f"{'0' * 64}  lolipay_escrow.wasm")
        script(self.tmp / "bin/stellar", '#!/usr/bin/env bash\ntouch "$FAKE/path-stellar-ran"\n')
        self.config.write_text(self.config.read_text().replace("RELEASE_TAG=not-this-tag", "RELEASE_TAG=t882-0"))
        self.assertEqual(self.run_in(root), 2, self.log)
        self.assertIn("tag: t882-0 ", self.log)
        self.assertTrue((self.tmp / "home-stellar-ran").exists(), self.log)
        self.assertFalse((self.tmp / "path-stellar-ran").exists())

    def test_break_4_a_rehearsal_switch_in_the_environment_gives_no_verdict_and_keeps_the_alarm(self):
        last = "1 1970-01-01T00:00:01Z changed\n"
        for value in ("1", ""):
            (self.state / "alerted").write_text("1\n")
            (self.state / "pending").write_text("old alarm\n")
            (self.state / "last").write_text(last)
            self.assertEqual(self.run_check(REHEARSAL=value), 2, self.log)
            self.assertIn("NO VERDICT (final) REHEARSAL is set in the environment", self.log)
            self.assertTrue((self.state / "alerted").exists())
            self.assertEqual((self.state / "last").read_text(), last)
        self.assertEqual(self.alerts(), ["old alarm", "old alarm"])
        self.assertEqual(self.run_check(REHEARSAL="1"), 2, self.log)
        self.assertEqual(len(self.alerts()), 3)
        self.assertIn("NOT an all-clear", self.alerts()[2])
        self.assertIn("REHEARSAL is set in the environment", self.alerts()[2])
        self.assertTrue((self.state / "alerted").exists())
        self.assertEqual((self.state / "last").read_text(), last)
        self.assertEqual((self.lines("verified"), self.lines("curl-args")), ([], []))

    def test_break_5_the_verifier_gets_the_home_of_the_passwd_entry(self):
        self.assertEqual(self.run_check(), 0, self.log)
        self.assertEqual(self.lines("homes"), [PASSWD_HOME])
        script(self.tmp / "bin/getent", "#!/usr/bin/env bash\nexit 2\n")
        self.assertEqual(self.run_check(), 2, self.log)
        self.assertIn("no home folder for user", self.log)

    @unittest.skipUnless(STELLAR.is_file(), f"needs {STELLAR}")
    def test_break_5b_the_stellar_in_the_real_passwd_home_is_found(self):
        self.assertEqual(self.run_in(self.kit()), 2, self.log)
        self.assertNotIn("there is no stellar", self.log)
        self.assertIn("REFUSED: the release tag on HEAD is t882-0, but RELEASE_TAG in the config is not-this-tag", self.log)

    @unittest.skipUnless(STELLAR.is_file(), f"needs {STELLAR}")
    def test_break_6_the_tag_line_before_the_rows_changes_nothing(self):
        self.run_in(self.kit())
        prefix = re.search(r"verify\.sh exit 1: .*? (tag: t882-0 [0-9a-f]{40})\n", self.log)
        self.assertIsNotNone(prefix, self.log)
        for resolver, code in ((None, 0), (random_address(), 1)):
            self.replay(*self.printed(resolver=resolver), prefix=f"mode: real\n{prefix.group(1)}\n")
            self.assertEqual(self.run_check(), code, self.log)
        self.assertIn("DIFFERENT (final) FAIL escrow.resolver FAIL escrow.resolver got ", self.log)

    def test_break_7_the_kit_needs_env_C_and_this_host_has_it(self):
        self.assertIn('clean=(env -i -C "$work"', (VARIAL / "verify.sh").read_text())
        self.assertEqual(subprocess.run(["/usr/bin/env", "-i", "-C", "/", "/bin/true"]).returncode, 0)

    @unittest.skipUnless(STELLAR.is_file(), f"needs {STELLAR}")
    def test_break_8_only_a_clone_with_one_annotated_tag_gets_past_the_tag(self):
        for tags, refusal in ((0, "REFUSED: HEAD has no annotated tag"), (2, "REFUSED: 2 annotated tags point at HEAD"),
                              (1, "REFUSED: the release tag on HEAD is t882-0")):
            shutil.rmtree(self.tmp / "clone", ignore_errors=True)
            self.assertEqual(self.run_in(self.kit(tags)), 2, self.log)
            self.assertIn(refusal, self.log)


@unittest.skipUnless(LIVE, "needs testnet: add --live")
class Testnet(Case):
    def setUp(self):
        super().setUp()
        self.config.write_text(f"ADMIN={random_address()}\n")
        script(self.tmp / "alert", ALERT)
        script(self.tmp / "bin/sleep", SLEEP)
        self.env = {"FAKE": str(self.tmp), "ALERT_CMD": str(self.tmp / "alert"), "ALERT_PREFIX": "TEST ",
                    "PATH": f"{self.tmp}/bin:{os.environ['PATH']}"}

    @property
    def got(self):
        path = self.tmp / "alerts"
        return path.read_text().split("\0")[:-1] if path.exists() else []

    def show(self):
        print(f"\n--- {self.id()}\n{self.log}" + "".join(f"RECORDED, NOT SENT: {text}\n" for text in self.got))

    def test_3_nonexistent_account_is_urgent(self):
        address = random_address()
        self.config.write_text(re.sub(r"(?m)^ADMIN=.*$", f"ADMIN={address}", self.config.read_text()))
        code = self.go("run", str(self.config), "final")
        self.show()
        self.assertEqual((code, len(self.got)), (4, 1))
        self.assertIn(address, self.got[0])

    def test_4_no_network_is_silent_once_then_alerts(self):
        dead = {"https_proxy": "http://127.0.0.1:9", "HTTPS_PROXY": "http://127.0.0.1:9"}
        last = self.state / "last"
        for hours, alerts in ((24, 0), (48, 1)):
            last.write_text(f"{int(time.time()) - hours * HOUR} earlier ok\n")
            code = self.go("run", str(self.config), "no-device", **dead)
            self.show()
            self.assertEqual((code, len(self.got)), (3, alerts))


if __name__ == "__main__":
    unittest.main(argv=[a for a in sys.argv if a != "--live"])
