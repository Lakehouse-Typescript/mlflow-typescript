import type { MlflowPromptTemplate, MlflowPromptVersionData } from "./types.js";

export class MlflowPromptVersion implements MlflowPromptVersionData {
  readonly name: string;
  readonly version: number;
  readonly template: MlflowPromptTemplate;
  readonly description: string;
  readonly commit_message: string;
  readonly tags: Record<string, string>;
  readonly creation_time: number;
  readonly aliases: string[];
  readonly model_config?: Record<string, unknown>;
  readonly response_format?: Record<string, unknown>;

  constructor(data: MlflowPromptVersionData) {
    this.name = data.name;
    this.version = data.version;
    this.template = structuredClone(data.template);
    this.description = data.description;
    this.commit_message = data.commit_message;
    this.tags = { ...data.tags };
    this.creation_time = data.creation_time;
    this.aliases = [...data.aliases];
    if (data.model_config !== undefined) this.model_config = structuredClone(data.model_config);
    if (data.response_format !== undefined) this.response_format = structuredClone(data.response_format);
  }

  format(variables: Record<string, unknown>): MlflowPromptTemplate {
    return transformTemplate(this.template, (value) => interpolate(value, variables));
  }

  toSingleBraceFormat(): MlflowPromptTemplate {
    return transformTemplate(this.template, (value) => value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, "{$1}"));
  }
}

function transformTemplate(
  template: MlflowPromptTemplate,
  transformString: (value: string) => string,
): MlflowPromptTemplate {
  return mapTemplateValue(template, transformString) as MlflowPromptTemplate;
}

function mapTemplateValue(value: unknown, transformString: (value: string) => string): unknown {
  if (typeof value === "string") return transformString(value);
  if (Array.isArray(value)) return value.map((item) => mapTemplateValue(item, transformString));
  if (typeof value === "object" && value !== null) {
    const mapped: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      Object.defineProperty(mapped, key, {
        value: mapTemplateValue(entry, transformString),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return mapped;
  }
  return value;
}

function interpolate(template: string, variables: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_placeholder, name: string) => {
    if (!Object.hasOwn(variables, name)) throw new TypeError(`Prompt variable '${name}' was not provided.`);
    const value = variables[name];
    if (typeof value === "string") return value;
    if (value === undefined) throw new TypeError(`Prompt variable '${name}' must not be undefined.`);
    if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
    return JSON.stringify(value);
  });
}
