#!/usr/bin/env node
// Builds a Cubyz game-data snapshot for the Addon Creator.
//
// The creator (public/creator/app-core.js) loads everything it knows about a
// game version from `<creator>/gamedata/<version>/{blocks,items,textures,...}.json`
// plus the texture PNGs those manifests point at. This script walks a Cubyz
// checkout and (re)generates that folder.
//
// Usage:
//   node scripts/build-creator-data.js <cubyz-root> <out-dir> [--music-json <file>] [--include-reserved]
//
// Example:
//   node scripts/build-creator-data.js /tmp/opencode/cubyz ./runtime/creator-data/unreleased
//
// Notes:
//  * Cubyz keeps its audio in a separate download (`assets/cubyz/music` is
//    gitignored), so `music.json` is taken from --music-json when given,
//    otherwise read from the checkout if present, otherwise written empty.
//  * Files whose basename starts with "_" are loader-internal (the game skips
//    them when building asset ids), so they are excluded by default. Pass
//    --include-reserved to reproduce the older 0.3.0 snapshot behaviour.

import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = { positional: [], musicJson: null, includeReserved: false, lean: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--music-json") args.musicJson = argv[++i];
    else if (a === "--include-reserved") args.includeReserved = true;
    else if (a === "--lean") args.lean = true;
    else if (a.startsWith("-")) throw new Error(`Unknown flag: ${a}`);
    else args.positional.push(a);
  }
  return args;
}

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function assetName(relPath, suffixes) {
  for (const suffix of suffixes) {
    if (relPath.toLowerCase().endsWith(suffix)) return relPath.slice(0, -suffix.length);
  }
  return null;
}

function collectZon(root, category, { includeReserved }) {
  const base = path.join(root, "assets", "cubyz", category);
  const names = [];
  for (const file of walk(base)) {
    const rel = path.relative(base, file).split(path.sep).join("/");
    const name = assetName(rel, [".zig.zon", ".zon"]);
    if (name === null) continue;
    if (!includeReserved && path.basename(name).startsWith("_")) continue;
    names.push(name);
  }
  return names.sort();
}

function collectExtensions(root, category, suffix, { includeReserved }) {
  const base = path.join(root, "assets", "cubyz", category);
  const names = [];
  for (const file of walk(base)) {
    const rel = path.relative(base, file).split(path.sep).join("/");
    const name = assetName(rel, [suffix]);
    if (name === null) continue;
    if (!includeReserved && path.basename(name).startsWith("_")) continue;
    names.push(name);
  }
  return names.sort();
}

function findCategoryFolder(root, candidates) {
  for (const c of candidates) {
    if (fs.existsSync(path.join(root, "assets", "cubyz", c))) return c;
  }
  return candidates[0];
}

function collectTextures(root, includeReserved) {
  const assetRoot = path.join(root, "assets", "cubyz");
  const categoryFolders = ["blocks", "items", "particles", findCategoryFolder(root, ["entity_models", "entityModels"])];
  const names = [];
  for (const category of categoryFolders) {
    const base = path.join(assetRoot, category, "textures");
    for (const file of walk(base)) {
      if (!file.toLowerCase().endsWith(".png")) continue;
      const rel = path.relative(assetRoot, file).split(path.sep).join("/");
      const name = rel.slice(0, -".png".length);
      if (!includeReserved && path.basename(name).startsWith("_")) continue;
      names.push(name);
    }
  }
  return names.sort();
}

function collectMusic(root, musicJsonFile, includeReserved) {
  const musicDir = path.join(root, "assets", "cubyz", "music");
  const fromDisk = collectExtensions(root, "music", ".ogg", { includeReserved });
  if (fromDisk.length) return fromDisk;
  if (musicJsonFile && fs.existsSync(musicJsonFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(musicJsonFile, "utf8"));
      if (Array.isArray(parsed)) {
        return parsed.filter((n) => typeof n === "string" && n).sort();
      }
    } catch (err) {
      console.warn(`  ! Could not parse --music-json ${musicJsonFile}: ${err.message}`);
    }
  }
  return [];
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

function copyTextures(root, outDir, textures) {
  const assetRoot = path.join(root, "assets", "cubyz");
  let copied = 0;
  for (const texture of textures) {
    const src = path.join(assetRoot, texture + ".png");
    if (!fs.existsSync(src)) continue;
    const dest = path.join(outDir, texture + ".png");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    copied++;
  }
  return copied;
}

