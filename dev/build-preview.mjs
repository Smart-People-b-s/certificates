// Renders dev/samples/*.json into dev/out/*.html (open in a browser or run dev/shoot.py for PDF/PNG).
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderCertificate } from "../src/certificate/render.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const samples = join(root, "dev/samples");
const out = join(root, "dev/out");
mkdirSync(out, { recursive: true });

const logoSvg = readFileSync(join(root, "src/themes/smartpeople-logo.svg"), "utf8");

for (const f of readdirSync(samples).filter((n) => n.endsWith(".json"))) {
  const snapshot = JSON.parse(readFileSync(join(samples, f), "utf8"));
  const body = renderCertificate(snapshot, { logoSvg, electronic: true });
  const html = `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><title>${snapshot.id}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="../../src/certificate/fonts.css">
<link rel="stylesheet" href="../../src/themes/${snapshot.template.theme}.css">
<link rel="stylesheet" href="../../src/certificate/certificate.css">
<style>html,body{margin:0;background:#fff}</style></head>
<body>${body}</body></html>`;
  writeFileSync(join(out, f.replace(".json", ".html")), html);
  console.log("built", f);
}
