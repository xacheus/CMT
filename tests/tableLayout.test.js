import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const count = (haystack, needle) => haystack.split(needle).length - 1;

test("the global table system keeps a per-table minimum width and never wraps headings or short values", () => {
  const css = read("src/styles.css");
  // The wrapper owns sideways scrolling; the page never does.
  assert.match(css, /\.table-wrap \{[^}]*overflow-x: auto/, "table wrapper scrolls horizontally");
  assert.match(css, /\.table-wrap \{[^}]*max-width: 100%/, "table wrapper is bounded by its card");
  // The table keeps its minimum width instead of being crushed to fit.
  assert.match(css, /table \{[^}]*min-width: var\(--cmt-table-min-width, 640px\)/, "tables keep a minimum width");
  // Headings and short values (references, amounts, dates) stay on one line.
  assert.match(css, /th \{[^}]*white-space: nowrap/, "headings never wrap letter by letter");
  assert.match(css, /td \{ white-space: nowrap/, "short cell values never wrap");
  // Only explicitly marked long-description cells may wrap, in a bounded column.
  assert.match(css, /td\.td-wrap \{[^}]*white-space: normal/, "long descriptions wrap in a controlled way");
  // The shared component exists and carries the minimum-width contract.
  const ui = read("src/components/ui.jsx");
  assert.match(ui, /export const DataTable/, "reusable DataTable component exists");
  assert.match(ui, /--cmt-table-min-width/, "DataTable sets the per-table minimum width");
});

test("every page table in the app uses the shared DataTable wrapper", () => {
  for (const page of ["src/pages/Passenger.jsx", "src/pages/Driver.jsx", "src/pages/Admin.jsx", "src/pages/AdminLocations.jsx"]) {
    const source = read(page);
    assert.equal(count(source, "<table"), count(source, "<DataTable"), `${page}: every <table> is inside <DataTable>`);
    assert.equal(count(source, "</table>"), count(source, "</DataTable>"), `${page}: every table closes its DataTable`);
    assert.equal(count(source, 'className="table-wrap"'), 0, `${page}: no ad-hoc table wrappers remain`);
    assert.match(source, /DataTable[,\s}]/, `${page}: DataTable is imported`);
  }
});

test("driver profile 'missing' requires a fetched snapshot, and a safe recovery flow exists", () => {
  const driver = read("src/pages/Driver.jsx");
  assert.match(driver, /request\.fetched && !request\.loading/, "missing is only reported after a snapshot arrives");
  assert.match(driver, /verificationStatus: "pending", isOnline: false/, "recovery creates a pending application only");
  assert.match(driver, /existing\.exists/, "recovery re-reads before writing so it cannot duplicate a profile");
  const data = read("src/lib/firestoreData.js");
  assert.match(data, /fetched: true/, "document subscriptions report when a snapshot arrived");
  assert.match(data, /failed-precondition/, "collection subscriptions fall back when the composite index is missing");
});

test("push and email configuration reuse the existing names and tolerate pasted formatting", () => {
  const env = read("src/lib/env.js");
  assert.match(env, /VITE_FCM_VAPID_KEY/, "primary public push key name is kept");
  assert.match(env, /VITE_FIREBASE_VAPID_KEY/, "deployed alias is accepted");
  assert.match(read(".env.example"), /VITE_FCM_VAPID_KEY=/, "push key is documented");
  const emailService = read("functions/emailService.js");
  assert.match(emailService, /BREVO_API_KEY/, "existing Brevo key name is reused");
  assert.match(emailService, /BREVO_SENDER_EMAIL/, "existing Brevo sender name is reused");
  assert.match(emailService, /BREVO_SENDER_NAME/, "existing Brevo sender-name variable is reused");
  assert.match(emailService, /cleanValue/, "pasted credentials are trimmed before use");
});