// Mirrors the real game asset tree (definitions + textures + blueprints) for
// the given categories, so the creator can serve/read the actual files and not
// just the id manifests. Audio stays out of the snapshot (see collectMusic).
function copyAssetTree(root, outDir, categories) {
  const assetRoot = path.join(root, "assets", "cubyz");
  let copied = 0;
  for (const category of categories) {
    const src = path.join(assetRoot, category);
    if (!fs.existsSync(src)) continue;
    for (const file of walk(src)) {
      const rel = path.relative(assetRoot, file).split(path.sep).join("/");
      const dest = path.join(outDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
      copied++;
    }
  }
  return copied;
}

function parseTagList(zonContent) {
  const m = zonContent.match(/\.tags\s*=\s*\.\{\s*([^}]*)\}/);
  if (!m) return [];
  return m[1].split(",").map((t) => t.trim().replace(/^\./, "")).filter(Boolean);
}

// The exact set of cave-layer tags the game will accept, read from the
// cave_layers definitions rather than hardcoded in the creator.
function collectCaveLayerTags(root) {
  const base = path.join(root, "assets", "cubyz", "cave_layers");
  const tags = new Set();
  for (const file of walk(base)) {
    const lower = file.toLowerCase();
    if (!lower.endsWith(".zig.zon") && !lower.endsWith(".zon")) continue;
    for (const tag of parseTagList(fs.readFileSync(file, "utf8"))) tags.add(tag);
  }
  return [...tags].sort();
}

function collectStructureTables(root) {
  const base = path.join(root, "assets", "cubyz", "structure_tables");
  const tables = [];
  for (const file of walk(base)) {
    const rel = path.relative(base, file).split(path.sep).join("/");
    const name = assetName(rel, [".zig.zon", ".zon"]);
    if (name === null || path.basename(name).startsWith("_")) continue;
    const content = fs.readFileSync(file, "utf8");
    const id = content.match(/\.id\s*=\s*"([^"]+)"/)?.[1] || `cubyz:${name}`;
    tables.push({ id, tags: parseTagList(content) });
  }
  return tables.sort((a, b) => a.id.localeCompare(b.id));
}

// Maps block id -> the texture paths its faces use, resolved relative to
// blocks/textures/. Powers the chunk preview renderer (and any texture lookup).
function collectBlockTextures(root) {
  const base = path.join(root, "assets", "cubyz", "blocks");
  const map = {};
  const assetRef = (content, key) => content.match(new RegExp(`^\\t\\.${key}\\s*=\\s*"([^"]+)"`, "m"))?.[1]?.replace(/^[a-z0-9_]+:/, "") || null;
  for (const file of walk(base)) {
    const lower = file.toLowerCase();
    if (!lower.endsWith(".zig.zon") && !lower.endsWith(".zon")) continue;
    const rel = path.relative(base, file).split(path.sep).join("/");
    const id = assetName(rel, [".zig.zon", ".zon"]);
    if (id === null || path.basename(id).startsWith("_")) continue;
    let content = fs.readFileSync(file, "utf8");

    // Merge the same-directory `_defaults.zig.zon` (asset keys win), like the game.
    const defaultsPath = path.join(path.dirname(file), "_defaults.zig.zon");
    if (fs.existsSync(defaultsPath)) {
      const defaults = topLevelBlocks(fs.readFileSync(defaultsPath, "utf8"));
      let extra = "";
      for (const [key, text] of Object.entries(defaults)) {
        if (!new RegExp(`^\\t\\.${key}\\s*=`, "m").test(content)) extra += text + "\n";
      }
      if (extra) content = content.replace(/\n\}\s*$/, "\n" + extra + "}");
    }

    let texture = assetRef(content, "texture");
    let top = assetRef(content, "texture_top");
    if (!texture) {
      texture = assetRef(content, "texture1") || assetRef(content, "texture0");
      if (!top) top = assetRef(content, "texture5") || texture;
    }
    if (!texture) continue;
    map[id] = {
      texture,
      top: top || texture,
      bottom: assetRef(content, "texture_bottom") || texture,
      model: assetRef(content, "model") || "cube",
      rotation: assetRef(content, "rotation") || "no_rotation",
      transparent: /^\t\.transparent\s*=\s*true/m.test(content) || /^\t\.alwaysViewThrough\s*=\s*true/m.test(content),
      viewThrough: /^\t\.viewThrough\s*=\s*true/m.test(content) || /^\t\.alwaysViewThrough\s*=\s*true/m.test(content),
    };
  }
  return map;
}

