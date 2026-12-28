package com.printsetu.updater;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

@CapacitorPlugin(name = "PrintSetuUpdater")
public class PrintSetuUpdaterPlugin extends Plugin {
    private static final String PREFS = "printsetu_updater";
    private static final String KEY_PENDING_VER = "pending_relaunch_version";

    private static String getCertSha256(PackageInfo pi) {
        try {
            if (pi == null) return "";
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pi.signingInfo != null) {
                sigs = pi.signingInfo.hasMultipleSigners()
                    ? pi.signingInfo.getApkContentsSigners()
                    : pi.signingInfo.getSigningCertificateHistory();
            } else {
                sigs = pi.signatures;
            }
            if (sigs == null || sigs.length == 0) return "";
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(sigs[0].toByteArray());
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    @SuppressWarnings("deprecation")
    private static int signingFlags() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? PackageManager.GET_SIGNING_CERTIFICATES
            : PackageManager.GET_SIGNATURES;
    }

    @PluginMethod
    public void getInstalledVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), signingFlags());
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String pending = sp.getString(KEY_PENDING_VER, "");
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? pi.getLongVersionCode() : pi.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionName", pi.versionName != null ? pi.versionName : "0.1.0");
            ret.put("versionCode", code);
            ret.put("packageName", ctx.getPackageName());
            ret.put("certSha256", getCertSha256(pi));
            ret.put("pendingRelaunchVersion", pending != null ? pending : "");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to read version: " + e.getMessage());
        }
    }

    @PluginMethod
    public void clearPendingRelaunch(PluginCall call) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().remove(KEY_PENDING_VER).apply();
        call.resolve();
    }

    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        boolean allowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            allowed = getContext().getPackageManager().canRequestPackageInstalls();
        }
        JSObject ret = new JSObject();
        ret.put("allowed", allowed);
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open install settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String apkUrl = call.getString("url", "");
        String targetVersion = call.getString("version", "");
        String fileName = call.getString("fileName", "printsetu-update.apk");
        String expectedSha = call.getString("sha256", "");

        if (apkUrl == null || !apkUrl.startsWith("https://")) {
            call.reject("Only HTTPS update URLs are allowed.");
            return;
        }
        String safeName = fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (!safeName.endsWith(".apk")) safeName = "printsetu-update.apk";
        final String finalName = safeName;

        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            JSObject ret = new JSObject();
            ret.put("needsPermission", true);
            ret.put("message", "Please allow 'Install unknown apps' for this app, then tap Update again.");
            call.resolve(ret);
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            File outFile = null;
            try {
                File dir = new File(ctx.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new IllegalStateException("Could not create updates cache folder.");
                }
                outFile = new File(dir, finalName);
                if (outFile.exists()) outFile.delete();

                // Follow HTTPS redirects cleanly (GitHub Releases redirects to CDN)
                String currentUrl = apkUrl;
                int redirects = 0;
                while (true) {
                    URL u = new URL(currentUrl);
                    if (!"https".equalsIgnoreCase(u.getProtocol())) {
                        throw new SecurityException("Blocked non-HTTPS redirect.");
                    }
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setInstanceFollowRedirects(false);
                    int code = conn.getResponseCode();
                    if (code >= 300 && code < 400 && redirects < 6) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null || loc.isEmpty()) throw new IllegalStateException("Empty redirect.");
                        currentUrl = loc;
                        redirects++;
                        continue;
                    }
                    if (code < 200 || code >= 300) {
                        throw new IllegalStateException("Download failed (HTTP " + code + ")");
                    }
                    break;
                }

                long total = conn.getContentLengthLong();
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(outFile)) {
                    byte[] buf = new byte[16384];
                    long downloaded = 0;
                    long lastEmit = 0;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                        md.update(buf, 0, n);
                        downloaded += n;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 120 || (total > 0 && downloaded == total)) {
                            lastEmit = now;
                            JSObject prog = new JSObject();
                            prog.put("downloaded", downloaded);
                            prog.put("total", total);
                            prog.put("percent", total > 0 ? Math.min(100, (int) ((downloaded * 100L) / total)) : -1);
                            notifyListeners("downloadProgress", prog);
                        }
                    }
                }

                byte[] digest = md.digest();
                StringBuilder hex = new StringBuilder();
                for (byte b : digest) hex.append(String.format("%02x", b));
                String actualSha = hex.toString();

                if (expectedSha != null && !expectedSha.trim().isEmpty()
                    && !actualSha.equalsIgnoreCase(expectedSha.trim())) {
                    outFile.delete();
                    throw new SecurityException("Downloaded APK failed SHA-256 integrity check.");
                }

                if (outFile.length() < 100000) {
                    outFile.delete();
                    throw new IllegalStateException("Downloaded APK is incomplete.");
                }

                // Compare signing certificate before launching Android package installer so users never hit a raw conflict dialog
                PackageManager pm = ctx.getPackageManager();
                String installedCert = getCertSha256(pm.getPackageInfo(ctx.getPackageName(), signingFlags()));
                PackageInfo archivePi = pm.getPackageArchiveInfo(outFile.getAbsolutePath(), signingFlags());
                String updateCert = getCertSha256(archivePi);
                if (!installedCert.isEmpty() && !updateCert.isEmpty() && !installedCert.equalsIgnoreCase(updateCert)) {
                    outFile.delete();
                    JSObject ret = new JSObject();
                    ret.put("started", false);
                    ret.put("signatureMismatch", true);
                    ret.put("installedCertSha256", installedCert);
                    ret.put("updateCertSha256", updateCert);
                    ret.put("message", "Installed app uses a different signing key. Download the APK in browser, uninstall the old build once, and install the new signed APK.");
                    call.resolve(ret);
                    return;
                }

                // Mark pending relaunch prompt when user returns after system install dialog
                ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_PENDING_VER, targetVersion != null ? targetVersion : "latest").apply();

                Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", outFile);
                Intent install = new Intent(Intent.ACTION_VIEW);
                install.setDataAndType(apkUri, "application/vnd.android.package-archive");
                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(install);

                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("sha256", actualSha);
                ret.put("sizeBytes", outFile.length());
                ret.put("relaunchRecommended", true);
                call.resolve(ret);
            } catch (Exception e) {
                if (outFile != null && outFile.exists()) outFile.delete();
                call.reject("Update failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void restartApp(PluginCall call) {
        try {
            Context ctx = getContext();
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().remove(KEY_PENDING_VER).apply();
            Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (launch == null) {
                call.reject("Could not resolve launch intent.");
                return;
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            ctx.startActivity(launch);
            call.resolve();
            new Thread(() -> {
                try { Thread.sleep(150); } catch (InterruptedException ignored) {}
                Runtime.getRuntime().exit(0);
            }).start();
        } catch (Exception e) {
            call.reject("Restart failed: " + e.getMessage());
        }
    }
}
