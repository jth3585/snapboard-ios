"""Check a device archive before any distribution credential becomes available."""
import json
from pathlib import Path
import plistlib
import re
import struct
import subprocess
import sys


def require(condition, text):
    if not condition:
        raise SystemExit("Archive check failed: " + text)


def load(path):
    with path.open("rb") as file:
        return plistlib.load(file)


def check_store_icon(directory):
    entries = json.loads((directory / "Contents.json").read_text())["images"]
    primary = [item for item in entries if item.get("size") == "1024x1024"
               and item.get("platform") == "ios" and not item.get("appearances")]
    require(len(primary) == 1 and primary[0].get("filename"), "missing 1024px iOS icon")
    data = (directory / primary[0]["filename"]).read_bytes()
    require(data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR" and len(data) >= 33,
            "invalid icon PNG")
    require(struct.unpack(">II", data[16:24]) == (1024, 1024), "incorrect icon dimensions")
    require(data[25] == 2, "expected an RGB icon without alpha")
    offset = 8
    while offset + 12 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, offset)
        offset += 12 + size
        require(offset <= len(data), "truncated icon")
        require(kind != b"tRNS", "transparent store icon")
        if kind == b"IEND":
            return
    require(False, "incomplete icon")


def check_distribution_info(metadata):
    sdk = re.fullmatch(r"iphoneos(\d+)(?:\.\d+)*", metadata.get("DTSDKName", ""))
    require(sdk and int(sdk.group(1)) >= 26, "iOS 26 SDK or newer required")
    require(metadata.get("CFBundlePackageType") == "APPL", "missing application package type")
    require(metadata.get("CFBundleName") and metadata.get("CFBundleExecutable"), "missing app name or binary")
    require({1, 2}.issubset(metadata.get("UIDeviceFamily", [])), "missing iPhone/iPad device family")
    orientations = metadata.get("UISupportedInterfaceOrientations~ipad",
                                metadata.get("UISupportedInterfaceOrientations", []))
    if not metadata.get("UIRequiresFullScreen"):
        require(all("UIInterfaceOrientation" + value in orientations
                    for value in ("Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight")),
                "missing iPad orientation")
    require(metadata.get("UILaunchStoryboardName") or "UILaunchScreen" in metadata, "missing launch screen")
    icon = metadata.get("CFBundleIcons", {}).get("CFBundlePrimaryIcon", {})
    require(icon.get("CFBundleIconName") == "AppIcon", "missing compiled AppIcon reference")


def verify(archive, bundle, build):
    info = load(archive / "Info.plist")["ApplicationProperties"]
    require(info["ApplicationPath"] == "Applications/App.app", "unexpected product")
    app = archive / "Products/Applications/App.app"
    metadata = load(app / "Info.plist")
    version = json.loads(Path("package.json").read_text())["version"]
    for data in (info, metadata):
        require(data["CFBundleIdentifier"] == bundle, "bundle ID")
        require(data["CFBundleShortVersionString"] == version, "version")
        require(data["CFBundleVersion"] == build, "build number")
    require(metadata["CFBundleSupportedPlatforms"] == ["iPhoneOS"], "not a device archive")
    require(metadata.get("NSCameraUsageDescription"), "camera permission")
    require(metadata.get("NSPhotoLibraryAddUsageDescription"), "photo add permission")
    require(not metadata.get("NSAppTransportSecurity", {}).get("NSAllowsArbitraryLoads"), "insecure HTTP")
    check_store_icon(Path("ios/App/App/Assets.xcassets/AppIcon.appiconset"))
    check_distribution_info(metadata)
    require(load(app / "PrivacyInfo.xcprivacy")["NSPrivacyTracking"] is False, "privacy manifest")
    for resource in ("public/index.html", "Assets.car", "capacitor.config.json"):
        require((app / resource).is_file(), resource)
    require(not (app / "embedded.mobileprovision").exists(), "unexpected provisioning profile")
    require(not any(f.suffix in (".p8", ".p12", ".pem", ".key") for f in app.rglob("*")), "key in bundle")
    executable = app / metadata["CFBundleExecutable"]
    subprocess.run(["xcrun", "lipo", str(executable), "-verify_arch", "arm64"], check=True)
    print(f"iOS device archive OK, arm64, version {version}, build {build}")
    print(f"AppIcon, compiled Info.plist and SDK checks passed ({metadata['DTSDKName']}).")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
