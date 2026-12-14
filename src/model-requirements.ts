import { parsePipRequirementsLine } from "pip-requirements-js";
import type { Requirement } from "pip-requirements-js";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";

export type MlflowModelPipRequirementsOperation = "add" | "remove";

interface ManagedRequirement {
  key: string;
  value: string;
}

export function updateModelPipRequirementsFiles(
  requirementsTxt: string,
  condaYaml: string,
  operation: MlflowModelPipRequirementsOperation,
  requirementStrings: string[],
): { requirementsTxt: string; condaYaml: string } {
  if (operation !== "add" && operation !== "remove") {
    throw new TypeError("The requirements operation must be add or remove.");
  }

  const additions = requirementStrings.map((value, index) =>
    parseManagedRequirement(value, "argument " + String(index + 1), true));
  const updatedRequirements = applyRequirementOperation(
    parseRequirementLines(requirementsTxt, "requirements.txt"),
    additions,
    operation,
  );

  const document = parseDocument(condaYaml, { logLevel: "error" });
  if (document.errors.length > 0) {
    throw new TypeError("conda.yaml is not valid YAML: " + (document.errors[0]?.message ?? "parse error") + ".");
  }
  if (!isMap(document.contents)) throw new TypeError("conda.yaml must contain a YAML mapping at its root.");

  if (document.get("dependencies", true) == null) document.set("dependencies", []);
  const dependencies = document.get("dependencies", true);
  if (!isSeq(dependencies)) throw new TypeError("conda.yaml dependencies must be a list.");

  const pipSections = dependencies.items.filter((item) => isMap(item) && item.has("pip"));
  const firstPipSection = pipSections[0];
  const pipRequirementsNode = firstPipSection === undefined || !isMap(firstPipSection)
    ? undefined
    : firstPipSection.get("pip", true);
  let oldCondaRequirements: ManagedRequirement[] = [];
  if (pipRequirementsNode != null) {
    if (!isSeq(pipRequirementsNode)) throw new TypeError("conda.yaml pip dependencies must be a list.");
    oldCondaRequirements = pipRequirementsNode.items.map((item, index) => {
      if (!isScalar(item) || typeof item.value !== "string") {
        throw new TypeError("conda.yaml pip dependency " + String(index + 1) + " must be a requirement string.");
      }
      return parseManagedRequirement(item.value, "conda.yaml pip dependencies", false);
    });
  }

  const updatedCondaRequirements = applyRequirementOperation(oldCondaRequirements, additions, operation);
  if (pipSections.length === 0) {
    dependencies.items.push({ pip: updatedCondaRequirements.map(({ value }) => value) });
  } else {
    for (const section of pipSections) {
      if (isMap(section)) section.set("pip", updatedCondaRequirements.map(({ value }) => value));
    }
  }

  return {
    requirementsTxt: updatedRequirements.map(({ value }) => value).join("\n"),
    condaYaml: document.toString(),
  };
}

function parseRequirementLines(contents: string, source: string): ManagedRequirement[] {
  const requirements: ManagedRequirement[] = [];
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    if (line.trim().length === 0) continue;
    const requirement = parseManagedRequirement(line, source + " line " + String(index + 1), false, true);
    if (requirement !== undefined) requirements.push(requirement);
  }
  return requirements;
}

function parseManagedRequirement(input: string, source: string, normalizeInput: boolean): ManagedRequirement;
function parseManagedRequirement(
  input: string,
  source: string,
  normalizeInput: boolean,
  allowComment: true,
): ManagedRequirement | undefined;
function parseManagedRequirement(
  input: string,
  source: string,
  normalizeInput: boolean,
  allowComment = false,
): ManagedRequirement | undefined {
  const value = normalizeInput ? input.trim().toLowerCase() : input.trim();
  let parsed: Requirement | null;
  try {
    parsed = parsePipRequirementsLine(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TypeError("Invalid pip requirement in " + source + ": " + detail);
  }
  if (parsed === null && allowComment) return undefined;
  if (parsed === null || (parsed.type !== "ProjectName" && parsed.type !== "ProjectURL")) {
    throw new TypeError("Invalid pip requirement in " + source + ": expected a PEP 508 package requirement.");
  }
  return { key: canonicalPackageName(parsed.name), value };
}

function applyRequirementOperation(
  existing: ManagedRequirement[],
  requested: ManagedRequirement[],
  operation: MlflowModelPipRequirementsOperation,
): ManagedRequirement[] {
  const byName = new Map<string, ManagedRequirement>();
  for (const requirement of existing) byName.set(requirement.key, requirement);
  if (operation === "add") {
    for (const requirement of requested) byName.set(requirement.key, requirement);
  } else {
    for (const requirement of requested) byName.delete(requirement.key);
  }
  return [...byName.values()];
}

function canonicalPackageName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}
