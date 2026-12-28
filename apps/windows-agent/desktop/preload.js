// Sandbox-safe preload bridge for PrintSetu desktop shell.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("PrintSetuDesktop", {
  isDesktop: () => true,
  getAppInfo: () => ipcRenderer.invoke("printsetu:get-app-info"),
  getLocalPortalUrl: () => ipcRenderer.invoke("printsetu:get-local-portal-url"),
  openExternal: (url) => ipcRenderer.invoke("printsetu:open-external", String(url || "")),
  downloadAndInstallUpdate: (url, options = {}) =>
    ipcRenderer.invoke("printsetu:download-and-install-update", {
      url: String(url || ""),
      expectedSize: Number(options.expectedSize || 0),
      expectedSha256: String(options.expectedSha256 || ""),
    }),
  onDownloadProgress: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, detail) => callback(detail || {});
    ipcRenderer.on("printsetu:update-progress", handler);
    return () => ipcRenderer.removeListener("printsetu:update-progress", handler);
  },
});
