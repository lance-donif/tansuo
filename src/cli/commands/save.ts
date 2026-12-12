import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkCase } from "../../core/checker.ts";
import { findCase } from "../../core/catalog.ts";
import { assertValid, validateCaseYaml } from "../../core/schemas.ts";
import { parse } from "yaml";

function segment(value: string): string {
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(value) || /[. ]$/.test(value)) {
    throw new Error("Invalid folder or case name: " + value);
  }
  return value;
}

/** Publish the YAML last so a catalog refresh never sees an incomplete pair. */
export async function runSaveCommand(args: string[]): Promise<number> {
  if (args.length !== 1 || !/\.ya?ml$/i.test(args[0])) throw new Error("Usage: aitest save <draft.yaml>");
  const path = resolve(args[0]);
  const source = readFileSync(path, "utf8");
  const doc = assertValid(validateCaseYaml, parse(source), path);
  const project = segment(doc.project);
  const id = segment(doc.id);
  const parts = doc.node.split(".");
  if (parts[0] === project) parts.shift();
  if (existsSync(findCase(process.cwd(), project, id))) throw new Error("Duplicate case: " + id);
  const spec = doc.automation === "auto" ? readFileSync(path.replace(/\.ya?ml$/i, ".spec.ts"), "utf8") : "";
  const checked = checkCase(doc, spec, { filePath: path });
  if (!checked.ok) throw new Error(checked.violations.map(v => v.message).join("\n"));
  let dir = process.cwd();
  for (const name of ["cases", project, ...parts.map(segment)]) {
    dir = join(dir, name);
    if (!existsSync(dir)) mkdirSync(dir);
    if (!lstatSync(dir).isDirectory()) throw new Error("Invalid case directory " + dir);
  }
  const out = join(dir, id + ".yaml");
  const script = join(dir, id + ".spec.ts");
  if (spec) writeFileSync(script, spec, { flag: "wx" });
  try {
    writeFileSync(out, source, { flag: "wx" });
  } catch (err) {
    if (spec) unlinkSync(script);
    throw err;
  }
  console.log(out);
  return 0;
}
