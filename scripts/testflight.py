"""Internal TestFlight only. No credentials are used for archive or preflight."""
from contextlib import contextmanager, ExitStack
from datetime import datetime, timezone
from pathlib import Path
import argparse
import base64
import binascii
import hashlib
import os
import plistlib
import re
import secrets
import shlex
import subprocess
import tempfile
import uuid

ARCHIVE = Path("DerivedData/App.xcarchive")
KEYS = ("APPLE_TEAM_ID", "ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_PRIVATE_KEY")

SIGNING_KEYS = ("IOS_DISTRIBUTION_P12_BASE64", "IOS_DISTRIBUTION_P12_PASSWORD",
                "IOS_APP_STORE_PROFILE_BASE64")


def check(condition, reason):
    if not condition:
        raise SystemExit(reason)


def export_options(team, bundle, identity, profile_id):
    return {
        "teamID": team,
        "method": "app-store-connect",
        "destination": "upload",
        "signingStyle": "manual",
        "signingCertificate": identity,
        "provisioningProfiles": {bundle: profile_id},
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


def parse_assets(env):
    missing = [k for k in SIGNING_KEYS if not env.get(k)]
    check(not missing, "Missing environment secrets: " + ", ".join(missing))
    p12_key, password_key, profile_key = SIGNING_KEYS

    def decode(name):
        try:
            data = base64.b64decode("".join(env[name].split()), validate=True)
        except (ValueError, binascii.Error):
            raise SystemExit("Invalid Base64 in " + name) from None
        check(data, "Empty signing file in " + name)
        return data

    password = env[password_key]
    check(not any(c in password for c in "\x00\r\n"), "Check the P12 password for unexpected line breaks.")
    return decode(p12_key), password, decode(profile_key)


def profile_info(raw, team, bundle):
    try:
        profile = plistlib.loads(raw)
        entitlements = profile["Entitlements"]
        identifier = str(uuid.UUID(profile["UUID"])).upper()
        expires = profile["ExpirationDate"]
        certs = profile["DeveloperCertificates"]
        prefixes = profile["ApplicationIdentifierPrefix"]
        teams = profile["TeamIdentifier"]
        platforms = profile["Platform"]
        check(isinstance(entitlements, dict) and isinstance(expires, datetime) and
              all(isinstance(x, list) for x in [teams, prefixes, platforms, certs]), "Malformed iOS profile.")
    except Exception:
        raise SystemExit("Could not read the provisioning profile.") from None
    check(expires.replace(tzinfo=timezone.utc) > datetime.now(timezone.utc), "Provisioning profile expired.")
    check(teams == [team] and entitlements.get("com.apple.developer.team-identifier", team) == team,
          "Profile team does not match APPLE_TEAM_ID.")
    # Older Apple accounts can have an App ID prefix distinct from their Team ID.
    check(any(isinstance(prefix, str) and re.fullmatch("[A-Z0-9]{10}", prefix)
              and entitlements.get("application-identifier") == prefix + "." + bundle
              for prefix in prefixes), "Profile bundle ID does not match the app.")
    check("iOS" in platforms and "ProvisionedDevices" not in profile and not profile.get("ProvisionsAllDevices")
          and entitlements.get("get-task-allow") is False and entitlements.get("beta-reports-active") is True,
          "Use an iOS App Store Connect distribution profile.")
    check(len(certs) == 1 and isinstance(certs[0], bytes) and certs[0],
          "Expected one distribution certificate in the profile.")
    # This is the identity selector used by security find-identity and Xcode.
    fingerprint = hashlib.sha1(certs[0], usedforsecurity=False).hexdigest().upper()
    return identifier, fingerprint


def security(reason, *args):
    # Keep command arguments, certificate names, paths and raw command output out of public logs.
    try:
        proc = subprocess.run(["/usr/bin/security", *args], stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=45)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise SystemExit(reason) from None
    check(proc.returncode == 0, reason)
    return proc.stdout


def private_file(path, data):
    path.touch(mode=0o600, exist_ok=False)
    path.write_bytes(data)


def openssl_root():
    for prefix in ("/usr/local/opt/openssl@3", "/opt/homebrew/opt/openssl@3"):
        if (Path(prefix) / "include/openssl/pkcs12.h").is_file():
            return Path(prefix)
    raise SystemExit("OpenSSL 3 is unavailable on this runner.")


def import_identity(root, keychain, p12, password):
    """Parse the original authenticated container in memory, then use Security.framework."""
    openssl = openssl_root()
    helper = root / "import-p12"
    source = Path(__file__).resolve().with_name("import-p12.c")
    subprocess.run(["/usr/bin/xcrun", "clang", "-std=c11", "-Wno-deprecated-declarations",
                    "-I", str(openssl / "include"), str(source), str(openssl / "lib/libcrypto.dylib"),
                    "-framework", "Security", "-framework", "CoreFoundation", "-o", str(helper)],
                   stdin=subprocess.DEVNULL, timeout=60, check=True)
    try:
        proc = subprocess.run([str(helper), keychain], input=password.encode() + b"\0" + p12,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45)
    except (OSError, subprocess.TimeoutExpired):
        raise SystemExit("[P12_IMPORT] Cannot run the local keychain importer.") from None
    errors = {
        10: "[P12_FORMAT] Use the complete Base64 of the password-protected .p12 file.",
        11: "[P12_INTEGRITY] Verify that the P12 password and file match and the file is intact.",
        12: "[P12_DECODE] Unable to decode the verified P12 contents.",
        13: "[P12_PAIR] Expected a certificate with its matching private key.",
        20: "[KEYCHAIN_OPEN] Cannot open the temporary keychain.",
        21: "[KEYCHAIN_ACL] Cannot configure signing access.",
        22: "[KEYCHAIN_KEY] Cannot install the signing key in the temporary keychain.",
        23: "[KEYCHAIN_CERT] Cannot install the certificate in the temporary keychain.",
    }
    check(proc.returncode == 0, errors.get(proc.returncode, "[P12_IMPORT] Unexpected importer failure."))


@contextmanager
def distribution_keychain(root, p12, password):
    keychain = str(root / "build.keychain-db")
    unlock = secrets.token_hex(32)
    with ExitStack() as cleanup:
        previous = shlex.split(security("Cannot read the keychain search list.",
                                        "list-keychains", "-d", "user").decode())
        check(previous, "No user keychain search list.")
        cleanup.callback(security, "Cannot restore the keychain search list.",
                         "list-keychains", "-d", "user", "-s", *previous)
        security("Cannot create temporary keychain.", "create-keychain", "-p", unlock, keychain)
        cleanup.callback(security, "Cannot remove temporary keychain.", "delete-keychain", keychain)
        security("Cannot unlock temporary keychain.", "unlock-keychain", "-p", unlock, keychain)
        import_identity(root, keychain, p12, password)
        security("Cannot enable codesign for the temporary keychain.", "set-key-partition-list",
                 "-S", "apple-tool:,apple:,codesign:", "-s", "-k", unlock, keychain)
        security("Cannot select temporary keychain.", "list-keychains", "-d", "user", "-s",
                 keychain, *previous)
        yield keychain


@contextmanager
def signing_inputs(temp, credentials, assets, bundle):
    team, key_id, issuer, pem = credentials
    p12, password, provision = assets
    with tempfile.TemporaryDirectory(prefix="ios-export-", dir=temp) as folder, ExitStack() as cleanup:
        root = Path(folder)
        source = root / "app.mobileprovision"
        private_file(source, provision)
        decoded = security("Cannot decode the Apple profile.", "cms", "-D", "-i", str(source))
        profile_id, identity = profile_info(decoded, team, bundle)
        keychain = cleanup.enter_context(distribution_keychain(root, p12, password))
        identities = security("Cannot check signing identities.", "find-identity", "-v", "-p",
                              "codesigning", keychain).decode(errors="replace")
        check(re.search(r'\b' + identity + r'\s+"(?:Apple|iPhone|iOS) Distribution:', identities),
              "No valid distribution identity matching the profile. Check P12, expiry and trust.")
        directory = Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        installed = directory / (profile_id + ".mobileprovision")
        # Never replace a profile already on the machine.
        try:
            installed.touch(mode=0o600, exist_ok=False)
        except FileExistsError:
            raise SystemExit("A profile with that UUID already exists on the runner.") from None
        cleanup.callback(installed.unlink, missing_ok=True)
        installed.write_bytes(provision)
        key = root / ("AuthKey_" + key_id + ".p8")
        private_file(key, pem.encode())
        plist = root / "ExportOptions.plist"
        private_file(plist, plistlib.dumps(export_options(team, bundle, identity, profile_id)))
        yield [
            "/usr/bin/xcodebuild", "-exportArchive",
            "-archivePath", str(ARCHIVE.resolve()),
            "-exportPath", str(root / "export"),
            "-exportOptionsPlist", str(plist),
            "-authenticationKeyPath", str(key),
            "-authenticationKeyID", key_id,
            "-authenticationKeyIssuerID", issuer,
        ]


def verify_xcode():
    result = subprocess.run(["/usr/bin/xcodebuild", "-help"], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, check=True)
    for option in ["app-store-connect", "testFlightInternalTestingOnly", "-authenticationKeyIssuerID",
                   "-authenticationKeyPath", "-authenticationKeyID"]:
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
    for key in KEYS + SIGNING_KEYS:
        os.environ.pop(key, None)
    verify_xcode()
    properties = plistlib.loads((ARCHIVE / "Info.plist").read_bytes())["ApplicationProperties"]
    validate_target(properties, env["IOS_BUNDLE_ID"], env["IOS_VERSION"], env["IOS_BUILD_NUMBER"])
    if not args.upload:
        print("Archive and Xcode preflight passed. No signing or upload attempted.")
        return
    release_guard(env)
    check(env.get("RUNNER_ENVIRONMENT") == "github-hosted", "Use the hosted macOS runner.")
    with signing_inputs(env["RUNNER_TEMP"], parse_credentials(env), parse_assets(env),
                        env["IOS_BUNDLE_ID"]) as command:
        print("Manual distribution identity and App Store profile matched.", flush=True)
        # Do not stream Xcode distribution logs or upload an IPA/log artifact from a public repository.
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, errors="replace")
        if result.returncode:
            raise SystemExit(export_failure(result.stdout))
        print("Xcode reported upload success. Check TestFlight processing in App Store Connect.")


if __name__ == "__main__":
    main()
