"""Local release guard tests. Never start Xcode, use credentials, or contact Apple."""
from contextlib import redirect_stdout
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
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
                patch.object(release, "verify_signing_settings") as settings, \
                patch.object(release, "verify_xcode"), patch.object(release, "signing_inputs") as sign, \
                patch.dict(os.environ, {"IOS_BUILD_NUMBER": build, "IOS_BUNDLE_ID": bundle,
                                        "IOS_VERSION": version}, clear=True), \
                patch.object(sys, "argv", ["testflight.py"]), redirect_stdout(io.StringIO()):
            (Path(tmp) / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": target}))
            release.main()
            sign.assert_not_called()
            settings.assert_called_once_with(build, bundle)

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

    def test_apple_diagnostics_never_echo_untrusted_text(self):
        out = release.export_failure("asset validation failed. ITMS-90161 account@example.invalid\n"
                                     "IDEDistributionErrorDomain Code=14 private text\n"
                                     "ITMS-9123456789 /Users/owner/test.p8")
        self.assertEqual(out, "Apple export failed. [BUNDLE_VALIDATION] Check the submitted app bundle "
                         "and Apple validation results. ITMS-90161 [IDEDistributionErrorDomain 14]")
        self.assertIn("[SIGNING_KEY]", release.export_failure("errSecInternalComponent"))
        self.assertIn("[ACCOUNT]", release.export_failure("error: exportArchive No Accounts"))

    def test_validation_hints_require_matching_text(self):
        for phrase, label in [
            ("Invalid App Store Icon", "ICON"), ("Missing required icon file", "ICON"),
            ("Invalid Info.plist value", "INFO_PLIST"), ("SDK version issue", "SDK"),
            ("Invalid Privacy Manifest", "PRIVACY"), ("Invalid Signature", "SIGNATURE"),
            ("Invalid Code Signing Entitlements", "ENTITLEMENTS"),
            ("The request timed out", "NETWORK"), ("Error uploading", "DELIVERY"),
        ]:
            with self.subTest(phrase=phrase):
                result = release.export_failure("error: " + phrase + " /private/path")
                self.assertIn("[" + label + "]", result)
                self.assertNotIn("/private", result)
        self.assertEqual(release.export_failure("ITMS-90713\nITMS-90713"), "Apple export failed. ITMS-90713")

    def test_distribution_failure_uses_private_logs_and_removes_them(self):
        folders = []
        def xcode(command, **kwargs):
            self.assertEqual(kwargs["stdout"], subprocess.PIPE)
            self.assertEqual(kwargs["stderr"], subprocess.STDOUT)
            folder = Path(kwargs["env"]["TMPDIR"])
            folders.append(folder)
            logs = folder / "App.xcdistributionlogs"
            logs.mkdir()
            (logs / "IDEDistribution.critical.log").write_text(
                "error: SDK version issue ITMS-90725 owner@example.invalid\n::warning::private")
            ignored = folder / "other.log"
            ignored.write_text("error: ITMS-99999")
            (logs / "IDEDistribution.standard.log").symlink_to(ignored)
            (logs / "other.log").write_text("error: ITMS-88888")
            return subprocess.CompletedProcess(command, 1, "error: exportArchive /private/account")
        with patch.object(release.subprocess, "run", side_effect=xcode), redirect_stdout(io.StringIO()) as out, \
                self.assertRaises(SystemExit) as failed:
            release.run_distribution(["xcodebuild", "private-key-id"], "XCODE_DELIVERY")
        self.assertEqual(str(failed.exception), "[XCODE_DELIVERY] Apple export failed. "
                         "[SDK] Check the SDK and Xcode versions required for submission. ITMS-90725")
        self.assertFalse(folders[0].exists())
        self.assertIn("Xcode exit 1", out.getvalue())
        self.assertNotIn("private", out.getvalue())

    def test_unknown_error_yields_only_reviewed_words(self):
        text = ('error: exportArchive App "Owner Name" was not signed with a compatible profile '
                '/private/key.p8 account@example.invalid XZ61422ABC ::warning::untrusted')
        self.assertEqual(release.diagnostic_terms(text),
                         "exportarchive app was not signed with a compatible profile")

    def test_manual_settings_are_resolved_before_approval(self):
        with patch.object(release.subprocess, "run") as run, redirect_stdout(io.StringIO()):
            run.return_value.returncode = 0
            run.return_value.stdout = (
                " PROVISIONING_PROFILE_SPECIFIER = Example App Store\n"
                " DEVELOPMENT_TEAM = AAAAAAAAAA\n CODE_SIGN_IDENTITY = Apple Distribution\n"
                " CODE_SIGN_STYLE = Manual\n CODE_SIGNING_ALLOWED = YES\n"
                f" PRODUCT_BUNDLE_IDENTIFIER = {bundle}\n CURRENT_PROJECT_VERSION = {build}\n")
            release.verify_signing_settings(build, bundle)
            args = run.call_args.args[0]
            self.assertIn("-showBuildSettings", args)
            self.assertNotIn("archive", args)
            self.assertNotIn("-allowProvisioningUpdates", args)
            self.assertIn("SNAPBOARD_PROFILE_NAME=Example App Store", args)
            self.assertFalse(any(a.startswith("PROVISIONING_PROFILE_SPECIFIER=") for a in args))
            run.return_value.stdout = run.return_value.stdout.replace("Manual", "Automatic")
            with self.assertRaisesRegex(SystemExit, "CODE_SIGN_STYLE"):
                release.verify_signing_settings(build, bundle)

    def test_signed_archive_validates_product_before_export(self):
        for case in ("profile", "version", "signature", "OK"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(release, "verify_signing_settings") as resolved, \
                    patch.object(release.subprocess, "run") as verify, redirect_stdout(io.StringIO()):
                root = Path(tmp)
                path = root / "Signed.xcarchive"
                settings = release.export_options("A" * 10, bundle, "fingerprint", "test-profile")
                (root / "app.mobileprovision").write_bytes(b"fixture")
                def archive_run(command, stage):
                    self.assertEqual(stage, "SIGN_ARCHIVE")
                    self.assertEqual(command[-3:], ["-archivePath", str(path), "archive"])
                    resolved.assert_called_once_with(build, bundle, team="A" * 10, profile="test-profile")
                    self.assertIn("SNAPBOARD_PROFILE_NAME=test-profile", command)
                    self.assertIn("CODE_SIGN_STYLE=Manual", command)
                    self.assertIn("CODE_SIGN_IDENTITY=Apple Distribution", command)
                    self.assertNotIn("-allowProvisioningUpdates", command)
                    self.assertNotIn("-authenticationKeyPath", command)
                    self.assertIn("-disableAutomaticPackageResolution", command)
                    app = path / "Products/Applications/App.app"
                    app.mkdir(parents=True)
                    props = dict(target, CFBundleVersion="0") if case == "version" else target
                    (path / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": props}))
                    (app / "embedded.mobileprovision").write_bytes(b"other" if case == "profile" else b"fixture")
                verify.return_value.returncode = 1 if case == "signature" else 0
                with patch.object(release, "run_distribution", side_effect=archive_run):
                    if case == "OK":
                        release.signed_archive(path, settings, target)
                        self.assertIn("--verify", verify.call_args.args[0])
                    else:
                        with self.assertRaises(SystemExit):
                            release.signed_archive(path, settings, target)

    def test_export_and_verify_before_exactly_one_internal_delivery(self):
        for case in ("archive failed", "export failed", "missing IPA", "signature failed", "upload failed", "OK"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                final = root / "Upload.plist"
                settings = release.export_options("A" * 10, bundle, "fingerprint", "uuid")
                final.write_bytes(plistlib.dumps(settings))
                key = root / "mock.p8"
                signed = root / "Signed.xcarchive"
                cmd = ["xcodebuild", "-archivePath", str(signed), "-exportOptionsPlist", str(final),
                       "-authenticationKeyPath", str(key)]
                events = []
                def sign(archive_path, options, metadata):
                    self.assertEqual(archive_path, signed)
                    self.assertEqual(options, settings)
                    self.assertEqual(metadata, target)
                    self.assertFalse(key.exists())
                    events.append("SIGN_ARCHIVE")
                    if case == "archive failed":
                        raise SystemExit("bad archive")
                def simulate(args, stage):
                    events.append(stage)
                    self.assertEqual(args[args.index("-archivePath") + 1], str(signed))
                    opts = plistlib.loads(Path(args[args.index("-exportOptionsPlist") + 1]).read_bytes())
                    if stage == "LOCAL_EXPORT":
                        self.assertFalse(key.exists())
                        self.assertNotIn("-authenticationKeyPath", args)
                        self.assertEqual(opts, dict(settings, destination="export"))
                        if case == "export failed":
                            raise SystemExit("synthetic error")
                        if case != "missing IPA":
                            export = Path(args[args.index("-exportPath") + 1])
                            export.mkdir()
                            (export / "test.ipa").touch()
                    else:
                        self.assertEqual(opts, settings)
                        self.assertEqual(args, cmd)
                        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
                        self.assertEqual(key.read_bytes(), b"mock")
                        if case == "upload failed":
                            raise SystemExit("error")
                def verify(ipa, metadata, staging):
                    self.assertTrue(ipa.exists())
                    self.assertEqual(metadata, target)
                    events.append("VERIFY")
                    if case == "signature failed":
                        raise SystemExit("bad signature")
                with patch.object(release, "signed_archive", side_effect=sign), \
                        patch.object(release, "run_distribution", side_effect=simulate), \
                        patch.object(release, "check_signed_app", side_effect=verify), redirect_stdout(io.StringIO()):
                    if case == "OK":
                        release.distribute(cmd, target, "mock")
                        self.assertEqual(events, ["SIGN_ARCHIVE", "LOCAL_EXPORT", "VERIFY", "XCODE_DELIVERY"])
                    else:
                        with self.assertRaises(SystemExit):
                            release.distribute(cmd, target, "mock")
                        self.assertEqual(events.count("XCODE_DELIVERY"), int(case == "upload failed"))
                self.assertEqual(list(root.iterdir()), [final])

    def test_signed_product_requires_profile_expected_build_and_valid_codesign(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release.subprocess, "run") as run:
            run.return_value.returncode = 0
            staging = Path(tmp)
            app = staging / "Payload" / "App.app"
            app.mkdir(parents=True)
            with self.assertRaisesRegex(SystemExit, "Missing embedded profile"):
                release.check_signed_app("test.ipa", target, staging)
            (app / "embedded.mobileprovision").touch()
            (app / "Info.plist").write_bytes(plistlib.dumps(dict(target, CFBundleVersion="0")))
            with self.assertRaisesRegex(SystemExit, "metadata"):
                release.check_signed_app("test.ipa", target, staging)
            (app / "Info.plist").write_bytes(plistlib.dumps(target))
            release.check_signed_app("test.ipa", target, staging)
            self.assertIn("--verify", run.call_args.args[0])
            run.side_effect = [subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 1)]
            with self.assertRaisesRegex(SystemExit, "IPA_SIGNATURE"):
                release.check_signed_app("test.ipa", target, staging)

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
                patch.object(release, "verify_signing_settings"), \
                patch.dict(os.environ, env, clear=True), patch.object(sys, "argv", ["testflight.py"]), \
                redirect_stdout(io.StringIO()):
            (Path(tmp) / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": target}))
            release.main()
            verify.assert_called_once()

    def profile(self):
        return {
            "UUID": str(uuid.uuid4()),
            "Name": "Example App Store",
            "ApplicationIdentifierPrefix": ["P" * 10],
            "Entitlements": {"application-identifier": "P" * 10 + "." + bundle,
                             "get-task-allow": False, "beta-reports-active": True},
            "TeamIdentifier": ["A" * 10],
            "Platform": ["iOS"],
            "ExpirationDate": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=2),
            "DeveloperCertificates": [b"mock-leaf"],
        }

    def test_profile_preserves_apple_uuid_and_name(self):
        for identifier in ("abcde123-1234-4234-9123-abcdef012345", "ABCDEF12-1234-4567-ABCD-123456ABCDEF"):
            sample = dict(self.profile(), UUID=identifier, Name="Example App Store")
            original, name, identity = release.profile_info(plistlib.dumps(sample), "A" * 10, bundle)
            self.assertEqual(original, identifier)
            self.assertEqual(name, sample["Name"])
            opts = release.export_options("A" * 10, bundle, identity, name)
            self.assertEqual(opts["provisioningProfiles"][bundle], sample["Name"])
            args = release.archive_args("A" * 10, name, build)
            self.assertIn("SNAPBOARD_PROFILE_NAME=Example App Store", args)
            self.assertNotIn(identifier, str(args))
            self.assertNotIn(identifier, str(opts))

    def test_misresolved_profile_prevents_signing(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "run_distribution") as sign, \
                patch.object(release.subprocess, "run") as settings:
            settings.return_value.returncode = 0
            settings.return_value.stdout = " PROVISIONING_PROFILE_SPECIFIER = Other\n"
            options = release.export_options("A" * 10, bundle, "fingerprint", "Example App Store")
            with self.assertRaisesRegex(SystemExit, "SETTINGS"):
                release.signed_archive(Path(tmp) / "Signed.xcarchive", options, target)
            sign.assert_not_called()

    def test_profile_must_be_for_this_team_app_and_distribution_type(self):
        good = self.profile()
        for key, value in [
            ("TeamIdentifier", ["Z" * 10]), ("ApplicationIdentifierPrefix", ["X" * 10]),
            ("UUID", "../../bad"), ("UUID", "0" * 32), ("Name", "  "), ("Name", "$(OTHER)"),
            ("Name", "one\ntwo"), ("ExpirationDate", datetime(2001, 1, 1)), ("Platform", ["OSX"]),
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
                        self.assertFalse(key.exists())
                        self.assertEqual(Path(cmd[cmd.index("-archivePath") + 1]).name, "Signed.xcarchive")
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
                        self.assertEqual(config["provisioningProfiles"], {bundle: profile["Name"]})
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

    def distribution_metadata(self):
        return dict(target, CFBundleSupportedPlatforms=["iPhoneOS"], NSCameraUsageDescription="camera",
                    NSPhotoLibraryAddUsageDescription="library", CFBundleExecutable="App",
                    CFBundlePackageType="APPL", CFBundleName="App", DTSDKName="iphoneos26.5",
                    UIDeviceFamily=[1, 2], UILaunchStoryboardName="LaunchScreen",
                    UISupportedInterfaceOrientations=[f"UIInterfaceOrientation{o}" for o in
                        ("Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight")],
                    CFBundleIcons={"CFBundlePrimaryIcon": {"CFBundleIconName": "AppIcon"}})

    def test_reject_missing_metadata_old_sdk_and_wrong_platform(self):
        good = self.distribution_metadata()
        archive.check_distribution_info(good)
        for key, value in [("DTSDKName", "iphonesimulator26.1"), ("DTSDKName", "iphoneos18.5"),
                           ("CFBundleName", ""), ("CFBundleIcons", {}), ("UIDeviceFamily", [1]),
                           ("UISupportedInterfaceOrientations~ipad", []), ("UILaunchStoryboardName", "")]:
            with self.subTest(field=key), self.assertRaises(SystemExit):
                archive.check_distribution_info({**good, key: value})

    def test_marketing_icon_dimensions_and_alpha(self):
        original = ROOT / "ios/App/App/Assets.xcassets/AppIcon.appiconset"
        archive.check_store_icon(original)
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "Contents.json").write_text(json.dumps({"images": [
                {"platform": "ios", "filename": "icon.png", "size": "1024x1024"}]}))
            source = next(original.glob("*.png")).read_bytes()
            for bad in (source[:25] + b"\x06" + source[26:], source[:16] + b"\0"*4 + source[20:],
                        source[:33] + b"\0\0\0\0tRNS\0\0\0\0" + source[33:]):
                (d / "icon.png").write_bytes(bad)
                with self.assertRaises(SystemExit):
                    archive.check_store_icon(d)

    def test_device_only_and_no_signing_material(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive.subprocess, "run") as lipo:
            root = Path(tmp)
            app = root / "Products" / target["ApplicationPath"]
            (app / "public").mkdir(parents=True)
            for resource in ["public/index.html", "Assets.car", "capacitor.config.json", "App"]:
                (app / resource).touch()
            (app / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps({"NSPrivacyTracking": False}))
            (root / "Info.plist").write_bytes(plistlib.dumps({"ApplicationProperties": target}))
            meta = self.distribution_metadata()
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
