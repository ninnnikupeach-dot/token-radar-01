import * as fs from "node:fs";
import * as path from "node:path";
import { buildRadar, type BoardRow, type Snapshot } from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const root = import.meta.dirname;

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = resolveInput(args.input);
  const snapshot = readSnapshot(inputPath);
  const { rows, radar } = buildRadar(snapshot);
  const problem = validate(rows, snapshot.watchlist);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  if (radar.rows.length !== rows.length) {
    console.error("radar rows diverged from the board");
    process.exit(1);
  }

  const outDir = path.resolve(args.output);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "board.json"), JSON.stringify({ rows }, null, 2) + "\n");
  fs.writeFileSync(path.join(outDir, "data.js"), `window.RADAR_DATA = ${JSON.stringify(radar)};\n`);

  const dashboardDir = path.join(root, "dashboard");
  for (const name of ["index.html", "app.css", "app.js"]) {
    if (!fs.existsSync(path.join(dashboardDir, name))) {
      console.error(`missing dashboard/${name}`);
      process.exit(1);
    }
  }
  fs.cpSync(dashboardDir, path.join(outDir, "dashboard"), { recursive: true });

  const shotDir = path.join(root, "screenshots");
  const images = fs
    .readdirSync(shotDir)
    .filter((name) => /\.(png|jpe?g|webp|gif|svg)$/i.test(name))
    .sort();
  if (images.length < 3) {
    console.error(`need at least 3 screenshots, found ${images.length}`);
    process.exit(1);
  }
  const shotOut = path.join(outDir, "screenshots");
  fs.mkdirSync(shotOut, { recursive: true });
  for (const name of images) fs.copyFileSync(path.join(shotDir, name), path.join(shotOut, name));

  const dossierPath = path.join(outDir, "dossier.json");
  if (fs.existsSync(dossierPath)) fs.rmSync(dossierPath);

  const pinned = new Date(`${snapshot.as_of}T00:00:00Z`);
  pinTimes(outDir, pinned);

  let dossier: Uint8Array | string;
  try {
    dossier = buildDossier(outDir, {
      text_max_bytes: 65536,
      screenshots: { max: 4, max_bytes: 524288 },
      dashboard: { max_files: 400, max_bytes: 4194304 },
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  fs.writeFileSync(dossierPath, dossier);

  const early = radar.early_size;
  const live = radar.live_size;
  console.log(
    `protocols=${snapshot.protocols.length} watchlist=${snapshot.watchlist.length} board=${rows.length} early=${early} live=${live}`,
  );
}

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = "/input/snapshot.json";
  let output = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" || arg === "--output") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        console.error(`missing value for ${arg}`);
        process.exit(1);
      }
      if (arg === "--input") input = value;
      else output = value;
      i++;
    } else if (arg.startsWith("--input=")) {
      input = arg.slice("--input=".length);
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    }
  }
  return { input, output };
}

function resolveInput(input: string): string {
  const resolved = path.resolve(input);
  if (!fs.existsSync(resolved)) {
    console.error(`cannot read input: ${input}`);
    process.exit(1);
  }
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) return path.join(resolved, "snapshot.json");
  return resolved;
}

function readSnapshot(inputPath: string): Snapshot {
  let raw: string;
  try {
    raw = fs.readFileSync(inputPath, "utf8");
  } catch {
    console.error(`cannot read input: ${inputPath}`);
    process.exit(1);
  }
  let parsed: Snapshot;
  try {
    parsed = JSON.parse(raw) as Snapshot;
  } catch {
    console.error(`invalid snapshot JSON: ${inputPath}`);
    process.exit(1);
  }
  if (!parsed || !Array.isArray(parsed.protocols) || !Array.isArray(parsed.watchlist) || typeof parsed.as_of !== "string") {
    console.error("snapshot missing as_of, protocols, or watchlist");
    process.exit(1);
  }
  return parsed;
}

function validate(rows: BoardRow[], watchlist: string[]): string | null {
  if (rows.length < 100 || rows.length > 4000) return `row count ${rows.length} outside 100..4000`;
  const slugs = new Set(rows.map((row) => row.slug));
  for (const slug of watchlist) {
    if (!slugs.has(slug)) return `watchlist slug missing: ${slug}`;
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.rank !== i + 1) return `rank out of order at ${row.slug}: ${row.rank}`;
    if (!Number.isFinite(row.implied_value_usd) || row.implied_value_usd < 0 || row.implied_value_usd > 100_000_000_000_000) {
      return `${row.slug} implied_value_usd ${row.implied_value_usd}`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `${row.slug} farm_steps count ${row.farm_steps?.length ?? 0}`;
    }
    for (const text of row.farm_steps) {
      if (typeof text !== "string" || text.length < 20 || text.length > 600) {
        return `${row.slug} farm step length ${typeof text === "string" ? text.length : 0}`;
      }
    }
  }
  return null;
}

function pinTimes(dir: string, when: Date): void {
  fs.utimesSync(dir, when, when);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) pinTimes(full, when);
    else fs.utimesSync(full, when, when);
  }
}

main();