// Every biome's climate flags + generation parameters, for the preview's
// climate-tree / Voronoi biome selection (faithful to Biome.init in the game).
// Top-level `.key = value` blocks of a zon file, verbatim (for merging
// `_defaults.zig.zon` the way the game does - the asset's own keys win).
function topLevelBlocks(content) {
  const out = {};
  let key = null, buf = [];
  const flush = () => { if (key) out[key] = buf.join("\n"); };
  for (const raw of content.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const m = line.match(/^\t\.([A-Za-z_0-9]+)\s*=/);
    if (m) { flush(); key = m[1]; buf = [line]; }
    else if (key) {
      if (line.trimEnd() === "}") { flush(); key = null; }
      else buf.push(line);
    }
  }
  flush();
  return out;
}

// Parse the biome's `.structures = .{ ... }` entries (used by the preview to
// place the real per-biome structures).
function parseStructureEntries(content) {
  const m = content.match(/^\t\.structures\s*=\s*\.\{([\s\S]*?)\n\t\}/m);
  if (!m) return [];
  const body = m[1];
  const entries = [];
  let depth = 0, start = -1;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}") { depth--; if (depth === 0 && start >= 0) entries.push(body.slice(start + 1, i)); }
  }
  const out = [];
  for (const text of entries) {
    const str = (key) => text.match(new RegExp(`\\.${key}\\s*=\\s*"([^"]+)"`))?.[1];
    const num = (key) => {
      const mm = text.match(new RegExp(`\\.${key}\\s*=\\s*(-?[\\d.]+)`));
      return mm ? parseFloat(mm[1]) : undefined;
    };
    const id = str("id");
    if (!id) continue;
    const o = { id, chance: num("chance") ?? 0.1 };
    for (const key of ["block", "log", "leaves", "structure"]) {
      const v = str(key);
      if (v !== undefined) o[key] = v;
    }
    const blocks = text.match(/\.blocks\s*=\s*\.\{([^}]*)\}/);
    if (blocks) o.blocks = blocks[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
    for (const key of ["height", "height_variation", "leafRadius", "width", "variation", "density", "priority", "size", "size_variance", "depth", "smoothness", "baseSlope", "topSlope"]) {
      const v = num(key);
      if (v !== undefined) o[key] = v;
    }
    const gm = text.match(/\.generationMode\s*=\s*\.?([a-z_]+)/);
    if (gm) o.generationMode = gm[1];
    const pm = text.match(/\.placeMode\s*=\s*\.?([a-z_]+)/);
    if (pm) o.placeMode = pm[1];
    out.push(o);
  }
  return out;
}

// Generic-ish reader for the nested `.caveModels = .{ ... }` SDF definitions.
function zonBlockContent(content, key) {
  const m = new RegExp(`\\.${key}\\s*=\\s*\\.\\{`).exec(content);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < content.length; i++) {
    const c = content[i];
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return content.slice(start, i + 1); }
  }
  return null;
}

function zonEntries(block) {
  const inner = block.slice(1, -1);
  const out = [];
  let depth = 0, start = -1;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === "{") { if (depth === 0) start = i; depth++; }
    else if (c === "}") { depth--; if (depth === 0 && start >= 0) out.push(inner.slice(start, i + 1)); }
  }
  return out;
}

function parseVecField(text, key) {
  const m = text.match(new RegExp(`\\.${key}\\s*=\\s*\\.\\{\\s*([-\\d.,\\s]+)\\}`));
  if (!m) return undefined;
  return m[1].split(",").map((s) => parseFloat(s.trim())).filter((n) => Number.isFinite(n));
}

