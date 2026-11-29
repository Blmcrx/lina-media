const { app, BrowserWindow, protocol, net, shell } = require("electron");
const path = require("path");
const { pathToFileURL } = require("url");

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const APP_DIR = path.join(__dirname, "app");
const ORIGIN = "app://lina";

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null;

  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  const isInternal = (url) => url.startsWith(ORIGIN + "/") || url === ORIGIN;

  function createWindow() {
    win = new BrowserWindow({
      width: 420,
      height: 820,
      minWidth: 380,
      minHeight: 600,
      resizable: true,
      title: "Lina Autopilot",
      autoHideMenuBar: true,
      icon: path.join(__dirname, "build", "icon.png"),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setMenuBarVisibility(false);

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
      if (!isInternal(url)) {
        e.preventDefault();
        if (/^https?:/i.test(url)) shell.openExternal(url);
      }
    });
    win.on("page-title-updated", (e) => e.preventDefault());
    win.on("closed", () => { win = null; });
    win.loadURL(ORIGIN + "/index.html");
  }

  app.whenReady().then(() => {
    protocol.handle("app", (request) => {
      const { pathname } = new URL(request.url);
      let rel = decodeURIComponent(pathname);
      if (rel === "/" || rel === "") rel = "/index.html";
      const file = path.normalize(path.join(APP_DIR, rel));
      if (file !== APP_DIR && !file.startsWith(APP_DIR + path.sep)) {
        return new Response("Forbidden", { status: 403 });
      }
      return net.fetch(pathToFileURL(file).toString());
    });
    createWindow();
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on("window-all-closed", () => app.quit());
}
