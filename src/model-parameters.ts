interface ModelParameter {
  type: unknown;
  default: unknown;
  array: boolean;
}

export type ModelParameters = ReadonlyMap<string, ModelParameter>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseModelParameters(signature: unknown): ModelParameters {
  if (!record(signature) || signature.params === undefined || signature.params === null) return new Map();
  let specs: unknown = signature.params;
  if (typeof specs === "string") {
    try {
      specs = JSON.parse(specs) as unknown;
    } catch {
      throw new TypeError("MLmodel.signature.params must contain a JSON array.");
    }
  }
  if (!Array.isArray(specs)) throw new TypeError("MLmodel.signature.params must contain an array.");
  const result = new Map<string, ModelParameter>();
  for (const spec of specs) {
    if (!record(spec) || typeof spec.name !== "string" || spec.name.length === 0 || !("default" in spec)) {
      throw new TypeError("MLmodel.signature.params must contain named parameter specifications with defaults.");
    }
    if (result.has(spec.name)) throw new TypeError(`Duplicate model parameter '${spec.name}'.`);
    const shape = spec.shape ?? null;
    if (shape !== null && !(Array.isArray(shape) && shape.length === 1 && shape[0] === -1)) {
      throw new TypeError(`Model parameter '${spec.name}' must have scalar or one-dimensional shape.`);
    }
    const type = spec.type === "object" ? spec : spec.type;
    if (type === "binary" || (shape !== null && typeof type !== "string")) {
      throw new TypeError(`Model parameter '${spec.name}' has an unsupported type or shape.`);
    }
    const parameter = { type, default: spec.default, array: shape !== null };
    try {
      validateModelTypeDefinition(type, spec.name);
      validateParameter(parameter.default, parameter, spec.name);
    } catch (error) {
      throw new TypeError(`Invalid default for model parameter '${spec.name}'.`, { cause: error });
    }
    result.set(spec.name, parameter);
  }
  return result;
}

export function applyModelParameters(
  parameters: ModelParameters,
  supplied: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (parameters.size === 0) return supplied;
  const values: Array<[string, unknown]> = [];
  for (const [name, parameter] of parameters) {
    const value = supplied !== undefined && Object.hasOwn(supplied, name)
      ? supplied[name] : structuredClone(parameter.default);
    validateParameter(value, parameter, name);
    values.push([name, value]);
  }
  return Object.fromEntries(values);
}

function validateParameter(value: unknown, parameter: ModelParameter, name: string): void {
  if (parameter.array) {
    if (!Array.isArray(value) || value.some(Array.isArray)) throw invalidParameter(name);
    for (const item of value) validateModelValue(item, parameter.type, name, true);
  } else {
    const objectType = record(parameter.type) && parameter.type.type === "object";
    validateModelValue(value, parameter.type, name, !objectType);
  }
}

export function validateModelTypeDefinition(type: unknown, name: string): void {
  const descriptor = typeof type === "string" ? { type } : type;
  if (!record(descriptor) || typeof descriptor.type !== "string") throw invalidParameter(name);
  switch (descriptor.type) {
    case "boolean": case "integer": case "long": case "float": case "double":
    case "string": case "datetime": case "binary": case "any": case "sparkml_vector": return;
    case "array": return validateModelTypeDefinition(descriptor.items, name);
    case "map": return validateModelTypeDefinition(descriptor.values, name);
    case "object":
      if (!record(descriptor.properties)) throw invalidParameter(name);
      for (const [key, property] of Object.entries(descriptor.properties)) {
        if (!record(property) || (property.required !== undefined && typeof property.required !== "boolean")) throw invalidParameter(name);
        validateModelTypeDefinition(typeof property.type === "string" ? property : property.type, `${name}.${key}`);
      }
      return;
    default: throw invalidParameter(name);
  }
}

export function validateModelValue(value: unknown, type: unknown, name: string, nullable: boolean): void {
  const descriptor = typeof type === "string" ? { type } : type;
  if (!record(descriptor) || typeof descriptor.type !== "string") throw invalidParameter(name);
  const kind = descriptor.type;
  if (value === null && nullable) return;
  let valid: boolean;
  switch (kind) {
    case "any": return;
    case "boolean": valid = typeof value === "boolean"; break;
    case "integer":
    case "long": valid = typeof value === "number" && Number.isSafeInteger(value); break;
    case "float":
    case "double": valid = typeof value === "number" && Number.isFinite(value); break;
    case "string": valid = typeof value === "string"; break;
    case "binary": valid = typeof value === "string" && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value); break;
    case "sparkml_vector":
      if (!Array.isArray(value)) throw invalidParameter(name);
      for (const item of value) validateModelValue(item, "double", name, false);
      return;
    case "datetime": valid = typeof value === "string" && Number.isFinite(Date.parse(value)); break;
    case "array":
      if (!Array.isArray(value)) throw invalidParameter(name);
      for (const item of value) validateModelValue(item, descriptor.items, name, true);
      return;
    case "map":
      if (!record(value)) throw invalidParameter(name);
      for (const item of Object.values(value)) validateModelValue(item, descriptor.values, name, true);
      return;
    case "object": {
      if (!record(value) || !record(descriptor.properties)) throw invalidParameter(name);
      const properties = descriptor.properties;
      if (Object.keys(value).some((key) => !Object.hasOwn(properties, key))) throw invalidParameter(name);
      for (const [key, property] of Object.entries(properties)) {
        if (!record(property)) throw invalidParameter(name);
        if (!Object.hasOwn(value, key)) {
          if (property.required !== false) throw invalidParameter(name);
        } else {
          validateModelValue(value[key], typeof property.type === "string" ? property : property.type, `${name}.${key}`, property.required === false);
        }
      }
      return;
    }
    default: throw invalidParameter(name);
  }
  if (!valid) throw invalidParameter(name);
}

function invalidParameter(name: string): Error & { statusCode: number } {
  return Object.assign(new Error(`Invalid value for model field '${name}'.`), { statusCode: 400 });
}
