#!/usr/bin/env python3
"""Patch Capacitor's freshly generated Android project with launcher icon aliases.

Runs after patch_android_insets.py and patch_android_config_export.py. This is
necessary because GitHub Actions creates the Android project on every APK build.
"""
from pathlib import Path
import re
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)
A = lambda name: "{" + ANDROID_NS + "}" + name
ALIASES = (
    ("LauncherAnime", "ic_launcher", True),
    ("LauncherClassic", "ic_launcher_classic", False),
    ("LauncherOpenWrt", "ic_launcher_openwrt", False),
    ("LauncherFigurine", "ic_launcher_figurine_cutout", False),
)
PACKAGE_RE = re.compile(r"^\s*package\s+([\w.]+);", re.M)


def install_icon_resources(base, native, package, application, alias):
    """Expose one icon to compatible pickers, without adding a launcher entry."""
    # Tusi IconSources.installedPacks queries this action. Only the figurine
    # alias advertises it, so selecting any other preset disables discovery.
    discovery = ET.SubElement(alias, "intent-filter")
    ET.SubElement(discovery, "action", {A("name"): "org.adw.ActivityStarter.THEMES"})
    ET.SubElement(discovery, "category", {A("name"): "android.intent.category.DEFAULT"})

    name = "xxwrt_figurine"
    component = f"ComponentInfo{{{package}/{package}{alias.get(A('name'))}}}"
    mapping = ET.Element("resources")
    ET.SubElement(mapping, "item", component=component, drawable=name)
    catalog = ET.Element("resources")
    ET.SubElement(catalog, "item", name="XX-WRT 拟物无边框", drawable=name)
    for folder in (base / "res/xml", base / "assets"):
        folder.mkdir(parents=True, exist_ok=True)
        for index, data in (("appfilter", mapping), ("drawable", catalog)):
            ET.ElementTree(data).write(folder / f"{index}.xml", encoding="utf-8", xml_declaration=True)

    # Give pickers the original transparent drawable directly, without a
    # launcher mask, wrapper or density-dependent downsampling.
    art = base / "res/drawable-nodpi" / f"{name}.webp"
    art.parent.mkdir(parents=True, exist_ok=True)
    art.write_bytes((ROOT / "assets/icons/router-figurine.webp").read_bytes())
    for path in ("layout/router_icon_widget.xml", "xml/router_icon_widget_info.xml"):
        dest = base / "res" / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes((native / "res" / path).read_bytes())
    receiver = ET.SubElement(application, "receiver", {
        A("name"): ".RouterIconWidget", A("exported"): "false",
        A("label"): "XX-WRT 透明图标",
    })
    intent = ET.SubElement(receiver, "intent-filter")
    ET.SubElement(intent, "action", {A("name"): "android.appwidget.action.APPWIDGET_UPDATE"})
    ET.SubElement(receiver, "meta-data", {
        A("name"): "android.appwidget.provider", A("resource"): "@xml/router_icon_widget_info",
    })


def patch(android=ROOT / "android", native=ROOT / "native"):
    base = android / "app/src/main"
    main_path = next(iter((base / "java").glob("**/MainActivity.java")), None)
    if main_path is None:
        raise RuntimeError("Generated MainActivity.java was not found")
    java = main_path.read_text(encoding="utf-8")
    match = PACKAGE_RE.search(java)
    registration = "registerPlugin(ConfigFileExportPlugin.class);"
    registrations = (
        "registerPlugin(LauncherIconPlugin.class);",
        "registerPlugin(WaterMotionPlugin.class);",
    )
    if not match or registration not in java:
        raise RuntimeError("Android plugin registration anchor was not found")
    if any(item in java for item in registrations):
        raise RuntimeError("Native plugins are already installed")
    native_path = main_path.with_name("LauncherIconPlugin.java")
    water_path = main_path.with_name("WaterMotionPlugin.java")
    for filename, destination in (
        ("LauncherIconPlugin.java", native_path),
        ("WaterMotionPlugin.java", water_path),
        ("RouterIconWidget.java", main_path.with_name("RouterIconWidget.java")),
    ):
        source = (native / filename).read_text(encoding="utf-8")
        if not source.startswith("package __PACKAGE__;"):
            raise RuntimeError("Native plugin package marker missing: " + filename)
        destination.write_text(
            source.replace("package __PACKAGE__;", f"package {match.group(1)};"),
            encoding="utf-8"
        )
    main_path.write_text(
        java.replace(registration, registration + "\n        " + "\n        ".join(registrations), 1),
        encoding="utf-8"
    )

    manifest = base / "AndroidManifest.xml"
    root = ET.parse(manifest).getroot()
    application = root.find("application")
    if application is None:
        raise RuntimeError("Android application was not found in manifest")
    activities = [item for item in application.findall("activity") if
                  item.get(A("name"), "").endswith(".MainActivity")]
    if len(activities) != 1:
        raise RuntimeError("Expected a unique MainActivity for launcher alias patch")
    activity = activities[0]
    launcher_filters = [item for item in activity.findall("intent-filter")
                        if any(action.get(A("name")) == "android.intent.action.MAIN"
                               for action in item.findall("action"))
                        and any(category.get(A("name")) == "android.intent.category.LAUNCHER"
                                for category in item.findall("category"))]
    if len(launcher_filters) != 1:
        raise RuntimeError("Expected exactly one generated MAIN/LAUNCHER intent filter")
    activity.remove(launcher_filters[0])
    for name, drawable, enabled in ALIASES:
        alias = ET.SubElement(application, "activity-alias", {
            A("name"): "." + name, A("targetActivity"): activity.get(A("name")),
            A("enabled"): "true" if enabled else "false",
            A("exported"): "true",
            A("icon"): "@mipmap/" + drawable,
            A("label"): "@string/app_name",
        })
        if name == "LauncherFigurine":
            alias.set(A("roundIcon"), "@mipmap/" + drawable)
        intent = ET.SubElement(alias, "intent-filter")
        ET.SubElement(intent, "action", {A("name"): "android.intent.action.MAIN"})
        ET.SubElement(intent, "category", {A("name"): "android.intent.category.LAUNCHER"})
        if name == "LauncherFigurine":
            install_icon_resources(base, native, match.group(1), application, alias)
    ET.ElementTree(root).write(manifest, encoding="utf-8", xml_declaration=True)
    return (main_path, native_path, manifest)


if __name__ == "__main__":
    for path in patch():
        print("Patched Android launcher icon aliases:", path)
