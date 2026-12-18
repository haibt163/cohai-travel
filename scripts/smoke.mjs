#!/usr/bin/env node
/**
 * Server-route smoke test using the same PGLite path as local development.
 *
 * CI does not provide Neon, so this starts Vite directly with DATABASE_URL
 * unset. That exercises the dev-server PGLite bootstrap, migrations, and
 * schema verification before real catalog requests are made.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const port = Number(process.env.SMOKE_PORT ?? 3000);
const baseUrl = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [
  "scripts/with-app-env.mjs",
  "vite",
  "dev",
  // The bundled config loader can stall on Windows before the server starts.
  ...(process.platform === "win32" ? ["--configLoader", "runner"] : []),
  "--host",
  "127.0.0.1",
  "--port",
  String(port),
], {
  env: {
    ...process.env,
    DATABASE_URL: "",
    VITE_SITE_URL: baseUrl,
    BETTER_AUTH_SECRET:
      process.env.BETTER_AUTH_SECRET ?? "ci-only-secret-that-is-at-least-32-bytes-long",
    BETTER_AUTH_URL: baseUrl,
    VITE_BETTER_AUTH_URL: baseUrl,
    PORT: String(port),
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
server.stdout.on("data", (chunk) => {
  output += chunk.toString();
});
server.stderr.on("data", (chunk) => {
  output += chunk.toString();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(path) {
  const response = await fetch(`${baseUrl}${path}`);
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `GET ${path} returned HTTP ${response.status}\n${body.slice(0, 1200)}\n${output.trim()}`,
    );
  }
  if (/provenance_state does not exist|Something went wrong/i.test(body)) {
    throw new Error(
      `GET ${path} returned an application error page\n${body.slice(0, 1200)}\n${output.trim()}`,
    );
  }
  return { response, body };
}

function attr(tag, name) {
  return tag.match(new RegExp("\\s" + name + '="([^"]*)"', "i"))?.[1];
}

function tags(html, name) {
  return [...html.matchAll(new RegExp("<" + name + "\\b[^>]*>", "gi"))].map((match) => match[0]);
}

function assertPageSeo(html, { canonical, en, vn, language, languageHref }) {
  assert.equal(attr(tags(html, "html")[0] ?? "", "lang"), language, "server-rendered language");
  const links = tags(html, "link");
  const canonicalLinks = links.filter((tag) => attr(tag, "rel") === "canonical");
  assert.deepEqual(canonicalLinks.map((tag) => attr(tag, "href")), [baseUrl + canonical]);
  const alternateLinks = links.filter((tag) => attr(tag, "rel") === "alternate");
  for (const [lang, path] of [["en", en], ["vi", vn], ["x-default", en]]) {
    assert.ok(alternateLinks.some((tag) =>
      attr(tag, "hreflang") === lang && attr(tag, "href") === baseUrl + path),
    "missing alternate: " + lang + " " + path);
  }
  const nextLang = language === "vi" ? "en" : "vi";
  assert.ok(tags(html, "a").some((tag) =>
    attr(tag, "hreflang") === nextLang && attr(tag, "href") === languageHref),
  "missing crawlable language link: " + languageHref);
}

function assertWebsiteSchema(html) {
  const schemas = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/gis)]
    .map((match) => JSON.parse(match[1]))
    .filter((schema) => schema["@type"] === "WebSite");
  assert.equal(schemas.length, 1, "exactly one WebSite schema");
  assert.equal(schemas[0].name, "Cô Hai Travel");
  assert.equal(schemas[0].url, baseUrl + "/");
}

try {
  let response;
  let lastError;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) {
      throw new Error(
        `development server exited with code ${server.exitCode}\n${output.trim()}`,
      );
    }
    try {
      response = await fetch(`${baseUrl}/robots.txt`);
      break;
    } catch (err) {
      lastError = err;
      await sleep(250);
    }
  }

  if (!response) {
    throw new Error(
      `server did not become ready: ${lastError?.message ?? "unknown error"}\n${output.trim()}`,
    );
  }
  if (!response.ok) {
    throw new Error(`GET /robots.txt returned HTTP ${response.status}\n${output.trim()}`);
  }

  const body = await response.text();
  if (
    !/^User-agent:\s*\*\s*$/m.test(body) ||
    !/Sitemap:\s+.+\/sitemap\.xml\s*$/m.test(body)
  ) {
    throw new Error("GET /robots.txt did not return the expected robots directives");
  }

  for (const path of ["/en/destinations", "/en/travel-notes", "/vn/travel-notes", "/en/contact"]) {
    const page = await get(path);
    if (!/Cô Hai Travel/i.test(page.body)) {
      throw new Error(`GET ${path} did not render the CoHai Travel application shell`);
    }
    console.log(`[smoke] GET ${path} -> ${page.response.status}; application route verified.`);
  }

  for (const [path, canonical, en, vn, language, languageHref] of [
    ["/", "/en", "/en", "/vn", "en", "/vn"],
    ["/en/", "/en", "/en", "/vn", "en", "/vn"],
    ["/vn", "/vn", "/en", "/vn", "vi", "/en"],
    ["/vn?audit=1", "/vn", "/en", "/vn", "vi", "/en?audit=1"],
    ["/en/tours", "/en/tours", "/en/tours", "/vn/tours", "en", "/vn/tours"],
    ["/vn/tours", "/vn/tours", "/en/tours", "/vn/tours", "vi", "/en/tours"],
    ["/vn/tours?chapter=nature", "/vn/tours", "/en/tours", "/vn/tours", "vi", "/en/tours?chapter=nature"],
    ["/en/stays", "/en/stays", "/en/stays", "/vn/stays", "en", "/vn/stays"],
    ["/vn/stays", "/vn/stays", "/en/stays", "/vn/stays", "vi", "/en/stays"],
  ]) {
    const { body: html } = await get(path);
    assertPageSeo(html, { canonical, en, vn, language, languageHref });
    if (canonical === "/en" || canonical === "/vn") assertWebsiteSchema(html);
    if (canonical === "/vn") assert.match(html, /Một tập bản đồ phía đông, viết chậm\./);
    console.log("[smoke] GET " + path + " -> 200; localized crawler HTML verified.");
  }

  const sitemap = await get("/sitemap.xml");
  const entries = [...sitemap.body.matchAll(/<url>(.*?)<\/url>/gs)].map((match) => match[1]);
  const locations = new Set(entries.map((entry) => entry.match(/<loc>(.*?)<\/loc>/)?.[1]));
  assert.equal(locations.size, entries.length, "sitemap has duplicate or missing loc entries");
  for (const path of ["/en", "/vn", "/en/tours", "/vn/tours", "/en/stays", "/vn/stays", "/en/travel-notes", "/vn/travel-notes"]) {
    assert.ok(locations.has(baseUrl + path), "sitemap missing " + path);
  }
  for (const entry of entries) {
    const loc = entry.match(/<loc>(.*?)<\/loc>/)?.[1];
    assert.ok(loc?.startsWith(baseUrl + "/en") || loc?.startsWith(baseUrl + "/vn"), "non-localized sitemap URL");
    const suffix = new URL(loc).pathname.slice(3);
    const en = baseUrl + "/en" + suffix;
    const vn = baseUrl + "/vn" + suffix;
    assert.ok(locations.has(en) && locations.has(vn), "missing sitemap language pair for " + loc);
    for (const [lang, target] of [["en", en], ["vi", vn], ["x-default", en]]) {
      assert.ok(entry.includes('hreflang="' + lang + '" href="' + target + '"'), "missing sitemap alternate for " + loc);
    }
  }
  console.log("[smoke] GET /sitemap.xml -> 200; " + entries.length + " canonical and reciprocal locale entries verified.");

  if (!/\[db\] applied 0010_repair_provenance_schema|\[db\] applying/.test(output)) {
    throw new Error(
      "development server did not report a PGLite migration pass; migration bootstrap was not exercised",
    );
  }
  console.log("[smoke] PGLite migration bootstrap reported successfully.");
  console.log("[smoke] GET /robots.txt -> 200; robots directives verified.");
} finally {
  server.kill("SIGTERM");
  await sleep(250);
  if (server.exitCode === null) server.kill("SIGKILL");
}

if (output.trim()) console.log(output.trim());
