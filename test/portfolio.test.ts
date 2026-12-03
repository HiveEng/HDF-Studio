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

test("create portfolio: files in order with folders and a generated cover, reads back as a portfolio", () => {
  const e = new Engine();
  const csv = new TextEncoder().encode("a,b\n1,2\n");
  const bytes = e.createPortfolio([
    { name: "Calcs.pdf", data: makeSamplePdf(2, "Calcs") },
    { name: "Plan.pdf", data: makeSamplePdf(1, "Plan"), folder: "Drawings/Structural" },
    { name: "Loads.csv", data: csv, folder: "Drawings", description: "Load table" },
    { name: "Calcs.pdf", data: makeSamplePdf(1, "Calcs v2") },
  ], { title: "Job 2417 submittal" });
  const { id, pageCount, title } = e.open(bytes);
  assert.equal(pageCount, 1);
  assert.equal(title, "Job 2417 submittal");
  const p = e.portfolio(id)!;
  assert.ok(p);
  assert.deepEqual(p.folders.map((f) => f.name), ["Job 2417 submittal", "Drawings", "Structural"]);
  assert.equal(p.folders[2].parent, p.folders[1].id);
  assert.deepEqual(p.sort, [{ key: "Order", ascending: true }]);
  const order = [...p.items].sort((a, b) => Number(a.values.Order.sort) - Number(b.values.Order.sort));
  assert.deepEqual(order.map((i) => i.name), ["Calcs.pdf", "Plan.pdf", "Loads.csv", "Calcs (2).pdf"]);
  assert.equal(order[0].folder, p.rootFolder);
  assert.equal(order[1].folder, p.folders[2].id);
  assert.equal(order[2].description, "Load table");
  assert.deepEqual(e.getAttachment(id, order[2].key), csv);
  assert.equal(e.open(e.getAttachment(id, order[3].key)).pageCount, 1);
  assert.equal(e.search(id, "Plan.pdf").length, 1); // listed on the cover
});

test("create portfolio: a PDF cover keeps its pages; no folders means no folder tree", () => {
  const e = new Engine();
  const bytes = e.createPortfolio([{ name: "a.txt", data: new TextEncoder().encode("hi") }], { title: "T", cover: makeSamplePdf(2, "Cover") });
  const { id, pageCount } = e.open(bytes);
  assert.equal(pageCount, 2);
  const p = e.portfolio(id)!;
  assert.equal(p.folders.length, 0);
  assert.deepEqual(p.items.map((i) => [i.key, i.name, i.pdf]), [["a.txt", "a.txt", false]]);
});
