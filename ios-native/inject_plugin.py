#!/usr/bin/env python3
"""
Injects ios-native/SkiSensorsPlugin.swift into the Capacitor iOS App target
and wires Main.storyboard to SkiBridgeViewController with zero external dependencies.
"""

from pathlib import Path

app_delegate = Path("ios/App/App/AppDelegate.swift")
plugin_src = Path("ios-native/SkiSensorsPlugin.swift")
storyboard = Path("ios/App/App/Base.lproj/Main.storyboard")

orig_code = app_delegate.read_text(encoding="utf-8")
plugin_code = plugin_src.read_text(encoding="utf-8")

if "class SkiSensorsPlugin" not in orig_code:
    extra_imports = [
        "import Foundation",
        "import CoreLocation",
        "import CoreMotion",
        "import AVFoundation",
        "import Speech",
    ]
    plugin_body_lines = [
        line for line in plugin_code.splitlines()
        if not line.strip().startswith("import ")
    ]
    merged = (
        "\n".join(extra_imports)
        + "\n"
        + orig_code.rstrip()
        + "\n\n// MARK: - Injected SkiPulse Native Plugin\n\n"
        + "\n".join(plugin_body_lines)
        + "\n"
    )
    app_delegate.write_text(merged, encoding="utf-8")
    print("Injected SkiSensorsPlugin into AppDelegate.swift")

if storyboard.exists():
    sb = storyboard.read_text(encoding="utf-8")
    sb_updated = sb.replace(
        'customClass="CAPBridgeViewController" customModule="Capacitor"',
        'customClass="SkiBridgeViewController" customModule="App" customModuleProvider="target"',
    )
    storyboard.write_text(sb_updated, encoding="utf-8")
    print("Wired Main.storyboard -> SkiBridgeViewController")