function parseCaveEntry(entry) {
  const s = (k) => entry.match(new RegExp(`\\.${k}\\s*=\\s*"([^"]+)"`))?.[1];
  const n = (k) => { const m = entry.match(new RegExp(`\\.${k}\\s*=\\s*(-?[\\d.eE+]+)`)); return m ? parseFloat(m[1]) : undefined; };
  const id = s("id");
  if (!id) return null;
  const o = { id };
  for (const k of ["minAmount", "maxAmount", "maxBiomeCenterDistance", "minRadius", "maxRadius", "minHeight", "maxfHeight", "minThickness", "maxThickness", "cutPercentage", "cutDirectionRandomness", "minAngle", "maxAngle", "smothness", "positionOffsetX", "positionOffsetY", "positionOffsetZ"]) {
    const v = n(k);
    if (v !== undefined) o[k] = v;
  }
  const mode = entry.match(/\.mode\s*=\s*\.?([a-z_]+)/); if (mode) o.mode = mode[1];
  const axis = entry.match(/\.axis\s*=\s*\.?([xyz])/); if (axis) o.axis = axis[1];
  const cutDir = parseVecField(entry, "cutDirection"); if (cutDir) o.cutDirection = cutDir;
  const minSides = parseVecField(entry, "minSideLengths"); if (minSides) o.minSideLengths = minSides;
  const maxSides = parseVecField(entry, "maxSideLengths"); if (maxSides) o.maxSideLengths = maxSides;
  const posOff = parseVecField(entry, "positionOffset"); if (posOff) o.positionOffset = posOff;
  const randOff = parseVecField(entry, "randomOffset"); if (randOff) o.randomOffset = randOff;
  const childrenBlock = zonBlockContent(entry, "children");
  if (childrenBlock) o.children = zonEntries(childrenBlock).map(parseCaveEntry).filter(Boolean);
  const childBlock = zonBlockContent(entry, "child");
  if (childBlock) o.child = parseCaveEntry(childBlock);
  return o;
}

function parseCaveModels(content) {
  const block = zonBlockContent(content, "caveModels");
  if (!block) return [];
  return zonEntries(block).map(parseCaveEntry).filter(Boolean);
}

