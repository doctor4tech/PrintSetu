#!/usr/bin/env python3
"""Patch a generated Capacitor Android project with PrintSetuUpdaterPlugin,
FileProvider, REQUEST_INSTALL_PACKAGES permission, and MainActivity registration."""
from pathlib import Path
import re
import shutil
import sys

if len(sys.argv) < 2:
    raise SystemExit("Usage: patch-android-updater.py <android_app_dir>")

app_dir = Path(sys.argv[1]).resolve()
shared = Path(__file__).resolve().parent
android_main = app_dir / "android/app/src/main"

if not android_main.is_dir():
    raise SystemExit(f"Missing Android project at {android_main}")

# 1. Copy PrintSetuUpdaterPlugin.java
plugin_dst = android_main / "java/com/printsetu/updater/PrintSetuUpdaterPlugin.java"
plugin_dst.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(shared / "PrintSetuUpdaterPlugin.java", plugin_dst)

# 2. Copy file_paths.xml
xml_dst = android_main / "res/xml/file_paths.xml"
xml_dst.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(shared / "file_paths.xml", xml_dst)

# 3. Patch AndroidManifest.xml (REQUEST_INSTALL_PACKAGES + FileProvider)
manifest_path = android_main / "AndroidManifest.xml"
manifest = manifest_path.read_text(encoding="utf-8")
if "android.permission.REQUEST_INSTALL_PACKAGES" not in manifest:
    manifest = manifest.replace(
        "<application",
        '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n    <application',
        1,
    )
if "androidx.core.content.FileProvider" not in manifest:
    provider = """
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
"""
    manifest = manifest.replace("</application>", provider + "    </application>", 1)
manifest_path.write_text(manifest, encoding="utf-8")

# 4. Register PrintSetuUpdaterPlugin + native back-button handler inside MainActivity.java
activities = list((android_main / "java").rglob("MainActivity.java"))
if not activities:
    raise SystemExit("MainActivity.java not found under android/app/src/main/java")
act_path = activities[0]
act = act_path.read_text(encoding="utf-8")

if "PrintSetuUpdaterPlugin" not in act:
    act = act.replace(
        "import com.getcapacitor.BridgeActivity;",
        """import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebBackForwardList;
import android.webkit.WebHistoryItem;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.printsetu.updater.PrintSetuUpdaterPlugin;""",
        1,
    )
    insets_code = """registerPlugin(PrintSetuUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        int sysBarColor = Color.parseColor("#0c1726");
        getWindow().setStatusBarColor(sysBarColor);
        getWindow().setNavigationBarColor(sysBarColor);
        getWindow().getDecorView().setBackgroundColor(sysBarColor);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (ic != null) {
            ic.setAppearanceLightStatusBars(false);
            ic.setAppearanceLightNavigationBars(false);
        }
        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(sysBarColor);
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentView);
        }
        installPrintSetuBackHandler();"""
    if "onCreate(Bundle" in act:
        act = re.sub(r"super\.onCreate\([^)]*\);", insets_code, act, count=1)
    else:
        act = re.sub(
            r"(class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)",
            f"\\1\n    @Override\n    public void onCreate(Bundle savedInstanceState) {{\n        {insets_code}\n    }}",
            act,
            count=1,
        )

if "private void installPrintSetuBackHandler()" not in act:
    back_method = """
    private long lastBackPressMs = 0L;

    private boolean canNavigateBackSafely(WebView webView) {
        if (webView == null || !webView.canGoBack()) return false;
        String currentUrl = webView.getUrl() != null ? webView.getUrl() : "";
        WebBackForwardList list = webView.copyBackForwardList();
        int idx = list.getCurrentIndex();
        if (idx <= 0) return false;
        WebHistoryItem prev = list.getItemAtIndex(idx - 1);
        String prevUrl = prev != null && prev.getUrl() != null ? prev.getUrl() : "";
        // Standalone Shop/Admin APKs redirect from root index.html into shop.html/super-admin.html;
        // never navigate back into the redirect stub or it causes an infinite loop.
        if (currentUrl.contains("standalone=1")) {
            String prevPath = prevUrl.split("\\\\?")[0].split("#")[0];
            if (prevPath.endsWith("://localhost/") || prevPath.endsWith("://localhost/index.html") || prevPath.endsWith("/www/index.html")) {
                return false;
            }
        }
        return true;
    }

    private void installPrintSetuBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                    return;
                }
                final String js = "(function(){try{"
                    + "var rm=document.getElementById('ps-relaunch-modal');"
                    + "if(rm){var lb=document.getElementById('ps-rl-later');if(lb){lb.click();return 'HANDLED';}rm.remove();return 'HANDLED';}"
                    + "if(typeof window.__printsetuHandleBack==='function'){return window.__printsetuHandleBack()?'HANDLED':'UNHANDLED';}"
                    + "}catch(e){}return 'NO_HANDLER';})();";
                webView.evaluateJavascript(js, value -> {
                    if ("\\"HANDLED\\"".equals(value)) {
                        lastBackPressMs = 0L;
                        return;
                    }
                    if (canNavigateBackSafely(webView)) {
                        lastBackPressMs = 0L;
                        webView.goBack();
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackPressMs < 2000L) {
                        finish();
                    } else {
                        lastBackPressMs = now;
                        Toast.makeText(MainActivity.this, "Press back again to exit", Toast.LENGTH_SHORT).show();
                    }
                });
            }
        });
    }
"""
    last_brace = act.rfind("}")
    if last_brace != -1:
        act = act[:last_brace] + back_method + "}\n"

act_path.write_text(act, encoding="utf-8")

print(f"PASS: Patched Android updater plugin & back handler into {app_dir.name} ({act_path.name})")
