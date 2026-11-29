const fs = require("fs");
const path = require("path");
const src = path.join(__dirname, "..", "..", "app");
const dest = path.join(__dirname, "..", "app");
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(src, dest, { recursive: true });
console.log("Copied", src, "->", dest);
