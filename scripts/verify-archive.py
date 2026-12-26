"""Check a device archive before any distribution credential becomes available."""
import json
from pathlib import Path
import plistlib
import subprocess
import sys


def require(condition, text):
    if not condition:
        raise SystemExit("Archive check failed: " + text)


def load(path):
    with path.open("rb") as file:
        return plistlib.load(file)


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
    require(metadata.get("CFBundleIcons", {}).get("CFBundlePrimaryIcon"), "missing app icon")
    require(load(app / "PrivacyInfo.xcprivacy")["NSPrivacyTracking"] is False, "privacy manifest")
    for resource in ("public/index.html", "Assets.car", "capacitor.config.json"):
        require((app / resource).is_file(), resource)
    require(not (app / "embedded.mobileprovision").exists(), "unexpected provisioning profile")
    require(not any(f.suffix in (".p8", ".p12", ".pem", ".key") for f in app.rglob("*")), "key in bundle")
    executable = app / metadata["CFBundleExecutable"]
    subprocess.run(["xcrun", "lipo", str(executable), "-verify_arch", "arm64"], check=True)
    print(f"iOS device archive OK, arm64, version {version}, build {build}")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
