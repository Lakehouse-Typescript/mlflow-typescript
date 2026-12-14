export function appendMlflowUriPath(uri: string, suffixPath: string): string {
  const schemeMatch = /^([a-zA-Z][a-zA-Z\d+.-]*):/.exec(uri);
  const [beforeFragment, fragment] = splitOnce(uri, "#");
  const [uriPath, query] = splitOnce(beforeFragment, "?");
  if (query !== undefined && decodeQuery(query).includes("..")) {
    throw new TypeError("Artifact URI query strings must not contain traversal paths.");
  }

  if (schemeMatch === null) return joinMlflowPosixPath(uri, suffixPath);

  const scheme = schemeMatch[1]!;
  const remainder = uriPath.slice(schemeMatch[0].length);
  let prefix: string;
  let path: string;
  if (remainder.startsWith("//")) {
    const authorityEnd = remainder.indexOf("/", 2);
    prefix = `${scheme}:${authorityEnd < 0 ? remainder : remainder.slice(0, authorityEnd)}`;
    path = authorityEnd < 0 ? "" : remainder.slice(authorityEnd);
  } else {
    prefix = `${scheme}:`;
    path = remainder;
  }

  const appendedPath = joinMlflowPosixPath(path, suffixPath);
  return `${prefix}${appendedPath}${query === undefined ? "" : `?${query}`}${fragment === undefined ? "" : `#${fragment}`}`;
}

function joinMlflowPosixPath(prefixPath: string, suffixPath: string): string {
  if (prefixPath.length === 0) return suffixPath;
  const relativeSuffix = suffixPath.replace(/^\/+/, "");
  return prefixPath.endsWith("/") ? `${prefixPath}${relativeSuffix}` : `${prefixPath}/${relativeSuffix}`;
}

function splitOnce(value: string, delimiter: string): [string, string | undefined] {
  const index = value.indexOf(delimiter);
  return index < 0 ? [value, undefined] : [value.slice(0, index), value.slice(index + 1)];
}

function decodeQuery(query: string): string {
  let decoded = query;
  for (let iteration = 0; iteration < 10; iteration += 1) {
    const next = decoded.replace(/%([\da-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === decoded) return decoded;
    decoded = next;
  }
  return decoded;
}
