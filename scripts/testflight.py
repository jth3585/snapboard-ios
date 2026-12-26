"""Internal TestFlight only. No credentials are used for archive or preflight."""
from contextlib import contextmanager
from pathlib import Path
import argparse
import os
import plistlib
import re
import subprocess
import tempfile
import uuid

ARCHIVE = Path("DerivedData/App.xcarchive")
KEYS = ("APPLE_TEAM_ID", "ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_PRIVATE_KEY")


def check(condition, reason):
    if not condition:
        raise SystemExit(reason)


def export_options(team):
    return {
        "teamID": team,
        "method": "app-store-connect",
        "destination": "upload",
        "signingStyle": "automatic",
        "testFlightInternalTestingOnly": True,
        "manageAppVersionAndBuildNumber": False,
        "uploadSymbols": True,
    }


def validate_target(metadata, bundle, version, build):
    check(metadata.get("CFBundleIdentifier") == bundle, "Incorrect app identifier")
    check(metadata.get("CFBundleVersion") == build, "Incorrect build number")
    check(metadata.get("CFBundleShortVersionString") == version, "Incorrect marketing version")
    check(metadata.get("ApplicationPath") == "Applications/App.app", "Unexpected product")


def release_guard(env):
    check(env.get("GITHUB_EVENT_NAME") == "workflow_dispatch", "Manual dispatch required")
    check(env.get("GITHUB_REF") == "refs/heads/main", "Only main may upload")
    check(env.get("GITHUB_RUN_ATTEMPT") == "1", "Start a new workflow instead of a rerun")
    check(env.get("CONFIRM_INTERNAL") == "TESTFLIGHT", "Missing confirmation")
    owner = env.get("GITHUB_REPOSITORY_OWNER", "")
    check(owner and env.get("GITHUB_ACTOR") == owner and env.get("GITHUB_TRIGGERING_ACTOR") == owner,
          "Only the repository owner may upload")


def parse_credentials(env):
    values = [env.get(name, "").strip() for name in KEYS]
    missing = [name for name, value in zip(KEYS, values) if not value]
    check(not missing, "Missing environment secrets: " + ", ".join(missing))
    team, key_id, issuer, pem = values
    check(re.fullmatch("[A-Z0-9]{10}", team), "Invalid Apple team ID")
    check(re.fullmatch("[A-Z0-9]{10}", key_id), "Invalid App Store Connect key ID")
    try:
        uuid.UUID(issuer)
    except ValueError:
        raise SystemExit("Invalid App Store Connect team issuer ID") from None
    pem = pem.replace("\r\n", "\n")
    check(re.fullmatch(r"-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PRIVATE KEY-----", pem),
          "Use the full multiline contents of the team's .p8 key")
    return team, key_id, issuer, pem


@contextmanager
def signing_inputs(temp, credentials):
    team, key_id, issuer, pem = credentials
    with tempfile.TemporaryDirectory(prefix="ios-export-", dir=temp) as folder:
        root = Path(folder)
        key = root / ("AuthKey_" + key_id + ".p8")
        key.touch(mode=0o600, exist_ok=False)
        key.write_text(pem + "\n", encoding="ascii")
        plist = root / "ExportOptions.plist"
        plist.write_bytes(plistlib.dumps(export_options(team)))
        yield [
            "/usr/bin/xcodebuild", "-exportArchive",
            "-archivePath", str(ARCHIVE.resolve()),
            "-exportPath", str(root / "export"),
            "-exportOptionsPlist", str(plist),
            "-allowProvisioningUpdates",
            "-authenticationKeyPath", str(key),
            "-authenticationKeyID", key_id,
            "-authenticationKeyIssuerID", issuer,
        ]


def verify_xcode():
    result = subprocess.run(["/usr/bin/xcodebuild", "-help"], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, check=True)
    for option in ["app-store-connect", "testFlightInternalTestingOnly", "-authenticationKeyIssuerID",
                   "-authenticationKeyPath", "-allowProvisioningUpdates"]:
        check(option in result.stdout, "Xcode is missing a required option: " + option)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--upload", action="store_true")
    args = parser.parse_args()
    env = dict(os.environ)
    for key in KEYS:
        os.environ.pop(key, None)
    verify_xcode()
    properties = plistlib.loads((ARCHIVE / "Info.plist").read_bytes())["ApplicationProperties"]
    validate_target(properties, env["IOS_BUNDLE_ID"], env["IOS_VERSION"], env["IOS_BUILD_NUMBER"])
    if not args.upload:
        print("Archive and Xcode preflight passed. No signing or upload attempted.")
        return
    release_guard(env)
    with signing_inputs(env["RUNNER_TEMP"], parse_credentials(env)) as command:
        # Do not stream Xcode distribution logs or upload an IPA/log artifact from a public repository.
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if result.returncode:
            patterns = [
                (r"authentication|unauthorized|invalid api key|401", "Check API key and issuer IDs."),
                (r"forbidden|permission|not authorized|403", "Check signing access for the Apple team."),
                (r"no profiles|provisioning profile|certificate|cloud.sign", "Check automatic signing and profiles."),
                (r"bundle identifier|no suitable application|app record", "Check the app record and bundle ID."),
                (r"version number|already been used|redundant binary", "Check the marketing version and build number."),
                (r"agreement|contract", "Check pending Apple agreements."),
            ]
            for pattern, message in patterns:
                if re.search(pattern, result.stdout, re.I):
                    raise SystemExit("Apple export failed. " + message)
            raise SystemExit("Apple export failed. Check App Store Connect for the build and processing errors.")
        print("Xcode reported upload success. Check TestFlight processing in App Store Connect.")


if __name__ == "__main__":
    main()
