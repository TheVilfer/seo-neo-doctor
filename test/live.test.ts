import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { readLive } from "../src/sources/live.ts";

async function serve(listener: RequestListener, run: (origin: string) => Promise<void>) {
  const server = createServer(listener);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test("sitemap URLs of the production host are requested from the given origin", () =>
  serve((req, res) => {
    if (req.url === "/sitemap.xml") return void res.end(`<urlset><url><loc>https://prod.example/a/</loc></url><url><loc>https://prod.example/gone</loc></url></urlset>`);
    if (req.url === "/robots.txt") return void res.end("User-agent: *\nAllow: /");
    res.setHeader("content-type", "text/html");
    if (req.url === "/gone") res.statusCode = 404;
    res.end("<h1>x</h1>");
  }, async (origin) => {
    const site = await readLive(origin, { maxPages: 10 });
    assert.deepEqual([...site.pages].map(([path, page]) => [path, page.status]).toSorted(), [["/", 200], ["/a", 200], ["/gone", 404]]);
    assert.deepEqual(site.notChecked.map((item) => item.target), ["/gone"]);
  }));

test("a blocked site is not checked and gets one request", async () => {
  for (const respond of [
    (res: import("node:http").ServerResponse) => res.writeHead(302, { location: "/showcaptcha?x=1" }).end(),
    (res: import("node:http").ServerResponse) => res.writeHead(302, { location: "http://10.0.0.1/" }).end(),
    (res: import("node:http").ServerResponse) => res.writeHead(429).end(),
    () => {},
  ]) {
    let requests = 0;
    await serve((_, res) => { requests++; respond(res); }, async (origin) => {
      const site = await readLive(origin, { maxPages: 10, timeoutMs: 300 });
      assert.equal(site.pages.size, 0);
      assert.equal(site.notChecked.length, 1);
      assert.equal(requests, 1);
    });
  }
});

test("a sitemap cannot send requests to another host", () =>
  serve((_, res) => { res.statusCode = 500; res.end("internal"); }, async (internal) => {
    const { host } = new URL(internal);
    const urls: string[] = [];
    await serve((req, res) => {
      urls.push(req.url!);
      if (req.url === "/sitemap.xml") return void res.end(`<urlset><url><loc>https://prod.example//${host}/secret</loc></url><url><loc>file:///etc/passwd</loc></url></urlset>`);
      res.setHeader("content-type", "text/html");
      res.end("<h1>x</h1>");
    }, async (origin) => {
      const site = await readLive(origin, { maxPages: 10 });
      assert.ok([...site.pages.values()].every((page) => page.status === 200));
      assert.deepEqual(urls.toSorted(), ["/", `//${host}/secret`, "/robots.txt", "/seo-neo-doctor-missing-page", "/sitemap.xml"].toSorted());
    });
  }));
