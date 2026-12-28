#!/usr/bin/env python3
"""Configure Android Gradle release signing from environment variables.

Expects at runtime (during Gradle build):
  PRINTSETU_KEYSTORE_PATH
  PRINTSETU_KEYSTORE_PASSWORD
  PRINTSETU_KEY_ALIAS
  PRINTSETU_KEY_PASSWORD
"""
from pathlib import Path
import re
import sys

if len(sys.argv) < 2:
    raise SystemExit("Usage: configure-signing.py <path/to/android/app/build.gradle>")

gradle_path = Path(sys.argv[1]).resolve()
if not gradle_path.is_file():
    raise SystemExit(f"Gradle file not found: {gradle_path}")

text = gradle_path.read_text(encoding="utf-8")

signing_block = """
    signingConfigs {
        printsetu {
            def ksPath = System.getenv("PRINTSETU_KEYSTORE_PATH")
            if (ksPath) {
                storeFile file(ksPath)
                storePassword System.getenv("PRINTSETU_KEYSTORE_PASSWORD")
                keyAlias System.getenv("PRINTSETU_KEY_ALIAS")
                keyPassword System.getenv("PRINTSETU_KEY_PASSWORD")
                enableV1Signing true
                enableV2Signing true
                enableV3Signing true
            }
        }
    }
"""

if "signingConfigs {" not in text and "printsetu {" not in text:
    if "buildTypes {" not in text:
        raise SystemExit("Could not find buildTypes block in build.gradle")
    text = text.replace("    buildTypes {", signing_block + "    buildTypes {", 1)

# Ensure release buildType uses printsetu signingConfig when keystore env is provided
def patch_release(m):
    body = m.group(1)
    if "signingConfig " in body:
        body = re.sub(
            r"signingConfig\s+[^\n]+",
            'signingConfig (System.getenv("PRINTSETU_KEYSTORE_PATH") ? signingConfigs.printsetu : null)',
            body,
            count=1,
        )
    else:
        body = '            signingConfig (System.getenv("PRINTSETU_KEYSTORE_PATH") ? signingConfigs.printsetu : null)\n' + body
    return f"release {{\n{body}\n        }}"

new_text, count = re.subn(r"release\s*\{\s*\n([\s\S]*?)\n\s*\}", patch_release, text, count=1)
if count == 0:
    raise SystemExit("Could not find release { ... } buildType in build.gradle")

gradle_path.write_text(new_text, encoding="utf-8")
print(f"PASS: Configured persistent release signing in {gradle_path}")
