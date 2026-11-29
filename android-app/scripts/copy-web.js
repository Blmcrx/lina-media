const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const src = path.join(root, "..", "app");
const www = path.join(root, "www");
fs.rmSync(www, { recursive: true, force: true });
fs.cpSync(src, www, { recursive: true });
fs.copyFileSync(path.join(root, "web-shim.js"), path.join(www, "web-shim.js"));
const f = path.join(www, "index.html");
let h = fs.readFileSync(f, "utf8");
if (!h.includes("web-shim.js")) {
  const tag = '<script src="web-shim.js"></script>';
  h = /<\/head>/i.test(h) ? h.replace(/<\/head>/i, tag + "\n</head>") : tag + h;
  fs.writeFileSync(f, h);
}
console.log("www ready");
