import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import vm from "node:vm";
import { describe, it, expect } from "vitest";
import { mergeLogReads } from "../src/page-logic.js";

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/index.html"), "utf-8");
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));

// The page's own request helpers and log read, against a stand-in hub.
function page(answer) {
  const posts = [];
  const sandbox = {
    DB: "/api/db", Response, JSON, Error, Promise, Object, Set, Date, mergeLogReads,
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      posts.push(body);
      const { status = 200, ...json } = answer(body);
      return new Response(JSON.stringify(json), { status });
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${between("async function db(", "/* ── Loading")}
${between("let readsFitTogether", "// One child's recent doses")}
globalThis.readEntries = readEntries;`, sandbox);
  return { posts, read: () => sandbox.readEntries() };
}
const rowsFor = (sql) => [{ id: sql.includes("'sleep'") ? "nap" : sql.includes("'medicine'") ? "dose" : "feed" }];

describe("reading the log", () => {
  it("asks for the three reads in one request", async () => {
    const { posts, read } = page((b) => ({ results: b.statements.map((s) => ({ rows: rowsFor(s.sql) })) }));
    expect((await read()).map((e) => e.id)).toEqual(["feed", "nap", "dose"]);
    expect(posts).toHaveLength(1);
  });

  it("asks one at a time when together they are too large, and keeps doing so", async () => {
    const { posts, read } = page((b) => (b.statements ? { status: 413, error: "Query response too large" } : { rows: rowsFor(b.sql) }));
    expect((await read()).map((e) => e.id)).toEqual(["feed", "nap", "dose"]);
    expect(posts).toHaveLength(4);
    await read();
    expect(posts).toHaveLength(7);
    expect(posts.slice(4).every((b) => typeof b.sql === "string")).toBe(true);
  });

  it("any other failure is a failed read, not a reason to ask again", async () => {
    const { posts, read } = page(() => ({ status: 503, error: "Service unavailable" }));
    await expect(read()).rejects.toThrow("Service unavailable");
    expect(posts).toHaveLength(1);
  });
});
