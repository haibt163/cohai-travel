import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSeoHead, buildWebsiteScripts, localizedHref, resolveSiteUrl, SITE_NAME } from "./seo.ts";

test("production never falls back to localhost", () => {
  assert.equal(resolveSiteUrl(undefined, false), undefined);
  assert.equal(resolveSiteUrl("  ", false), undefined);
  assert.equal(resolveSiteUrl("http://localhost:3000", false), undefined);
  assert.equal(resolveSiteUrl("http://127.0.0.1:8080", false), undefined);
  assert.equal(resolveSiteUrl("http://example.com", false), undefined);
});

test("malformed or non-http values are rejected instead of throwing later", () => {
  assert.equal(resolveSiteUrl("example.com", false), undefined);
  assert.equal(resolveSiteUrl("ftp://example.com", false), undefined);
});

test("dev keeps a localhost fallback and allows localhost values", () => {
  assert.equal(resolveSiteUrl(undefined, true), "http://localhost:3000");
  assert.equal(resolveSiteUrl("http://localhost:8080/", true), "http://localhost:8080");
});

test("a real public URL is normalised without a trailing slash", () => {
  assert.equal(resolveSiteUrl("https://www.example.com/", false), "https://www.example.com");
});

test("seoHead emits canonical, og:url and hreflang from the public URL", () => {
  const head = buildSeoHead("https://www.example.com", {
    title: "Tours",
    pathname: "/en/tours",
    locale: "en",
    alternatePathname: (l) => `/${l}/tours`,
  });
  assert.deepEqual(head.links[0], { rel: "canonical", href: "https://www.example.com/en/tours" });
  assert.ok(head.meta.some((m) => "property" in m && m.property === "og:url" && m.content === "https://www.example.com/en/tours"));
  assert.deepEqual(
    head.links.filter((l) => l.rel === "alternate").map((l) => l.hrefLang),
    ["en", "vi", "x-default"],
  );
});

test("seoHead omits canonical, og:url and hreflang when no public URL is known", () => {
  const head = buildSeoHead(undefined, {
    title: "Tours",
    pathname: "/en/tours",
    image: "/media/x.jpg",
    locale: "en",
    alternatePathname: (l) => `/${l}/tours`,
  });
  assert.equal(head.links.length, 0);
  assert.ok(!head.meta.some((m) => "property" in m && (m.property === "og:url" || m.property === "og:image")));
  assert.ok(!JSON.stringify(head).includes("localhost"));
});


test("SEO metadata declares the accented site name", () => {
  const head = buildSeoHead("https://cohaitravel.com", {
    title: "Stays | Cô Hai Travel",
    pathname: "/en/stays",
  });
  assert.equal(SITE_NAME, "Cô Hai Travel");
  assert.ok(head.meta.some(
    (meta) => "property" in meta && meta.property === "og:site_name" && meta.content === SITE_NAME,
  ));
});

test("homepage WebSite schema identifies the domain root, not a locale subdirectory", () => {
  const scripts = buildWebsiteScripts("https://cohaitravel.com");
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].type, "application/ld+json");
  assert.deepEqual(JSON.parse(scripts[0].children), {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Cô Hai Travel",
    alternateName: "cohaitravel.com",
    url: "https://cohaitravel.com/",
  });
  assert.deepEqual(buildWebsiteScripts(undefined), []);
});

test("Vietnamese pages are self-canonical and point to both language equivalents", () => {
  const head = buildSeoHead("https://cohaitravel.com", {
    title: "Hành trình | Cô Hai Travel",
    pathname: "/vn/tours",
    locale: "vn",
    alternatePathname: (locale) => `/${locale}/tours`,
  });
  assert.deepEqual(head.links, [
    { rel: "canonical", href: "https://cohaitravel.com/vn/tours" },
    { rel: "alternate", hrefLang: "en", href: "https://cohaitravel.com/en/tours" },
    { rel: "alternate", hrefLang: "vi", href: "https://cohaitravel.com/vn/tours" },
    { rel: "alternate", hrefLang: "x-default", href: "https://cohaitravel.com/en/tours" },
  ]);
});

test("crawlable language URLs preserve the path, query and fragment", () => {
  assert.equal(localizedHref("/", "", "", "vn"), "/vn");
  assert.equal(localizedHref("/en/stays", "", "", "vn"), "/vn/stays");
  assert.equal(localizedHref("/vn/tours/", "?chapter=nature", "details", "en"),
    "/en/tours?chapter=nature#details");
  assert.equal(localizedHref("/vn/tours", "", "#details", "en"), "/en/tours#details");
  assert.equal(localizedHref("/tours", "?chapter=beach", "", "vn"), "/vn/tours?chapter=beach");
});
