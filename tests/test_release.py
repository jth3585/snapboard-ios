"""Local release guard tests. Never start Xcode, use credentials, or contact Apple."""
from contextlib import redirect_stdout
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import io
from pathlib import Path
import os
import sys
import subprocess
import secrets
import tempfile
import plistlib
import unittest
import uuid
from unittest.mock import patch
import importlib.util

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = load("testflight")
archive = load("verify-archive")
bundle = "com.example.ios"
version = "1.0.5"
build = "42"
target = {"CFBundleIdentifier": bundle, "CFBundleVersion": build, "CFBundleShortVersionString": version,
          "ApplicationPath": "Applications/App.app"}


class Tests(unittest.TestCase):
    def test_owner_dispatch_only(self):
        env = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
               "GITHUB_RUN_ATTEMPT": "1", "CONFIRM_INTERNAL": "TESTFLIGHT",
               "GITHUB_REPOSITORY_OWNER": "owner", "GITHUB_ACTOR": "owner", "GITHUB_TRIGGERING_ACTOR": "owner"}
        release.release_guard(env)
        for key in env:
            with self.subTest(key=key), self.assertRaises(SystemExit):
                release.release_guard(dict(env, **{key: "different"}))

    def test_preflight_never_uploads(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "ARCHIVE", Path(tmp)), \
                patch.object(release, "verify_xcode"), patch.object(release, "signing_inputs") as sign, \
                patch.dict(os.environ, {"IOS_BUILD_NUMBER": build, "IOS_BUNDLE_ID": bundle,
                                        "IOS_VERSION": version}, clear=True), \
                patch.object(sys, "argv", ["testflight.py"]), redirect_stdout(io.StringIO()):
            (Path(tmp) / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": target}))
            release.main()
            sign.assert_not_called()

    def test_app_must_match(self):
        release.validate_target(target, bundle, version, build)
        for key in target:
            with self.subTest(key=key), self.assertRaises(SystemExit):
                release.validate_target(dict(target, **{key: "other"}), bundle, version, build)

    def test_missing_secrets(self):
        with self.assertRaises(SystemExit):
            release.parse_credentials({})

    def test_export_does_not_infer_role_from_numbers_or_permissions(self):
        for line in ("[time 12:07:59.403] /tmp/401/Export.xcdistributionlogs",
                     "error: exportArchive unknown error in project 440312",
                     "permissions file in /tmp/permissions"):
            with self.subTest(line=line):
                self.assertIn("[UNCLASSIFIED]", release.export_failure(line))
        for line in ('HTTP/2 403', 'statusCode: 403', '{"status":"403"}', 'Forbidden'):
            with self.subTest(line=line):
                result = release.export_failure(line)
                self.assertIn("[ACCESS_DENIED]", result)
                self.assertNotIn("[CLOUD_SIGNING_ACCESS]", result)

    def test_export_identifies_separate_xcode_signals(self):
        for line, code in (
            ("You haven't been given access to cloud-managed distribution certificates.", "CLOUD_SIGNING_ACCESS"),
            ("HTTP/1.1 401", "AUTHENTICATION"),
            ("PLA Update available", "AGREEMENT"),
            ("No Account for Team 'placeholder'", "TEAM"),
            ("No profiles for 'example' were found", "PROFILE"),
            ('No signing certificate "iOS Distribution" found', "CERTIFICATE"),
            ("No suitable application records were found", "APP_RECORD"),
            ("Redundant Binary Upload", "VERSION"),
            ("open /tmp/example: Permission denied", "FILESYSTEM"),
        ):
            with self.subTest(code=code):
                result = release.export_failure("error: exportArchive " + line)
                self.assertIn("[" + code + "]", result)
                self.assertEqual(result.count("["), 1)

    def test_export_only_emits_fixed_hints_and_keeps_multiple_errors(self):
        output = ("error: exportArchive Cloud signing permission error\n"
                  "error: exportArchive No profiles for 'private-bundle' were found\n"
                  "::warning::private-text\nowner@example.invalid\n/tmp/secret-data\n")
        self.assertEqual(release.export_failure(output),
                         "Apple export failed. [CLOUD_SIGNING_ACCESS] Xcode reports a cloud signing access error. "
                         "[PROFILE] Check the distribution profile for this bundle.")

    def test_manual_credentials_required_before_export(self):
        keys = release.SIGNING_KEYS
        env = dict(zip(keys, [base64.b64encode(b"example").decode(), " with spaces ", "YWJj"]))
        self.assertEqual(release.parse_assets(env), (b"example", " with spaces ", b"abc"))
        for key in keys:
            with self.subTest(key=key), self.assertRaises(SystemExit):
                release.parse_assets(dict(env, **{key: ""}))
        for key in (keys[0], keys[2]):
            with self.assertRaises(SystemExit):
                release.parse_assets(dict(env, **{key: "bad encoding!"}))

    def test_workflow_limits_apple_secrets_to_upload_step(self):
        workflow = (ROOT / ".github/workflows/testflight.yml").read_text()
        before, final = workflow.split("      - name: Sign and upload to internal TestFlight")
        self.assertNotIn("secrets.", before)
        self.assertIn("environment: testflight", before)
        self.assertIn("github.ref == 'refs/heads/main'", before)
        self.assertIn("github.actor == github.repository_owner", before)
        self.assertIn("workflow_dispatch:", before)
        self.assertNotIn("push:", before)
        self.assertNotIn("pull_request", before)
        self.assertNotIn("      - name:", final)
        names = release.KEYS + release.SIGNING_KEYS
        for name in names:
            self.assertIn(name + ": ${{ secrets." + name + " }}", final)
        self.assertEqual(final.count("secrets."), len(names))
        self.assertIn("python3 -I scripts/testflight.py --upload", final)

    def test_preflight_scrubs_apple_secrets_from_subprocess_environment(self):
        names = release.KEYS + release.SIGNING_KEYS
        def check_env():
            self.assertTrue(set(names).isdisjoint(os.environ))
        env = {key: "placeholder" for key in names}
        env.update(IOS_BUILD_NUMBER=build, IOS_BUNDLE_ID=bundle, IOS_VERSION=version)
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "ARCHIVE", Path(tmp)), \
                patch.object(release, "verify_xcode", side_effect=check_env) as verify, \
                patch.dict(os.environ, env, clear=True), patch.object(sys, "argv", ["testflight.py"]), \
                redirect_stdout(io.StringIO()):
            (Path(tmp) / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": target}))
            release.main()
            verify.assert_called_once()

    def profile(self):
        return {
            "UUID": str(uuid.uuid4()).upper(),
            "ApplicationIdentifierPrefix": ["P" * 10],
            "Entitlements": {"application-identifier": "P" * 10 + "." + bundle,
                             "get-task-allow": False, "beta-reports-active": True},
            "TeamIdentifier": ["A" * 10],
            "Platform": ["iOS"],
            "ExpirationDate": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=2),
            "DeveloperCertificates": [b"mock-leaf"],
        }

    def test_profile_must_be_for_this_team_app_and_distribution_type(self):
        good = self.profile()
        for key, value in [
            ("TeamIdentifier", ["Z" * 10]), ("ApplicationIdentifierPrefix", ["X" * 10]),
            ("UUID", "../../bad"), ("ExpirationDate", datetime(2001, 1, 1)), ("Platform", ["OSX"]),
            ("DeveloperCertificates", [b"x", b"y"]), ("ProvisionsAllDevices", True),
            ("ProvisionedDevices", ["test"]), ("Entitlements", {}),
        ]:
            with self.subTest(key=key), self.assertRaises(SystemExit):
                release.profile_info(plistlib.dumps({**good, key: value}), "A" * 10, bundle)
        for key, value in [("application-identifier", "P" * 10 + ".*"), ("get-task-allow", True),
                           ("beta-reports-active", False), ("com.apple.developer.team-identifier", "B" * 10)]:
            bad = {**good, "Entitlements": {**good["Entitlements"], key: value}}
            with self.subTest(key=key), self.assertRaises(SystemExit):
                release.profile_info(plistlib.dumps(bad), "A" * 10, bundle)
        with self.assertRaises(SystemExit):
            release.profile_info(b"not a plist", "A" * 10, bundle)

    def test_manual_signing_and_cleanup(self):
        fixture = ("A" * 10, "B" * 10, "00000000-0000-0000-0000-000000000000", "placeholder")
        profile = self.profile()
        finger = hashlib.sha1(b"mock-leaf", usedforsecurity=False).hexdigest().upper()
        for case in ("failure during export", "wrong identity", "password rejected", "existing profile"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                calls = []
                home = Path(tmp) / "home"
                home.mkdir()
                def fake(reason, action, *args):
                    calls.append((action, args))
                    if action == "cms":
                        return plistlib.dumps(profile)
                    if action == "list-keychains" and "-s" not in args:
                        return b'"/original path/login.keychain-db"'
                    if action == "find-identity":
                        value = "0" * 40 if case == "wrong identity" else finger
                        return ('1) ' + value + ' "Apple Distribution: Fixture"').encode()
                    return b""
                installed = home / "Library/Developer/Xcode/UserData/Provisioning Profiles" / (
                    profile["UUID"] + ".mobileprovision")
                if case == "existing profile":
                    installed.parent.mkdir(parents=True)
                    installed.write_bytes(b"original")
                failure = SystemExit("P12 mismatch") if case == "password rejected" else None
                with patch.object(release, "import_identity", side_effect=failure), \
                        patch.object(release, "security", side_effect=fake), patch.object(Path, "home", return_value=home), \
                        self.assertRaises(RuntimeError if case == "failure during export" else SystemExit):
                    with release.signing_inputs(tmp, fixture, (b"example", "password", b"raw-profile"), bundle) as cmd:
                        self.assertEqual(case, "failure during export")
                        key = Path(cmd[cmd.index("-authenticationKeyPath") + 1])
                        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
                        self.assertNotIn(fixture[-1], cmd)
                        self.assertNotIn("-allowProvisioningUpdates", cmd)
                        self.assertEqual(installed.read_bytes(), b"raw-profile")
                        config = plistlib.loads(Path(cmd[cmd.index("-exportOptionsPlist") + 1]).read_bytes())
                        self.assertIs(config["testFlightInternalTestingOnly"], True)
                        self.assertIs(config["manageAppVersionAndBuildNumber"], False)
                        self.assertEqual(config["method"], "app-store-connect")
                        self.assertEqual(config["destination"], "upload")
                        self.assertEqual(config["signingStyle"], "manual")
                        self.assertEqual(config["signingCertificate"], finger)
                        self.assertEqual(config["provisioningProfiles"], {bundle: profile["UUID"]})
                        raise RuntimeError("simulated export failure")
                if case == "existing profile":
                    self.assertEqual(installed.read_bytes(), b"original")
                else:
                    self.assertFalse(installed.exists())
                self.assertEqual(list(Path(tmp).iterdir()), [home])
                self.assertEqual(calls[-2][0], "delete-keychain")
                self.assertEqual(calls[-1], ("list-keychains", ("-d", "user", "-s", "/original path/login.keychain-db")))

    def test_import_uses_stdin_and_reports_fixed_errors(self):
        for code, expected in [(10, "P12_FORMAT"), (11, "P12_INTEGRITY"), (12, "P12_DECODE"),
                               (13, "P12_PAIR"), (22, "KEYCHAIN_KEY"), (23, "KEYCHAIN_CERT")]:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(release, "openssl_root", return_value=Path(tmp)), \
                    patch.object(release.subprocess, "run") as run:
                run.return_value.returncode = code
                with self.assertRaises(SystemExit) as failed:
                    release.import_identity(Path(tmp), "keychain", b"p12-data", "fixture-password")
                self.assertIn("[" + expected + "]", str(failed.exception))
                self.assertNotIn("fixture-password", str(failed.exception))
                self.assertNotIn("fixture-password", str(run.call_args.args))
                self.assertEqual(run.call_args.kwargs["input"], b"fixture-password\0p12-data")
                self.assertEqual(run.call_args.kwargs["stdout"], subprocess.DEVNULL)
                self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)
                self.assertEqual(list(Path(tmp).iterdir()), [])

    @unittest.skipUnless(sys.platform == "darwin" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted",
                         "Needs a disposable GitHub-hosted Mac")
    def test_macos_import_in_temporary_keychain(self):
        # No Apple account, provisioning profile or distribution secret is involved.
        # Create an untrusted, one-day local fixture with an AES-encrypted private key.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            openssl = str(release.openssl_root() / "bin/openssl")
            password = secrets.token_hex(24)
            line = (password + "\n").encode()
            def run(*args, data=b""):
                return subprocess.run([openssl, *args], cwd=root, input=data, check=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30).stdout
            run("req", "-newkey", "rsa:2048", "-x509", "-days", "1", "-subj", "/CN=CI Import Test",
                "-keyout", "encrypted.pem", "-passout", "stdin", "-out", "test.crt", data=line)
            der = run("x509", "-in", "test.crt", "-outform", "DER")
            p12 = run("pkcs12", "-export", "-in", "test.crt", "-inkey", "encrypted.pem",
                      "-passin", "stdin", "-passout", "stdin", "-keypbe", "AES-256-CBC", "-iter", "100000",
                      data=line + line)
            digest = hashlib.sha1(der, usedforsecurity=False).hexdigest().upper()
            with release.distribution_keychain(root, p12, password) as keychain:
                # Include untrusted identities for this fixture only. Production requires a trusted identity.
                output = release.security("Unable to inspect temporary test identity.",
                                          "find-identity", "-p", "basic", keychain)
                self.assertIn(digest.encode(), output)
            self.assertFalse(Path(keychain).exists())

    def test_security_failures_never_print_stderr_or_arguments(self):
        with patch.object(release.subprocess, "run") as call:
            call.return_value.returncode = 1
            call.return_value.stderr = b"private"
            with self.assertRaises(SystemExit) as stopped:
                release.security("Import failed", "import", "-P", "mock-password")
            self.assertEqual(str(stopped.exception), "Import failed")

    def test_device_only_and_no_signing_material(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive.subprocess, "run") as lipo:
            root = Path(tmp)
            app = root / "Products" / target["ApplicationPath"]
            (app / "public").mkdir(parents=True)
            for resource in ["public/index.html", "Assets.car", "capacitor.config.json", "App"]:
                (app / resource).touch()
            (app / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps({"NSPrivacyTracking": False}))
            (root / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": target}))
            meta = dict(target, CFBundleSupportedPlatforms=["iPhoneOS"], NSCameraUsageDescription="camera",
                        NSPhotoLibraryAddUsageDescription="library", CFBundleExecutable="App",
                        CFBundleIcons={"CFBundlePrimaryIcon": {"CFBundleIconName": "AppIcon"}})
            (app / "Info.plist").write_bytes(plistlib.dumps(meta))
            with redirect_stdout(io.StringIO()):
                archive.verify(root, bundle, build)
            lipo.assert_called_once()
            key = app / "bad.p8"
            key.touch()
            with self.assertRaises(SystemExit):
                archive.verify(root, bundle, build)
            key.unlink()
            meta["CFBundleSupportedPlatforms"] = ["iPhoneSimulator"]
            (app / "Info.plist").write_bytes(plistlib.dumps(meta))
            with self.assertRaises(SystemExit):
                archive.verify(root, bundle, build)


if __name__ == "__main__":
    unittest.main()
