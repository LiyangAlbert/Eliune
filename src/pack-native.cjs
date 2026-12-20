// Ship the renderer and its compressed WASM in a single, lazy module. This
// keeps the offline page self-contained and avoids loading code from a CDN.
const {readFileSync}=require("node:fs");
const {gzipSync}=require("node:zlib");
const [deps,entry,outfile]=process.argv.slice(2);
const binary=readFileSync(deps+"/@embedpdf/pdfium/dist/pdfium.wasm");
require(deps+"/esbuild").buildSync({
  entryPoints:[entry],nodePaths:[deps],outfile,bundle:true,minify:true,
  platform:"browser",target:"es2022",format:"esm",
  define:{ELIUNE_WASM:JSON.stringify(gzipSync(binary,{level:9}).toString("base64"))},
});
