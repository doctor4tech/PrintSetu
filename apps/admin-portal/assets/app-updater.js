// PrintSetu shared in-app updater & Relaunch modal (Android native Capacitor plugin + Web/PWA fallback)
(function () {
  function getNativePlugin() {
    try {
      return window.Capacitor?.Plugins?.PrintSetuUpdater || null;
    } catch {
      return null;
    }
  }

  function ensureModalStyles() {
    if (document.getElementById("ps-upd-style")) return;
    const style = document.createElement("style");
    style.id = "ps-upd-style";
    style.textContent = `
      .ps-relaunch-bg{position:fixed;inset:0;z-index:9999;background:rgba(12,23,38,.68);backdrop-filter:blur(4px);display:grid;place-items:center;padding:18px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
      .ps-relaunch-card{width:100%;max-width:400px;background:#fff;color:#0f172a;border-radius:18px;padding:22px;box-shadow:0 24px 64px rgba(0,0,0,.35);text-align:center}
      .ps-relaunch-card h3{margin:6px 0 6px;font-size:18px}
      .ps-relaunch-card p{margin:0 0 16px;font-size:13.5px;color:#475569;line-height:1.45}
      .ps-relaunch-acts{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
      .ps-rbtn{border:0;border-radius:10px;padding:10px 16px;font:inherit;font-size:14px;font-weight:700;cursor:pointer}
      .ps-rbtn.primary{background:#16a34a;color:#fff}
      .ps-rbtn.sec{background:#e2e8f0;color:#0f172a}
      .ps-prog-wrap{width:100%;height:9px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin:8px 0}
      .ps-prog-bar{height:100%;width:0%;background:linear-gradient(90deg,#087ab7,#16a34a);transition:width .18s ease}
    `;
    document.head.appendChild(style);
  }

  function showRelaunchModal({ title = "Update Ready — Relaunch App", message = "Please relaunch PrintSetu now to finish applying the update.", primaryText = "↻ Relaunch App", secondaryText = "Later", onRelaunch, onLater } = {}) {
    ensureModalStyles();
    document.getElementById("ps-relaunch-modal")?.remove();
    const bg = document.createElement("div");
    bg.id = "ps-relaunch-modal";
    bg.className = "ps-relaunch-bg";
    bg.innerHTML = `
      <div class="ps-relaunch-card" role="dialog" aria-modal="true">
        <div style="font-size:34px;line-height:1">🚀</div>
        <h3></h3>
        <p></p>
        <div class="ps-relaunch-acts">
          <button type="button" class="ps-rbtn sec" id="ps-rl-later"></button>
          <button type="button" class="ps-rbtn primary" id="ps-rl-now"></button>
        </div>
      </div>`;
    bg.querySelector("h3").textContent = title;
    bg.querySelector("p").textContent = message;
    const laterBtn = bg.querySelector("#ps-rl-later");
    const nowBtn = bg.querySelector("#ps-rl-now");
    laterBtn.textContent = secondaryText;
    nowBtn.textContent = primaryText;

    laterBtn.onclick = () => {
      bg.remove();
      if (typeof onLater === "function") onLater();
      else getNativePlugin()?.clearPendingRelaunch?.().catch(() => {});
    };
    nowBtn.onclick = () => {
      nowBtn.disabled = true;
      nowBtn.textContent = "Relaunching…";
      if (typeof onRelaunch === "function") return onRelaunch();
      const plugin = getNativePlugin();
      if (plugin?.restartApp) {
        plugin.restartApp().catch(() => location.reload());
      } else {
        location.reload();
      }
    };
    document.body.appendChild(bg);
  }

  function showPermissionModal(onOpenSettings) {
    showRelaunchModal({
      title: "Allow App Updates",
      message: "To install updates inside this app, enable 'Install unknown apps' on the next screen, then return and tap Update again.",
      primaryText: "Open Settings",
      secondaryText: "Cancel",
      onRelaunch: () => {
        document.getElementById("ps-relaunch-modal")?.remove();
        onOpenSettings?.();
      },
      onLater: () => {},
    });
  }

  async function fetchSha256(shaUrl) {
    if (!shaUrl) return "";
    try {
      const r = await fetch(shaUrl + (shaUrl.includes("?") ? "&" : "?") + "t=" + Date.now());
      if (!r.ok) return "";
      const txt = (await r.text()).trim();
      const h = txt.split(/\s+/)[0] || "";
      return /^[a-f0-9]{64}$/i.test(h) ? h.toLowerCase() : "";
    } catch {
      return "";
    }
  }

  async function downloadAndInstallApk({ url, sha256Url, version, fileName, onProgress, onStatus } = {}) {
    const plugin = getNativePlugin();
    if (!plugin?.downloadAndInstallApk) {
      // Web / browser fallback
      window.open(url, "_blank", "noopener");
      showRelaunchModal({
        title: "Download Started",
        message: "Once the update finishes installing, relaunch or reload the app.",
        primaryText: "↻ Reload App",
        secondaryText: "Close",
        onRelaunch: () => location.reload(),
        onLater: () => {},
      });
      return { fallback: true };
    }

    onStatus?.("Verifying update checksum…");
    const sha256 = await fetchSha256(sha256Url);
    let listener = null;
    try {
      if (plugin.addListener) {
        listener = await plugin.addListener("downloadProgress", (p) => {
          onProgress?.(p);
        });
      }
      onStatus?.("Downloading update inside app…");
      const res = await plugin.downloadAndInstallApk({
        url,
        version: String(version || ""),
        fileName: fileName || "printsetu-update.apk",
        sha256,
      });
      if (res?.needsPermission) {
        onStatus?.("Permission required: allow 'Install unknown apps'.");
        showPermissionModal(() => plugin.openInstallPermissionSettings?.());
        return res;
      }
      if (res?.signatureMismatch) {
        onStatus?.("One-time reinstall needed: installed build uses an older signing key.");
        showRelaunchModal({
          title: "One-Time Upgrade Required",
          message: "Your current app uses an older test signing key, so Android blocks overwriting it directly. Tap 'Download APK' to save the new signed release in your browser, uninstall the old app once, and install the new APK. Every future update will install smoothly inside the app with zero conflicts.",
          primaryText: "⬇ Download APK",
          secondaryText: "Close",
          onRelaunch: () => {
            document.getElementById("ps-relaunch-modal")?.remove();
            window.open(url, "_blank", "noopener");
          },
          onLater: () => {},
        });
        return res;
      }
      if (res?.started) {
        onProgress?.({ percent: 100 });
        onStatus?.("Installer opened! Confirm install, then relaunch the app.");
        showRelaunchModal({
          title: "Update Downloaded",
          message: `After confirming the Android install dialog for v${version || "latest"}, tap Relaunch App to start the updated version.`,
          primaryText: "↻ Relaunch App",
          secondaryText: "Later",
        });
      }
      return res;
    } finally {
      listener?.remove?.();
    }
  }

  function cmpVer(a, b) {
    const pa = String(a || "0").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
    const pb = String(b || "0").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
    return 0;
  }

  function checkPendingRelaunch() {
    const plugin = getNativePlugin();
    if (!plugin?.getInstalledVersion) return;
    plugin.getInstalledVersion().then((info) => {
      const pending = info?.pendingRelaunchVersion || "";
      if (pending) {
        showRelaunchModal({
          title: "Update Complete — Relaunch App?",
          message: `Running v${info.versionName || ""}. Tap Relaunch App to reload everything cleanly with the latest update (${pending}).`,
          primaryText: "↻ Relaunch App",
          secondaryText: "Later",
        });
      }
    }).catch(() => {});
  }

  window.PrintSetuUpdaterClient = {
    isNative: () => Boolean(getNativePlugin()),
    getInstalledVersion: () => getNativePlugin()?.getInstalledVersion?.() || Promise.resolve(null),
    downloadAndInstallApk,
    restartApp: () => getNativePlugin()?.restartApp?.() || location.reload(),
    showRelaunchModal,
    ensureModalStyles,
    cmpVer,
    checkPendingRelaunch,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(checkPendingRelaunch, 600));
  } else {
    setTimeout(checkPendingRelaunch, 600);
  }
})();
