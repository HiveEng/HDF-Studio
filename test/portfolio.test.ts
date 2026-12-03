import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine/core";
import { makePortfolioPdf, makeSamplePdf } from "./fixtures";

test("portfolio: reads columns, folders and files of a PDF collection", () => {
  const e = new Engine();
  const { id, pageCount } = e.open(makePortfolioPdf());
  assert.equal(pageCount, 1); // just the cover page
  const p = e.portfolio(id);
  assert.ok(p);
  assert.equal(p.view, "details");
  assert.deepEqual(p.fields.map((f) => [f.key, f.type]), [["File", "F"], ["From", "S"], ["Received", "D"], ["Size", "Size"]]);
  assert.deepEqual(p.folders.map((f) => [f.id, f.name, f.parent]), [[1, "Fw_ City Open Records Request", null], [2, "Attachments", 1]]);
  assert.equal(p.rootFolder, 1);
  assert.deepEqual(p.sort, [{ key: "Received", ascending: true }]);
  const byName = Object.fromEntries(p.items.map((i) => [i.name, i]));
  assert.deepEqual(Object.keys(byName).sort(), ["0001 Open Records Request.pdf", "0002 RE Open Records Request.pdf", "Fee schedule.csv"]);
  const first = byName["0001 Open Records Request.pdf"];
  assert.equal(first.folder, 1);
  assert.equal(first.pdf, true);
  assert.equal(first.values.From.text, "City Clerk");
  assert.equal(first.values.Received.text, "2026-05-12 14:15");
  assert.equal(first.modified, "2026-05-14 09:30");
  assert.equal(byName["Fee schedule.csv"].folder, 2);
  assert.equal(byName["Fee schedule.csv"].pdf, false);
  // Embedded PDFs open as documents of their own.
  const inner = e.open(e.getAttachment(id, first.key), first.name);
  assert.equal(inner.pageCount, 2);
});

test("portfolio: ordinary PDFs aren't portfolios; attachments panel shows real file names", () => {
  const e = new Engine();
  const { id } = e.open(makeSamplePdf(1));
  assert.equal(e.portfolio(id), null);
  const { id: pid } = e.open(makePortfolioPdf());
  const list = e.attachments(pid);
  assert.deepEqual(list.map((a) => a.name), ["0001 Open Records Request.pdf", "0002 RE Open Records Request.pdf", "Fee schedule.csv"]);
  assert.equal(list[0].key, "<1>0001 Open Records Request.pdf");
  assert.ok(e.getAttachment(pid, list[2].key).length > 0);
});
