import importlib.util
import os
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

    @unittest.skipUnless("en_US.utf8" in subprocess.run(["locale", "-a"], capture_output=True, text=True).stdout, "needs the en_US.UTF-8 locale")
    def test_a_letter_outside_ascii_is_refused_in_a_utf8_locale(self):
        r = self.run_with(CLEAN[:1] + ["ADMIN_BACKUP=G\u00c9"] + CLEAN[2:], locale="en_US.UTF-8")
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
        with open(config, "w") as f:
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


if __name__ == "__main__":
    unittest.main()
