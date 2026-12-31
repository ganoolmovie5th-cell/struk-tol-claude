import { test } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/struk.mjs";
import { parseDate } from "../parse-date.mjs";

function call(query) {
  return new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
    handler({ query }, res);
  });
}
const CARD = "1234567890123456";
const ok = { card: CARD, from: "2025-01-01", to: "2025-01-31" };
const realFetch = globalThis.fetch;
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const restore = () => { globalThis.fetch = realFetch; };

test("providers list", async () => {
  const { body } = await call({ list: "providers" });
  assert.ok(body.providers.length >= 7);
  assert.equal(body.providers.find((p) => p.id === "ctp").enabled, false);
  assert.ok(body.providers.every((p) => "id" in p && "name" in p));
});

test("rejects missing params", async () => {
  assert.equal((await call({})).code, 400);
  assert.equal((await call({ card: CARD, from: "2025-01-01" })).code, 400);
});

test("rejects bad card numbers and array params", async () => {
  for (const card of ["123", "12345678901234567", "abcd567890123456", ["1234567890123456", "1234567890123456"]]) {
    assert.equal((await call({ ...ok, card })).code, 400, String(card));
  }
});

test("rejects invalid, reversed and oversized date ranges", async () => {
  for (const [from, to] of [["2025-13-01", "2025-13-02"], ["2025-02-30", "2025-03-01"], ["01-01-2025", "31-01-2025"], ["x", "y"], [["2025-01-01", "2025-01-02"], "2025-01-31"]]) {
    const r = await call({ ...ok, from, to });
    assert.equal(r.code, 400, `${from}..${to}`);
  }
  assert.match((await call({ ...ok, from: "2025-02-01", to: "2025-01-01" })).body.error, /setelah/);
  assert.match((await call({ ...ok, from: "2024-01-01", to: "2025-06-01" })).body.error, /maksimal/);
  // tepat 366 hari (tahun kabisat) masih diterima; ctp nonaktif jadi tidak ada request keluar
  assert.equal((await call({ ...ok, from: "2024-01-01", to: "2025-01-01", providers: "ctp" })).code, 200);
});

test("a failing operator does not break the others; rows are mapped and sorted newest first", async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("astratol")) {
      return reply({ data: [
        { tgl_transaksi: "05/01/2025 08:30", gb_asal: "A", gb_tujuan: "B", tarif: 10000, saldo: 90000, gol: "I", struk_no: "S1", bank: "BNI" },
        { tgl_transaksi: "20/01/2025 18:05", gb_tujuan: "C", tarif: 5000 },
      ] });
    }
    if (u.includes("serbaraja")) return reply({}, 503);
    throw new Error("unexpected " + u);
  };
  try {
    const { code, body } = await call({ ...ok, providers: "astra,serbaraja" });
    assert.equal(code, 200);
    const astra = body.perOperator.find((o) => o.id === "astra");
    const serba = body.perOperator.find((o) => o.id === "serbaraja");
    assert.equal(astra.count, 2);
    assert.match(serba.error, /503/);
    assert.deepEqual(body.transactions.map((t) => t.timestampISO), ["2025-01-20T18:05", "2025-01-05T08:30"]);
    const first = body.transactions[1];
    assert.equal(first.gate, "A → B");
    assert.equal(first.amount, 10000);
    assert.equal(first.receiptNo, "S1");
    assert.equal(body.transactions[0].gate, "C");
  } finally { restore(); }
});

test("only selected providers are called and disabled ones never are", async () => {
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); return reply({ data: [] }); };
  try {
    await call({ ...ok, providers: "astra,ctp" });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /astratol/);
  } finally { restore(); }
});

test("card number and dates are sent to the operator encoded, not interpolated", async () => {
  let url;
  globalThis.fetch = async (u) => { url = String(u); return reply({ data: [] }); };
  try {
    await call({ ...ok, providers: "serbaraja" });
    const q = new URL(url).searchParams;
    assert.equal(q.get("cardNumber"), CARD);
    assert.equal(q.get("dateFrom"), "2025-01-01");
  } finally { restore(); }
});

test("parseDate formats", () => {
  assert.equal(parseDate("31/10/2025 08:30"), "2025-10-31T08:30");
  assert.equal(parseDate("31-10-2025"), "2025-10-31");
  assert.equal(parseDate("2025-10-31 08:30"), "2025-10-31T08:30");
  assert.equal(parseDate("5 Maret 2025 07.05"), "2025-03-05T07:05");
  assert.equal(parseDate("5 Marchx 2025"), null);
  assert.equal(parseDate(""), null);
  assert.equal(parseDate(null), null);
});
