"""Regression checks for Android launcher aliases and archived icon assets."""
from pathlib import Path
import base64
import hashlib
import tempfile
import unittest
import xml.etree.ElementTree as ET

from patch_android_launcher_icons import patch, A

ROOT = Path(__file__).resolve().parents[1]
DIGESTS = {
    "xxwrtm-classic": "1876c0783157698b4eeeb0f540196d348e2301897776688d6c61b02cf730e6f9",
    "openwrt-brand": "d68692131e9935d8e68e96d2b83cdad24cdc99fc18cee20ae149b1993ec4c840",
}


class LauncherIconPatcherTest(unittest.TestCase):
    def test_archived_presets_have_exact_expected_binary_hashes(self):
        for name, sha in DIGESTS.items():
            with self.subTest(name=name):
                source = ROOT / "assets/icons" / (name + ".png.b64")
                raw = base64.b64decode(source.read_text().strip(), validate=True)
                self.assertTrue(raw.startswith(bytes([137,80,78,71,13,10,26,10])))
                self.assertEqual(hashlib.sha256(raw).hexdigest(), sha)

    def test_figurine_is_the_bundled_transparent_webp(self):
        raw = (ROOT / "assets/icons/router-figurine.webp").read_bytes()
        self.assertEqual(raw[8:16], b"WEBPVP8X")
        self.assertTrue(raw[20] & 0x10, "WebP alpha channel is required")
        self.assertEqual(hashlib.sha256(raw).hexdigest(),
                         "461f04ded959f8ebe3dec657ca21e946b33af2745871b754a26c373ac40ae010")

    def test_launcher_aliases_replace_only_default_main_launcher(self):
        with tempfile.TemporaryDirectory() as tmp:
            native = Path(tmp) / "android"
            src = native / "app/src/main"
            main = src / "java/com/lmdbot/xxwrt/materialpreview/MainActivity.java"
            main.parent.mkdir(parents=True)
            main.write_text(
                "package com.lmdbot.xxwrt.materialpreview;\n"
                "public class MainActivity { void onCreate() { "
                "registerPlugin(ConfigFileExportPlugin.class); } }",
                encoding="utf-8"
            )
            manifest = src / "AndroidManifest.xml"
            manifest.write_text(
                '<?xml version="1.0" encoding="utf-8"?>\n'
                '<manifest xmlns:android="http://schemas.android.com/apk/res/android">'
                '<application><activity android:name=".MainActivity" android:exported="true">'
                '<intent-filter><action android:name="android.intent.action.MAIN"/>'
                '<category android:name="android.intent.category.LAUNCHER"/></intent-filter>'
                '<intent-filter><action android:name="some.other.ACTION"/></intent-filter>'
                '</activity></application></manifest>',
                encoding="utf-8"
            )
            paths = patch(native, ROOT / "native")
            self.assertEqual(len(paths), 3)
            self.assertIn("registerPlugin(LauncherIconPlugin.class);", main.read_text())
            self.assertIn("registerPlugin(WaterMotionPlugin.class);", main.read_text())
            self.assertIn("@CapacitorPlugin(name = \"WaterMotion\")",
                          main.with_name("WaterMotionPlugin.java").read_text())
            self.assertIn("@CapacitorPlugin(name = \"LauncherIcon\")",
                          main.with_name("LauncherIconPlugin.java").read_text())
            tree = ET.parse(manifest)
            application = tree.getroot().find("application")
            aliases = application.findall("activity-alias")
            self.assertEqual(len(aliases), 4)
            self.assertEqual([a.get(A("name")) for a in aliases],
                             [".LauncherAnime", ".LauncherClassic", ".LauncherOpenWrt", ".LauncherFigurine"])
            self.assertEqual([a.get(A("enabled")) for a in aliases], ["true","false","false","false"])
            self.assertEqual([a.get(A("icon")) for a in aliases],
                             ["@mipmap/ic_launcher","@mipmap/ic_launcher_classic",
                              "@mipmap/ic_launcher_openwrt","@mipmap/ic_launcher_figurine_cutout"])
            self.assertEqual(aliases[-1].get(A("roundIcon")), aliases[-1].get(A("icon")))
            self.assertEqual(application.find("activity").findall("intent-filter")[0]
                             .find("action").get(A("name")), "some.other.ACTION")
            for alias in aliases:
                launch = alias.find("intent-filter")
                self.assertEqual(launch.find("action").get(A("name")), "android.intent.action.MAIN")
                self.assertEqual(launch.find("category").get(A("name")), "android.intent.category.LAUNCHER")
            # Follow Tusi IconSources: resolve the theme action, parse the
            # component mapping and load the named drawable without a wrapper.
            theme = "org.adw.ActivityStarter.THEMES"
            providers = [a for a in aliases if any(
                x.get(A("name")) == theme for x in a.findall("intent-filter/action"))]
            self.assertEqual(providers, [aliases[-1]])
            package = "com.lmdbot.xxwrt.materialpreview"
            for index in ("appfilter", "drawable"):
                xml = src / "res/xml" / (index + ".xml")
                self.assertEqual(xml.read_bytes(), (src / "assets" / xml.name).read_bytes())
                items = ET.parse(xml).findall("item")
                self.assertEqual(len(items), 1)
                self.assertEqual(items[0].get("drawable"), "xxwrt_figurine")
                if index == "appfilter":
                    self.assertEqual(items[0].get("component"),
                                     f"ComponentInfo{{{package}/{package}.LauncherFigurine}}")
            self.assertEqual((src / "res/drawable-nodpi/xxwrt_figurine.webp").read_bytes(),
                             (ROOT / "assets/icons/router-figurine.webp").read_bytes())
            receiver = application.find("receiver")
            self.assertEqual(receiver.get(A("exported")), "false")
            self.assertEqual(receiver.get(A("name")), ".RouterIconWidget")
            self.assertEqual(receiver.find("meta-data").get(A("resource")), "@xml/router_icon_widget_info")
            info = ET.parse(src / "res/xml/router_icon_widget_info.xml").getroot()
            self.assertEqual([info.get(A(k)) for k in ("targetCellWidth", "targetCellHeight")], ["1", "1"])
            self.assertEqual(info.get(A("updatePeriodMillis")), "0")
            view = ET.parse(src / "res/layout/router_icon_widget.xml").getroot()
            self.assertEqual(view.get(A("src")), "@drawable/xxwrt_figurine")
            self.assertEqual(view.get(A("background")), "@android:color/transparent")
            self.assertIn("MainActivity.class", main.with_name("RouterIconWidget.java").read_text())
            with self.assertRaises(RuntimeError):
                patch(native, ROOT / "native")


if __name__ == "__main__":
    unittest.main()
