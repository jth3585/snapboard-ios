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


def export_failure(output):
    """Return fixed messages only. An export can have several related errors."""
    # Numbers in timestamps, request IDs and paths are not HTTP status codes.
    status = r"""\b(?:HTTP(?:/\d(?:\.\d)?)?|status(?:\s*code)?)\b["'\s:=]+"""
    signals = (
        ("AGREEMENT", r"program license agreement|PLA update|pending agreement|"
         r"(?:accept|agree to|sign|expired|missing).{0,60}\b(?:agreement|contract)\b",
         "Check pending agreements with the account holder."),
        ("CLOUD_SIGNING_ACCESS", r"cloud[- ]signing permission error|"
         r"(?:not (?:allowed|authorized)|no access|haven.t been given access|do not have access|"
         r"don.t have (?:access|permission)|lack.{0,12}permission).{0,90}"
         r"cloud[- ](?:managed (?:Apple )?distribution certificates?|signing)|"
         r"(?:no permission|not authorized|do not have permission|don.t have permission).{0,40}cloud[- ]sign\b",
         "Xcode reports a cloud signing access error."),
        ("TEAM", r"no account for team|could not find (?:a )?team|team .{0,60}not found|"
         r"requires a development team|no team (?:found|provided)|not a member of (?:the )?team",
         "Check the selected Apple team and the key's team."),
        ("AUTHENTICATION", status + r"401\b|\b401 unauthorized\b|invalid api key|"
         r"authentication (?:failed|error|credentials are missing)|unable to authenticate|"
         r"(?:invalid|expired) (?:issuer|token)|\bunauthorized\b",
         "Check the issuer, key ID and matching private key."),
        ("PROFILE", r"no (?:provisioning )?profiles? (?:for|found|matching)|"
         r"provisioning profile.{0,120}(?:doesn.t|expired|invalid|not found|missing|does not)|"
         r"requires a provisioning profile|(?:create|generate|download|find) (?:an? )?.{0,45}provisioning profile",
         "Check the distribution profile for this bundle."),
        ("CERTIFICATE", r"""no (?:signing |distribution )?certificate (?:for|found|matching|["'])|"""
         r"(?:missing|invalid|expired) (?:signing |distribution )?certificate|"
         r"certificate.{0,80}(?:has expired|has been revoked|not found)|"
         r"(?:create|generate|issue) (?:an? )?(?:Apple )?distribution certificate",
         "Check the distribution signing certificate."),
        ("APP_RECORD", r"no suitable application|app record.{0,70}(?:missing|not found)|"
         r"bundle (?:identifier|id)\b.{0,100}(?:invalid|not available|cannot be registered|not found|mismatch)|"
         r"failed to register bundle",
         "Check the app record and bundle ID."),
        ("VERSION", r"redundant binary|bundle version.{0,100}(?:higher|already|invalid)|"
         r"version number|previously used build|build.{0,50}already been used",
         "Check the marketing version and build number."),
        ("FILESYSTEM", r"NSPOSIXErrorDomain Code=13\b|\b(?:errno 13|open|write|mkdir|file)\b.{0,80}permission denied",
         "Check local file permissions on the runner."),
        ("ACCESS_DENIED", status + r"403\b|\bforbidden\b|not authori[sz]ed|"
         r"(?:do not|don.t) have (?:permission|access to the requested resource)|"
         r"insufficient (?:privileges|permissions)|request is not allowed",
         "Access was denied. The required role is unknown."),
    )
    messages = [f"[{code}] {hint}" for code, pattern, hint in signals
                if re.search(pattern, output, re.I)]
    if not messages:
        messages.append("[UNCLASSIFIED] Check the build status in App Store Connect.")
    return "Apple export failed. " + " ".join(messages)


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
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, errors="replace")
        if result.returncode:
            raise SystemExit(export_failure(result.stdout))
        print("Xcode reported upload success. Check TestFlight processing in App Store Connect.")


if __name__ == "__main__":
    main()