function collectBiomesData(root) {
  const base = path.join(root, "assets", "cubyz", "biomes");
  const out = {};
  for (const file of walk(base)) {
    const lower = file.toLowerCase();
    if (!lower.endsWith(".zig.zon") && !lower.endsWith(".zon")) continue;
    const rel = path.relative(base, file).split(path.sep).join("/");
    const id = assetName(rel, [".zig.zon", ".zon"]);
    if (id === null || path.basename(id).startsWith("_")) continue;
    let content = fs.readFileSync(file, "utf8");

    // Merge the same-directory `_defaults.zig.zon` (asset keys win), matching
    // the game's `zon.join(.preferLeft, defaults)`.
    const defaultsPath = path.join(path.dirname(file), "_defaults.zig.zon");
    if (fs.existsSync(defaultsPath)) {
      const defaults = topLevelBlocks(fs.readFileSync(defaultsPath, "utf8"));
      let extra = "";
      for (const [key, text] of Object.entries(defaults)) {
        if (!new RegExp(`^\\t\\.${key}\\s*=`, "m").test(content)) extra += text + "\n";
      }
      if (extra) content = content.replace(/\n\}\s*$/, "\n" + extra + "}");
    }

    const num = (key) => {
      const m = content.match(new RegExp(`^\\t\\.${key}\\s*=\\s*(-?[\\d.]+)`, "m"));
      return m ? parseFloat(m[1]) : undefined;
    };
    const str = (key) => content.match(new RegExp(`^\\t\\.${key}\\s*=\\s*"([^"]+)"`, "m"))?.[1];
    const bool = (key) => new RegExp(`^\\t\\.${key}\\s*=\\s*true`, "m").test(content);
    const climateM = content.match(/^\t\.(?:climate|properties)\s*=\s*\.\{\s*([^}]*)\}/m);
    const climate = climateM ? climateM[1].split(",").map((s) => s.trim().replace(/^\./, "")).filter(Boolean) : [];
    const groundM = content.match(/^\t\.ground_structure\s*=\s*\.\{\s*([\s\S]*?)\n\t\}/m);
    const groundStructure = groundM ? groundM[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean) : [];
    const minRadius = num("minRadius") ?? num("radius") ?? 256;
    const maxRadius = num("maxRadius") ?? minRadius;
    out[id] = {
      climate,
      chance: num("chance") ?? 1,
      minRadius,
      maxRadius,
      minHeight: num("minHeight") ?? 0,
      maxHeight: num("maxHeight") ?? 0,
      minHeightLimit: num("minHeightLimit"),
      maxHeightLimit: num("maxHeightLimit"),
      roughness: num("roughness") ?? 0,
      hills: num("hills") ?? 0,
      mountains: num("mountains") ?? 0,
      keepOriginalTerrain: num("keepOriginalTerrain") ?? 0,
      smoothBeaches: bool("smoothBeaches"),
      interpolation: str("interpolation") ?? "square",
      interpolationWeight: num("interpolationWeight") ?? 1,
      isCave: bool("isCave"),
      groundStructure,
      stoneBlock: str("stoneBlock") ?? "cubyz:slate/smooth",
      structures: parseStructureEntries(content),
      caveModels: parseCaveModels(content),
    };
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.positional.length < 2) {
    console.error("Usage: node scripts/build-creator-data.js <cubyz-root> <out-dir> [--music-json <file>] [--include-reserved] [--lean]");
    console.error("  default: mirrors the real category dirs (definitions + textures) into out-dir");
    console.error("  --lean:  only writes the manifests + referenced texture PNGs");
    process.exit(2);
  }
  const [root, outDir] = args.positional;
  const opts = { includeReserved: args.includeReserved };

  if (!fs.existsSync(path.join(root, "assets", "cubyz"))) {
    console.error(`Not a Cubyz checkout (missing assets/cubyz): ${root}`);
    process.exit(2);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const entityCategory = findCategoryFolder(root, ["entity_models", "entityModels"]);
  const textures = collectTextures(root, args.includeReserved);
  const blocks = collectZon(root, "blocks", opts);
  const items = collectZon(root, "items", opts);
  const biomes = collectZon(root, "biomes", opts);
  const recipes = collectZon(root, "recipes", opts);
  const sbb = collectZon(root, "sbb", opts);
  const particles = collectZon(root, "particles", opts);
  const entityModels = collectZon(root, entityCategory, opts);
  const models = collectExtensions(root, "models", ".obj", opts);
  const music = collectMusic(root, args.musicJson, args.includeReserved);
  const caveLayers = collectCaveLayerTags(root);
  const structureTables = collectStructureTables(root);
  const worldPresets = collectZon(root, "world_presets", opts);
  const blockTextures = collectBlockTextures(root);
  const biomesData = collectBiomesData(root);

  writeJson(path.join(outDir, "blocks.json"), blocks);
  writeJson(path.join(outDir, "items.json"), items);
  writeJson(path.join(outDir, "biomes.json"), biomes);
  writeJson(path.join(outDir, "recipes.json"), recipes);
  writeJson(path.join(outDir, "sbb.json"), sbb);
  writeJson(path.join(outDir, "particles.json"), particles);
  writeJson(path.join(outDir, "entity_models.json"), entityModels);
  writeJson(path.join(outDir, "models.json"), models);
  writeJson(path.join(outDir, "music.json"), music);
  writeJson(path.join(outDir, "textures.json"), textures);
  writeJson(path.join(outDir, "cave_layers.json"), caveLayers);
  writeJson(path.join(outDir, "structure_tables.json"), structureTables);
  writeJson(path.join(outDir, "world_presets.json"), worldPresets);
  writeJson(path.join(outDir, "block_textures.json"), blockTextures);
  writeJson(path.join(outDir, "biomes_data.json"), biomesData);

  // registry.json is a legacy combined manifest the current creator does not
  // fetch, but older tooling may; keep it in sync.
  writeJson(path.join(outDir, "registry.json"), {
    textures,
    items,
    music,
    entityModels,
    particles,
  });

  const categories = ["blocks", "items", "biomes", "recipes", "sbb", "particles", entityCategory, "models", "cave_layers", "structure_tables", "world_presets"];
  const copied = args.lean ? copyTextures(root, outDir, textures) : copyAssetTree(root, outDir, categories);

  console.log(`Built creator data in ${outDir}${args.lean ? " (lean: manifests + textures only)" : " (mirrored asset tree)"}`);
  console.log(`  blocks ${blocks.length}, items ${items.length}, biomes ${biomes.length}, recipes ${recipes.length}`);
  console.log(`  sbb ${sbb.length}, particles ${particles.length}, entity_models ${entityModels.length} (${entityCategory}), models ${models.length}`);
  console.log(`  cave_layers ${caveLayers.length}, structure_tables ${structureTables.length}, world_presets ${worldPresets.length}, block_textures ${Object.keys(blockTextures).length}, biomes_data ${Object.keys(biomesData).length}`);
  console.log(`  music ${music.length}, textures ${textures.length} (${copied} files copied)`);
  if (!music.length) {
    console.warn("  ! music.json is empty - pass --music-json with an existing music.json if names are needed.");
  }
}

main();
