"""Local release guard tests. Never start Xcode, use credentials, or contact Apple."""
from contextlib import redirect_stdout
import io
from pathlib import Path
import os
import sys
import tempfile
import plistlib
import unittest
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

    def test_no_keys_left_on_export_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = ("A" * 10, "B" * 10, "00000000-0000-0000-0000-000000000000", "placeholder")
            with self.assertRaises(RuntimeError):
                with release.signing_inputs(tmp, fixture) as cmd:
                    file = Path(cmd[cmd.index("-authenticationKeyPath") + 1])
                    self.assertEqual(file.stat().st_mode & 0o777, 0o600)
                    self.assertNotIn(fixture[-1], cmd)
                    config = plistlib.loads(Path(cmd[cmd.index("-exportOptionsPlist") + 1]).read_bytes())
                    self.assertIs(config["testFlightInternalTestingOnly"], True)
                    self.assertIs(config["manageAppVersionAndBuildNumber"], False)
                    self.assertEqual(config["method"], "app-store-connect")
                    self.assertEqual(config["destination"], "upload")
                    raise RuntimeError("simulated failure")
            self.assertEqual(list(Path(tmp).iterdir()), [])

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
