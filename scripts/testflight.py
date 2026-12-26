"""Internal TestFlight only. No credentials are used for the unsigned preflight."""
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


def export_options(team, bundle, identity, profile_name):
    return {
        "teamID": team,
        "method": "app-store-connect",
        "destination": "upload",
        "signingStyle": "manual",
        "signingCertificate": identity,
        "provisioningProfiles": {bundle: profile_name},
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
        # The installed filename must use the exact identifier supplied by Apple.
        identifier = profile["UUID"]
        check(isinstance(identifier, str) and str(uuid.UUID(identifier)) == identifier.lower(),
              "Invalid provisioning profile UUID.")
        name = profile["Name"]
        check(isinstance(name, str) and bool(name.strip()) and name.isprintable()
              and not any(c in name for c in "$\x60\\\""),
              "Invalid provisioning profile name.")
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
    return identifier, name, fingerprint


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
    team, key_id, issuer, _ = credentials
    p12, password, provision = assets
    with tempfile.TemporaryDirectory(prefix="ios-export-", dir=temp) as folder, ExitStack() as cleanup:
        root = Path(folder)
        source = root / "app.mobileprovision"
        private_file(source, provision)
        decoded = security("Cannot decode the Apple profile.", "cms", "-D", "-i", str(source))
        profile_id, profile_name, identity = profile_info(decoded, team, bundle)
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
        check(installed.read_bytes() == provision, "[PROFILE_INSTALL] Profile copy mismatch.")
        key = root / ("AuthKey_" + key_id + ".p8")
        plist = root / "ExportOptions.plist"
        private_file(plist, plistlib.dumps(export_options(team, bundle, identity, profile_name)))
        yield [
            "/usr/bin/xcodebuild", "-exportArchive",
            "-archivePath", str(root / "Signed.xcarchive"),
            "-exportPath", str(root / "export"),
            "-exportOptionsPlist", str(plist),
            "-authenticationKeyPath", str(key),
            "-authenticationKeyID", key_id,
            "-authenticationKeyIssuerID", issuer,
        ]


def archive_args(team, profile, build):
    # Only the Release app target consumes SNAPBOARD_PROFILE_NAME. A global
    # PROVISIONING_PROFILE_SPECIFIER would also force profiles onto Swift packages.
    return ["/usr/bin/xcodebuild", "-project", "ios/App/App.xcodeproj", "-scheme", "App",
            "-configuration", "Release", "-sdk", "iphoneos", "-destination", "generic/platform=iOS",
            "-derivedDataPath", str(Path("DerivedData/device").resolve()),
            "-disableAutomaticPackageResolution", "-skipPackageUpdates",
            "CODE_SIGN_STYLE=Manual", "CODE_SIGN_IDENTITY=Apple Distribution",
            "CODE_SIGNING_ALLOWED=YES", "CODE_SIGNING_REQUIRED=YES",
            "DEVELOPMENT_TEAM=" + team, "SNAPBOARD_PROFILE_NAME=" + profile,
            "CURRENT_PROJECT_VERSION=" + build, "COMPILER_INDEX_STORE_ENABLE=NO"]


def verify_signing_settings(build, bundle, *, team="A" * 10, profile="Example App Store"):
    # Inspect the exact resolved values without exposing them. This confirms
    # expansion only. Xcode must still match the installed profile at signing.
    result = subprocess.run(archive_args(team, profile, build) + ["-showBuildSettings"],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    check(result.returncode == 0, "[SETTINGS] Cannot resolve Release build settings.")
    expected = {"PROVISIONING_PROFILE_SPECIFIER": profile, "CODE_SIGN_STYLE": "Manual",
                "DEVELOPMENT_TEAM": team, "CODE_SIGN_IDENTITY": "Apple Distribution",
                "PRODUCT_BUNDLE_IDENTIFIER": bundle, "CURRENT_PROJECT_VERSION": build,
                "CODE_SIGNING_ALLOWED": "YES"}
    for key, value in expected.items():
        check(re.search(r"^\s*" + key + " = " + re.escape(value) + r"\s*$", result.stdout, re.M),
              "[SETTINGS] Xcode did not resolve " + key + " for Release.")


def signed_archive(path, options, target):
    check(path.name == "Signed.xcarchive" and not path.exists(), "[ARCHIVE] Expected a fresh signed archive.")
    profile = options["provisioningProfiles"][target["CFBundleIdentifier"]]
    verify_signing_settings(target["CFBundleVersion"], target["CFBundleIdentifier"],
                            team=options["teamID"], profile=profile)
    print("Installed profile copied and Release settings match its original name.", flush=True)
    command = archive_args(options["teamID"], profile, target["CFBundleVersion"])
    run_distribution(command + ["-archivePath", str(path), "archive"], "SIGN_ARCHIVE")
    app = path / "Products/Applications/App.app"
    try:
        info = plistlib.loads((path / "Info.plist").read_bytes())["ApplicationProperties"]
        validate_target(info, target["CFBundleIdentifier"], target["CFBundleShortVersionString"],
                        target["CFBundleVersion"])
        check((app / "embedded.mobileprovision").read_bytes() ==
              (path.parent / "app.mobileprovision").read_bytes(),
              "[ARCHIVE_PROFILE] Signed app contains a different profile.")
    except Exception:
        raise SystemExit("[ARCHIVE_PROFILE] Cannot read the signed product or its profile.") from None
    verified = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", str(app)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    check(verified.returncode == 0, "[ARCHIVE_SIGNATURE] Signed archive did not pass codesign verification.")
    print("Distribution archive verified with matching profile and valid signatures.", flush=True)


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
        ("ICON", r"invalid (?:app store |marketing )?icon|missing (?:required )?(?:app )?icon|"
         r"missing.{0,75}CFBundleIconName|app icon.{0,100}(?:alpha|transparent)",
         "Check the store icon and compiled icon metadata."),
        ("INFO_PLIST", r"(?:invalid|missing|required|unexpected).{0,60}Info\.plist|"
         r"Info\.plist.{0,80}(?:missing|invalid|required)|missing purpose string",
         "Check the compiled property list, usage descriptions and launch configuration."),
        ("SDK", r"SDK version issue|unsupported (?:Xcode|SDK)|built with the iOS .{0,30}SDK",
         "Check the SDK and Xcode versions required for submission."),
        ("ORIENTATIONS", r"interface orientations?.{0,100}(?:required|multitasking)|"
         r"invalid bundle.{0,160}orientations", "Check iPad multitasking orientations."),
        ("PRIVACY", r"(?:invalid|missing|malformed) privacy manifest|missing API declaration|"
         r"privacy manifest.{0,120}(?:missing|invalid|required)",
         "Check the app and embedded SDK privacy declarations."),
        ("FRAMEWORKS", r"invalid swift support|unexpected Mach-O header|invalid framework|"
         r"disallowed file|nested bundles|invalid directory|contains disallowed",
         "Check framework embedding and the package structure."),
        ("KEYCHAIN", r"errSecAuthFailed|CSSMERR_CSP_NO_USER_INTERACTION|"
         r"the specified item could not be found in the keychain|keychain.{0,50}(?:denied|locked)",
         "Check the signing identity in the temporary keychain."),
        ("SIGNATURE", r"signature (?:is )?(?:invalid|missing)|invalid signature|not signed (?:at all|correctly)|"
         r"code object is not signed|resource fork|unsealed contents|bundle format unrecognized",
         "Verify signing of the app and its embedded components."),
        ("SIGNING_KEY", r"errSecInternalComponent|errSecInteractionNotAllowed|user interaction is not allowed|"
         r"unable to build chain to self-signed root|CSSMERR_TP_NOT_TRUSTED|"
         r"codesign.{0,90}(?:failed|error)|failed to (?:code ?sign|sign)\b",
         "Check local codesign and keychain access."),
        ("ACCOUNT", r"no accounts?\b(?! for team)|no app store connect access|unable to log in|"
         r"no .{0,50}provider.{0,40}found|missing app store connect credentials",
         "Check the App Store Connect account and upload credentials."),
        ("EXPORT_OPTIONS", r"error (?:in|reading) (?:export options? plist|exportoptionsplist)|"
         r"requires -allowProvisioningUpdates|invalid export ?options|unsupported distribution method",
         "Check the Xcode distribution options."),
        ("ARCHIVE", r"not an iOS app archive|cannot be used for distribution|"
         r"archive is invalid|no eligible applications|not a single.bundle archive",
         "Check the iPhone archive and embedded products."),
        ("ENTITLEMENTS", r"entitlements?.{0,90}(?:invalid|mismatch|not permitted|does not match)|"
         r"invalid code signing entitlements|doesn.t include the .{0,100}entitlement",
         "Check signed entitlements against the app profile."),
        ("BUNDLE_VALIDATION", r"asset validation failed|invalid bundle|invalid binary|"
         r"invalid app store icon|missing required icon|invalid swift support|"
         r"invalid executable|missing purpose string|invalid privacy manifest",
         "Check the submitted app bundle and Apple validation results."),
        ("NETWORK", r"NSURLErrorDomain|network connection was lost|connection timed out|"
         r"could not connect to the server|the request timed out|service unavailable",
         "Check for a delivery record before retrying."),
        ("DELIVERY", r"upload (?:failed|rejected)|error uploading|failed to upload|"
         r"unable to upload|transporter error",
         "Check the build upload history in App Store Connect."),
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
    # Only recognized Apple diagnostic codes, never a raw error line, file path or ID.
    codes = sorted(set(re.findall(r"\bITMS-[0-9]{5}\b", output)))[:6]
    if codes:
        messages.append(" ".join(codes))
    for domain in ("IDEDistributionErrorDomain", "IDEProvisioningErrorDomain", "NSURLErrorDomain",
                   "NSOSStatusErrorDomain", "ITunesConnectionOperationErrorDomain", "DVTDeveloperAccountErrorDomain",
                   "IDEDistributionPipelineErrorDomain", "IDEFoundationErrorDomain",
                   "NSCocoaErrorDomain", "DVTServicesSessionErrorDomain", "ContentDeliveryErrorDomain"):
        match = re.search(r"\b" + domain + r"\s+(?:Code=|error )(-?[0-9]{1,6})\b", output)
        if match:
            messages.append(f"[{domain} {match.group(1)}]")
    if not messages:
        messages.append("[UNCLASSIFIED] No recognized error marker.")
    return "Apple export failed. " + " ".join(messages)


# Public diagnostics must be made exclusively of public vocabulary. Retain word
# order, including negations, when an Xcode message has no known error category.
DIAGNOSTIC_TERMS = frozenset("""
    a an the this to before after for in into from as by with using or and on have are is be
    been has was were would should cannot could not unable failed failure failing missing
    unexpected unknown invalid incorrect error encountered multiple conflicts conflicting
    requires required require does support supported supports unsupported valid found find
    matching matches match selected select automatic automatically manually manual enabled
    disabled available unavailable no only must needs specify provided instead set settings
    setting configure configured due contains contain include includes different compatible
    incompatible provisioning provisioningprofiles profile profiles expired team identifier
    development developer identity identities certificate certificates signing sign signed
    unsigned re-sign codesign codesigning signature access denied permissions keychain key
    locked interaction allowed trust trusted chain root revoked distribution managed cloud
    local authentication account accounts session login credentials services app store apple
    connect testflight internal testing exportarchive export archive archived package packages
    resolve resolved version dependency dependencies package.resolved swift swiftpm scheme
    target project build options option method destination upload delivery validation operation
    completed complete domain description command exited exit status nonzero file files path
    directory folder copy read write open create remove load exists already space disk execute
    executable bundle bundles binary application resource resources format recognized product
    platform ios iphoneos simulator device devices sdk xcode extension embedded entitlements
    entitlement capabilities capability application-identifier info.plist main icon assets
    metadata processing process strip bitcode symbols thinning swift-support framework
    frameworks dylib library libraries permission administrator role service network connection
    timeout server exportoptionsplist allowprovisioningupdates app-store-connect app-store
    testflightinternaltestingonly development_team code_sign_identity code_sign_style
    provisioning_profile_specifier embed packagesignature provisioning_profile
    manageappversionandbuildnumber uploadsymbols signingcertificate signingstyle exportoptions
    exportoptions.plist idedistribution expected one of but value appropriate registered beta
    reports active authenticationkeyissuerid authenticationkeyid authenticationkeypath
    assistant debug release cancelled interrupted terminated tool portal communication request
    response plist compliance malformed rejected
""".split())


def diagnostic_terms(output):
    summaries = []
    for line in output.splitlines():
        reason = re.search(r"(?:\berror:|NSLocalizedDescription=|NSLocalizedFailureReason=|"
                           r"Failure Reason:|^Command |^xcodebuild:|^Error Domain=)(.+)", line, re.I)
        if not reason:
            continue
        # Drop paths, email, quoted names, opaque IDs and arbitrary GitHub log directives.
        message = re.sub(r'''"[^"]*"|'[^']*'|\S*[/@\\]\S*''', " ", reason[1][:1600])
        public = [word for word in re.findall(r"[a-z0-9_]+(?:[.-][a-z0-9_]+)*", message.lower())
                  if word in DIAGNOSTIC_TERMS]
        clue = " ".join(public[:38])
        if clue and clue not in summaries:
            summaries.append(clue)
        if len(summaries) >= 4:
            break
    return " | ".join(summaries)


def distribution_errors(temp):
    """Consider only limited diagnostic lines in this invocation's own Xcode log bundle."""
    lines = []
    for folder in list(temp.glob("*.xcdistributionlogs"))[:2]:
        if folder.is_symlink() or not folder.is_dir():
            continue
        for name in ("IDEDistribution.critical.log", "IDEDistribution.standard.log",
                     "IDEDistribution.verbose.log"):
            path = folder / name
            if path.is_symlink() or not path.is_file():
                continue
            try:
                with path.open("rb") as log:
                    log.seek(max(0, path.stat().st_size - 512 * 1024))
                    tail = log.read(512 * 1024).decode(errors="replace")
            except OSError:
                continue
            relevant = [line[:2048] for line in tail.splitlines()
                        if re.search(r"\berror\b|failed|ITMS-\d+|ErrorDomain|errSec", line, re.I)]
            lines.extend(relevant[-24:])
    return "\n".join(lines)


def run_distribution(command, stage):
    # A public job must never stream distribution output or print its arguments.
    with tempfile.TemporaryDirectory(prefix="sb-dist-") as temp:
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                env=dict(os.environ, TMPDIR=temp + os.sep), text=True, errors="replace")
        if result.returncode:
            report = distribution_errors(Path(temp))
            summary = export_failure(result.stdout + "\n" + report)
            terms = diagnostic_terms(result.stdout)
            extra = diagnostic_terms(report)
            print(f"[{stage}] Xcode exit {result.returncode}, distribution diagnostics: "
                  + ("present" if report else "absent"), flush=True)
            if terms:
                print("Filtered Xcode terms: " + terms, flush=True)
            if extra and extra != terms:
                print("Filtered distribution terms: " + extra, flush=True)
            raise SystemExit(f"[{stage}] {summary}")


def check_signed_app(ipa, target, staging):
    unpack = subprocess.run(["/usr/bin/ditto", "-x", "-k", str(ipa), str(staging)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    check(unpack.returncode == 0, "[IPA_CONTENTS] Cannot unpack exported IPA.")
    applications = list((staging / "Payload").glob("*.app"))
    check(len(applications) == 1, "[IPA_CONTENTS] Expected one signed app.")
    app = applications[0]
    check((app / "embedded.mobileprovision").is_file(), "[IPA_CONTENTS] Missing embedded profile.")
    try:
        metadata = plistlib.loads((app / "Info.plist").read_bytes())
        check(isinstance(metadata, dict), "[IPA_CONTENTS] Invalid exported Info.plist.")
    except Exception:
        raise SystemExit("[IPA_CONTENTS] Cannot read exported Info.plist.") from None
    for key in ("CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion"):
        check(metadata.get(key) == target[key], "[IPA_CONTENTS] Exported metadata differs from the archive.")
    verified = subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    check(verified.returncode == 0, "[IPA_SIGNATURE] Local signature verification failed.")


def distribute(command, target, pem):
    # Rehearse the same distribution locally, without uploader credentials. Xcode's
    # internal-only upload remains the sole operation that can send a build.
    options_path = Path(command[command.index("-exportOptionsPlist") + 1])
    options = plistlib.loads(options_path.read_bytes())
    check(options.get("testFlightInternalTestingOnly") is True and options.get("destination") == "upload"
          and options.get("method") == "app-store-connect" and options.get("signingStyle") == "manual",
          "Expected manual internal TestFlight settings.")
    archive = Path(command[command.index("-archivePath") + 1])
    signed_archive(archive, options, target)
    with tempfile.TemporaryDirectory(dir=options_path.parent) as work:
        root = Path(work)
        local_plist = root / "Local.plist"
        private_file(local_plist, plistlib.dumps(dict(options, destination="export")))
        export = root / "package"
        run_distribution(["/usr/bin/xcodebuild", "-exportArchive",
                          "-archivePath", str(archive),
                          "-exportPath", str(export), "-exportOptionsPlist", str(local_plist)], "LOCAL_EXPORT")
        ipas = list(export.glob("*.ipa"))
        check(len(ipas) == 1, "[IPA_CONTENTS] Expected one exported IPA.")
        check_signed_app(ipas[0], target, root / "contents")
    print("Local signed IPA verified. Starting internal TestFlight delivery.", flush=True)
    # Never put the API private key on disk while building the project.
    key = Path(command[command.index("-authenticationKeyPath") + 1])
    check(key.parent == options_path.parent, "Unexpected API key directory.")
    private_file(key, pem.encode())
    try:
        run_distribution(command, "XCODE_DELIVERY")
    finally:
        key.unlink(missing_ok=True)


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
        verify_signing_settings(env["IOS_BUILD_NUMBER"], env["IOS_BUNDLE_ID"])
        print("Manual Release settings verified with a placeholder team and spaced profile name.")
        print("Archive and Xcode preflight passed. No signing or upload attempted.")
        return
    release_guard(env)
    check(env.get("RUNNER_ENVIRONMENT") == "github-hosted", "Use the hosted macOS runner.")
    credentials = parse_credentials(env)
    with signing_inputs(env["RUNNER_TEMP"], credentials, parse_assets(env),
                        env["IOS_BUNDLE_ID"]) as command:
        print("Manual distribution identity and App Store profile matched.", flush=True)
        distribute(command, properties, credentials[-1])
        print("Xcode reported upload success. Check TestFlight processing in App Store Connect.")


if __name__ == "__main__":
    main()
