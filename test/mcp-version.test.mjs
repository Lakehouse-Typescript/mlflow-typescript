import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("MCP identifies the installed package even when launched by another npm project", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const request = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
  const output = execFileSync(process.execPath, ["dist/cli.js", "mcp", "run"], {
    encoding: "utf8",
    env: { ...process.env, npm_package_version: "99.99.99" },
    input: JSON.stringify(request) + "\n",
  });
  const response = JSON.parse(output);
  assert.equal(response.id, request.id);
  assert.deepEqual(response.result.serverInfo, { name: manifest.name, version: manifest.version });
});
