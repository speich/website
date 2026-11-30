// Build production libraries for speich.net with Bun.
// Copies direct dependencies from node_modules into the library folder and
// minifies them in place. Nothing is bundled: AMD define() dependency paths
// are preserved (external: ["*"]), so the dojo loader resolves modules at
// runtime, loading each module only when needed (load on demand).
//
// Run inside the assets container:
//   docker compose -f ../frankenphp/docker-compose.yml exec -T \
//     --workdir /app/speich.net/library assets bun run build

import { rmSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";

// =========================================================
// HELPERS
// =========================================================

// Recursively copy files matching a glob, stripping leading path segments
// and skipping ignored paths/extensions. Replaces esbuild's copy loaders.
async function copy(pattern, outDir, stripCount = 0, ignorePaths = [], ignoreExts = []) {
    const glob = new Bun.Glob(pattern);
    let count = 0;
    for await (const file of glob.scan()) {
        if (ignorePaths.some((ignore) => file.includes(ignore))) continue;
        if (ignoreExts.some((ext) => file.endsWith(ext))) continue;

        // Strip the leading directories (e.g., node_modules/dojo/ -> dojo/)
        const strippedPath = file.split("/").slice(stripCount).join("/");
        const dest = join(outDir, strippedPath);

        mkdirSync(dirname(dest), { recursive: true });
        await Bun.write(dest, Bun.file(file));
        count++;
    }
    console.log(`  ${pattern}: ${count} files`);
    return count;
}

// Collect all files under a directory matching an extension.
function collect(dir, ext) {
    const glob = new Bun.Glob(`${dir}/**/*${ext}`);
    return [...glob.scanSync()];
}

// Bun 1.4's CSS parser rejects the IE6/7 "*prop:" / "#prop:" hacks found in
// dojo/dijit stylesheets, and also trailing commas in selector lists
// (".foo, {") as shipped in dojox resources. Both are invalid/dead CSS that
// browsers ignore; strip them before minifying.
function sanitizeCss(files) {
    for (const file of files) {
        const css = readFileSync(file, "utf8");
        const stripped = css
            .replace(/^[\t ]*[*#][a-zA-Z-]+[\t ]*:.*$\n?/gm, "")
            .replace(/,\s*\{/g, "{");
        if (stripped !== css) Bun.write(file, stripped);
    }
}

// =========================================================
// 1. CLEANUP (Replaces rimraf)
// =========================================================
console.log("🧹 Cleaning old directories...");

const dirsToClean = [
    "dgrid", "dojo", "jquery", "photoswipe", "prismjs", "put-selector",
    "remoteFileExplorer", "xstyle", "speich.net/DialogConfirm"
];

for (const dir of dirsToClean) {
    rmSync(dir, { recursive: true, force: true });
}

// =========================================================
// 2. COPY ASSETS (Replaces copyfiles)
// =========================================================
console.log("📂 Copying and restructuring node_modules...");

await Promise.all([
    // Custom single file copies
    Bun.write("speich.net/DialogConfirm/DialogConfirm.js", Bun.file("node_modules/dialog-confirm/DialogConfirm.js")),
    Bun.write("tinyamd.min.js", Bun.file("node_modules/tinyamd/tinyamd.min.js")),

    // Deep directory copies with stripping and exclusions.
    // Ignored paths keep dev cruft (tests, demos, benchmarks) off the
    // production server; ignored extensions drop .md docs, package.json
    // metadata, sources and build tooling not needed at runtime.
    copy("node_modules/dgrid/**/*", "dgrid", 2, ["/test/", "/demos/", "/doc/"], [".md", ".json", ".swf"]),
    copy("node_modules/dojo/**/*", "dojo/dojo", 2, ["/tests/", "/testsDOH/", "/demos/", "/_firebug/", "tests.js"], [".md", ".json"]),
    copy("node_modules/dijit/**/*", "dojo/dijit", 2, ["/tests/", "/bench/"], [".md", ".json", ".less"]),
    copy("node_modules/dojox/**/*", "dojo/dojox", 2, ["/tests/", "/testsDOH/", "/demos/", "/testing/"], [".md", ".json", ".less"]),
    copy("node_modules/jquery/dist/*", "jquery", 3, [], [".map"]),
    copy("node_modules/photoswipe/dist/**/*", "photoswipe", 3, [], [".map"]),
    // typeahead: photo.js imports from .../package/dist/... (legacy path layout)
    copy("node_modules/typeahead-standalone/dist/**/*", "typeahead-standalone/package/dist", 3, [], [".map", ".d.ts"]),
    copy("node_modules/prismjs/**/*", "prismjs", 2, [], [".md", ".map"]),
    copy("node_modules/remoteFileExplorer/**/*", "remoteFileExplorer", 2, [], [".md", ".json"]),
    copy("node_modules/xstyle/**/*", "xstyle", 2, ["/build/", "/test/"], [".md", ".json"]),
]);

// put-selector: only put.js (+ LICENSE/package.json for attribution) are
// needed at runtime; keep the explicit whitelist instead of the full tree.
await Bun.write("put-selector/put.js", Bun.file("node_modules/put-selector/put.js"));

// =========================================================
// 3. MINIFY JS & CSS IN PLACE (Replaces UglifyJS / CSSO)
// =========================================================
console.log("🗜️ Minifying JavaScript and CSS in place...");

// Gather all JS files that were just copied. Exclude Dojo's internal Node
// CLI tools and theme compilers that confuse the minifier.
const jsFiles = [
    ...collect("speich.net/DialogConfirm", ".js"),
    ...collect("dgrid", ".js"),
    ...collect("dojo", ".js"),
    ...collect("photoswipe", ".js"),
    ...collect("remoteFileExplorer", ".js"),
    ...collect("xstyle", ".js"),
    "prismjs/prism.js",
    "put-selector/put.js"
].filter((file) =>
    !file.endsWith("compile.js") &&
    !file.endsWith("configNode.js") &&
    // Already-minified or ESM distribution files must be shipped untouched:
    // re-minifying strips their module format and named exports, which breaks
    // the browser's import statement (e.g. photoswipe-lightbox.esm.js).
    !file.includes(".min.") &&
    !file.includes(".esm.")
);

// Gather ALL css files from the copied trees, not just a few chosen ones:
// dijit/dojo theme css with url() references minifies fine as long as the
// IE hacks are stripped first.
const cssFiles = [
    ...collect("dgrid", ".css"),
    ...collect("dojo", ".css"),
    ...collect("photoswipe", ".css"),
    ...collect("prismjs/themes", ".css")
].filter((file) => !file.includes(".min."));

sanitizeCss(cssFiles);

const result = await Bun.build({
    entrypoints: [...jsFiles, ...cssFiles],
    outdir: "./",
    root: "./",
    minify: true,
    sourcemap: "none",
    // CRITICAL: leave every require()/import as a literal path. This forces
    // Bun to act like a "dumb" per-file minifier instead of a bundler, so
    // the AMD loader keeps resolving modules lazily, one file per module.
    external: ["*"],
    // Output CommonJS: prevents Bun's CJS->ESM interop from appending a
    // bogus "export default" to UMD/AMD files misdetected as CommonJS.
    // Such files are loaded as classic <script>, where an export declaration
    // is a fatal SyntaxError and kills the whole loader.
    format: "cjs"
});

if (!result.success) {
    // Bun's build API does NOT throw on failure - it returns success: false.
    // Fail loudly and non-zero, or we would ship a half-built library.
    console.error(`❌ Build failed with ${result.logs.length} error(s):`);
    for (const log of result.logs) console.error(log);
    process.exit(1);
}

console.log(`✅ Build complete: ${jsFiles.length} JS + ${cssFiles.length} CSS files minified.`);
