/**
 * Assembles the Power Platform ToolBox distribution into ./dist.
 * PPTB loads `main` (index.html) and `icon` relative to the dist root.
 *
 * SINGLE SOURCE OF TRUTH: the tri-mode app at
 *   ../webresource/prx3_UserSecurityRoleTableAccess.html
 * It uses window.dataverseAPI when running inside ToolBox, and same-origin / bearer-token
 * fetch as a Dataverse web resource or inside the XrmToolBox WebView2 plugin.
 *
 * There is no theme injection here: the HTML sets body[data-theme] at runtime from the user's
 * Light / Dark / System choice; System falls back to dark when body[data-host="pptb"], so
 * no build-time transform is needed.
 *
 * Run:  node build.js   (or npm run build)
 */
const fs = require("fs");
const path = require("path");

const root = __dirname;
const dist = path.join(root, "dist");
const srcHtml = path.join(root, "..", "webresource", "prx3_UserSecurityRoleTableAccess.html");
const srcIcon = path.join(root, "..", "icon.svg");

// icon file name must match the "icon" field in package.json (named after the tool)
// no spaces: a filename with them is legal but trips more tooling than it is worth
const ICON = "icon.svg";

if (!fs.existsSync(srcHtml)) throw new Error("Canonical HTML not found: " + srcHtml);

fs.mkdirSync(dist, { recursive: true });
const html = fs.readFileSync(srcHtml, "utf8");
fs.writeFileSync(path.join(dist, "index.html"), html, "utf8");
fs.copyFileSync(srcIcon, path.join(dist, ICON));

// npm only picks up README and LICENSE from the package directory, and ours live at the repo root -
// without these the published tarball has neither, so npmjs.com shows no readme and the installed tool
// folder carries no licence. Copies, so the repo root stays the single source of truth.
for (const f of ["README.md", "LICENSE"]) {
  fs.copyFileSync(path.join(root, "..", f), path.join(root, f));
}

// The Power Platform ToolBox registry rejects a package without npm-shrinkwrap.json
// ("structure_validation: npm-shrinkwrap.json is required but not found in the package").
// It embeds the version, so generate it here rather than hand-maintaining a file that would
// silently go stale on the next bump. This tool has no dependencies, so the shape is fixed.
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
fs.writeFileSync(path.join(root, "npm-shrinkwrap.json"), JSON.stringify({
  name: manifest.name,
  version: manifest.version,
  lockfileVersion: 3,
  requires: true,
  packages: { "": { name: manifest.name, version: manifest.version, license: manifest.license } }
}, null, 2) + "\n", "utf8");

console.log("Built dist/ from", path.relative(root, srcHtml));
console.log("  dist/index.html (" + html.length + " bytes), dist/" + ICON + ", README.md, LICENSE, npm-shrinkwrap.json");
