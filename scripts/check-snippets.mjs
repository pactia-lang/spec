#!/usr/bin/env node
// Compiles every complete Pactia program (a ```pactia block that declares a
// `product`) in the spec docs against the published packages.
//
//   PACTIAC=/path/to/pactiac/dist/cli.js \
//   PACKAGES=/path/to/vendor-root \
//   node scripts/check-snippets.mjs [files...]
//
// PACKAGES holds `@pactia--<name>@<version>/` trees, as `pactia install` lays
// them out. Fragments (no `product`) are skipped. Put `<!-- snippet: skip -->`
// on the line before a fence to skip a program that is invalid on purpose.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FENCE = /^```pactia[^\n]*\n([\s\S]*?)^```/gm;
const SKIP_MARKER = /^<!-- snippet: skip\b.*-->$/;
const PRODUCT = /^\s*product\s+[A-Za-z_]\w*\s*\{/m;
const DEFAULT_FILES = ["README.md", "spec-v1.md", ...readdirSync("docs").map((f) => join("docs", f))];

const pactiac = requireEnv("PACTIAC");
const packagesRoot = requireEnv("PACKAGES");

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`check-snippets: set ${name}`);
    process.exit(2);
  }

  return value;
}

/** Every vendored package becomes a dependency, so any import resolves. */
function workspaceManifests() {
  const packages = readdirSync(packagesRoot)
    .map((dir) => /^@([^-]+)--(.+)@(\d+\.\d+\.\d+)$/.exec(dir))
    .filter(Boolean)
    .map(([, scope, name, version]) => ({ name: `@${scope}/${name}`, version }));
  const toml = ["[package]", 'name = "snippet"', 'version = "0.0.0"', "", "[dependencies]"]
    .concat(packages.map((p) => `"${p.name}" = "=${p.version}"`))
    .join("\n");
  const lock = ["lockVersion = 1"]
    .concat(packages.map((p) => `\n[[package]]\nname = "${p.name}"\nversion = "${p.version}"\ndigest = "sha256:snippet"`))
    .join("\n");

  return { toml: `${toml}\n`, lock: `${lock}\n` };
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

function collectPrograms(file) {
  const source = readFileSync(file, "utf8");
  const programs = [];
  for (const match of source.matchAll(FENCE)) {
    const code = match[1] ?? "";
    if (!PRODUCT.test(code)) continue;
    const before = source.slice(0, match.index).trimEnd().split("\n").at(-1) ?? "";
    if (SKIP_MARKER.test(before.trim())) continue;
    programs.push({ file, line: lineOf(source, match.index), code });
  }

  return programs;
}

function compile(program, manifests) {
  const dir = mkdtempSync(join(tmpdir(), "pactia-snippet-"));
  try {
    writeFileSync(join(dir, "product.pactia"), program.code);
    writeFileSync(join(dir, "pactia.toml"), manifests.toml);
    writeFileSync(join(dir, "pactia.lock"), manifests.lock);
    const result = spawnSync(process.execPath, [pactiac, "compile", "-w", dir, "-o", join(dir, "out")], {
      encoding: "utf8",
      env: { ...process.env, PACTIA_VENDOR_ROOT: packagesRoot },
    });
    const errors = `${result.stderr}`.split("\n").filter((l) => l.startsWith("error:"));

    return { ok: result.status === 0 && errors.length === 0, errors };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const files = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_FILES.filter((f) => f.endsWith(".md"));
const manifests = workspaceManifests();
const programs = files.flatMap(collectPrograms);
let failed = 0;

for (const program of programs) {
  const { ok, errors } = compile(program, manifests);
  if (ok) {
    console.log(`ok    ${program.file}:${program.line}`);
    continue;
  }
  failed += 1;
  console.log(`FAIL  ${program.file}:${program.line}`);
  for (const error of errors.length > 0 ? errors : ["(compiler failed without error lines)"]) {
    console.log(`        ${error}`);
  }
}

console.log(`\n${programs.length - failed}/${programs.length} snippets compile.`);
process.exit(failed === 0 ? 0 : 1);
