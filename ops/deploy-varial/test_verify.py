import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))

CLEAN = [
    "ADMIN=GADMINONE",
    "ADMIN_BACKUP=GBACKUPONE",
    "ADMIN_BACKUP_2=GBACKUPTWO",
    "RESOLVER=GRESOLVER",
    "ATTESTOR=GATTESTOR",
    "ESCROW_SALT=11",
    "STAKING_SALT=22",
    "RELEASE_TAG=v1",
]


class LoadConfig(unittest.TestCase):
    script_name = "verify.sh"
    args = ["final"]

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        kit = os.path.join(self.tmp, "repo", "ops", "deploy-varial")
        os.makedirs(kit)
        self.script = shutil.copy2(os.path.join(HERE, self.script_name), kit)
        self.home = os.path.join(self.tmp, "home")
        os.makedirs(os.path.join(self.home, ".cargo", "bin"))
        stub = os.path.join(self.home, ".cargo", "bin", "stellar")
        with open(stub, "w") as f:
            f.write("#!/bin/sh\nexit 99\n")
        os.chmod(stub, 0o755)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_with(self, lines, locale=None):
        config = os.path.join(self.tmp, "config.env")
        with open(config, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        return subprocess.run(
            [self.script, config, *self.args],
            env={"HOME": self.home, **({"LC_ALL": locale} if locale else {})},
            capture_output=True,
            text=True,
            timeout=30,
        )

    def test_a_clean_config_loads(self):
        r = self.run_with(CLEAN)
        self.assertIn("mode: real", r.stdout)
        self.assertIn("run build.sh on the tagged commit first", r.stderr)

    def assert_refused_twice(self, lines, name, number):
        r = self.run_with(lines)
        self.assertEqual(r.returncode, 1)
        self.assertNotIn("mode:", r.stdout)
        self.assertIn(f"REFUSED: config line {number} names {name} a second time", r.stderr)

    def test_a_key_named_twice_with_the_same_value_is_refused(self):
        self.assert_refused_twice(CLEAN + ["RESOLVER=GRESOLVER"], "RESOLVER", 9)

    def test_a_later_line_cannot_replace_an_earlier_value(self):
        self.assert_refused_twice(CLEAN + ["ADMIN=GOTHERADMIN"], "ADMIN", 9)

    def test_a_second_empty_line_for_a_key_is_refused(self):
        self.assert_refused_twice(CLEAN[:2] + ["ADMIN="] + CLEAN[2:], "ADMIN", 3)

    def test_a_fixed_value_named_twice_is_refused(self):
        self.assert_refused_twice(CLEAN + ["PLATFORM_FEE_BPS=30", "PLATFORM_FEE_BPS=30"], "PLATFORM_FEE_BPS", 10)

    def test_an_empty_line_then_a_value_is_refused(self):
        self.assert_refused_twice(["ADMIN="] + CLEAN, "ADMIN", 2)

    def wide_locale(self):
        try:
            names = subprocess.run(["locale", "-a"], capture_output=True, text=True).stdout.split()
        except FileNotFoundError:
            self.fail("there is no locale program, so no UTF-8 locale can be found for this test")
        for name in names:
            if "utf8" in name.lower().replace("-", ""):
                probe = subprocess.run(["/bin/bash", "-c", '[[ $1 =~ ^[A-Z]$ ]]', "bash", "\u00c9"], env={"LC_ALL": name})
                if probe.returncode == 0:
                    return name
        self.fail("no UTF-8 locale in locale -a lets bash match \u00c9 with [A-Z], so this test would prove nothing. Install en_US.UTF-8")

    def test_a_letter_outside_ascii_is_refused_in_a_utf8_locale(self):
        r = self.run_with(CLEAN[:1] + ["ADMIN_BACKUP=G\u00c9"] + CLEAN[2:], locale=self.wide_locale())
        self.assertIn("REFUSED: config line 2 is not an allowed NAME=value", r.stderr)


class PrepareLoadConfig(LoadConfig):
    script_name = "prepare.sh"
    args = ["check", "stop-here"]
    stop = "REFUSED: check got the wrong number of arguments"

    def test_a_clean_config_loads(self):
        r = self.run_with(CLEAN)
        self.assertIn(self.stop, r.stderr)

    def assert_refused_twice(self, lines, name, number):
        r = self.run_with(lines)
        self.assertEqual(r.returncode, 1)
        self.assertNotIn(self.stop, r.stderr)
        self.assertIn(f"REFUSED: config line {number} names {name} a second time", r.stderr)


class WhoSignedReadKeys(unittest.TestCase):
    def setUp(self):
        sys.dont_write_bytecode = True
        spec = importlib.util.spec_from_file_location("who_signed", os.path.join(HERE, "who-signed.py"))
        self.who = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.who)
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def refusal(self, lines):
        config = os.path.join(self.tmp, "config.env")
        with open(config, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        with self.assertRaises(SystemExit) as stopped:
            self.who.read_keys(config)
        return str(stopped.exception.code)

    def test_a_clean_config_reaches_the_address_check(self):
        self.assertEqual(self.refusal(CLEAN), "REFUSED: ADMIN in the config is not a public address")

    def test_a_key_named_twice_is_refused(self):
        self.assertEqual(self.refusal(CLEAN + ["ADMIN=GOTHERADMIN"]), "REFUSED: config line 9 names ADMIN a second time")

    def test_an_empty_line_then_a_value_is_refused(self):
        self.assertEqual(self.refusal(["ADMIN="] + CLEAN), "REFUSED: config line 2 names ADMIN a second time")

    def test_a_value_then_an_empty_line_is_refused(self):
        self.assertEqual(self.refusal(CLEAN[:2] + ["ADMIN="] + CLEAN[2:]), "REFUSED: config line 3 names ADMIN a second time")

    def test_the_line_check_is_the_one_the_shell_scripts_use(self):
        shape = re.search(r'\[\[ "\$line" =~ (\S+) && "\$allowed"', open(os.path.join(HERE, "prepare.sh")).read()).group(1)
        for script in ("verify.sh", "prepare.sh", "who-signed.py"):
            self.assertIn(shape, open(os.path.join(HERE, script)).read(), script)

    def assert_not_allowed(self, lines, number):
        self.assertEqual(self.refusal(lines), f"REFUSED: config line {number} is not an allowed NAME=value")

    def test_a_nul_byte_in_a_name_is_refused(self):
        self.assert_not_allowed(CLEAN[:2] + ["ADMIN_BACKUP_2\0=GBACKUPTWO"] + CLEAN[3:], 3)

    def test_a_space_before_the_equals_sign_is_refused(self):
        self.assert_not_allowed(CLEAN + ["ADMIN =GOTHERADMIN"], 9)

    def test_a_byte_order_mark_on_the_first_line_is_refused(self):
        self.assert_not_allowed(["\ufeff" + CLEAN[0]] + CLEAN[1:], 1)

    def test_a_line_without_an_equals_sign_is_refused(self):
        self.assert_not_allowed(CLEAN + ["ADMIN"], 9)

    def test_a_form_feed_does_not_split_one_line_into_two(self):
        self.assert_not_allowed(CLEAN[:3] + ["RESOLVER=GRESOLVER\x0cATTESTOR=GATTESTOR"] + CLEAN[5:], 4)

    def test_a_carriage_return_does_not_split_one_line_into_two(self):
        self.assert_not_allowed(CLEAN[:3] + ["RESOLVER=GRESOLVER\rATTESTOR=GATTESTOR"] + CLEAN[5:], 4)

    def test_a_file_with_crlf_line_ends_is_refused(self):
        self.assert_not_allowed([line + "\r" for line in CLEAN], 1)

    def test_a_file_that_is_not_utf8_is_refused(self):
        config = os.path.join(self.tmp, "config.env")
        with open(config, "wb") as f:
            f.write(b"ADMIN=G\xe9\n")
        with self.assertRaises(SystemExit) as stopped:
            self.who.read_keys(config)
        self.assertEqual(str(stopped.exception.code), "REFUSED: cannot read the config file")


if __name__ == "__main__":
    unittest.main()
