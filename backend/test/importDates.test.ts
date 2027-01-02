// The server this file starts runs on UTC, like the live one (it inherits this process's environment).
process.env.TZ = "UTC";

import { api, resetDb, staffTokens, startServer, stopServer } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

before(startServer);
after(stopServer);
beforeEach(resetDb);

const row = (wallet: string, date: string) => ({
  wallet_no: wallet, ref_no: "Crew", amount: "3000", limit: "3000", customer_name: `Employee ${wallet}`, email_id: `${wallet}@test.local`,
  valid_from: "01-Nov-2026", valid_to: date, Grade: "G1", DOJ: date, "Cost Center": "Toit - Bengaluru", LWD: date,
});

// Typed-in dates are day first (India). Dots and two-digit years used to fall through to JavaScript's own date
// parser, which reads them month first: 01.12.2026 and 01-12-26 were saved as 12 Jan 2026 with no warning.
test("upload dates are read day first, dots and two-digit years included", async () => {
  const { hr } = await staffTokens();
  const formats = ["01-Dec-2026", "1-Dec-2026", "01/12/2026", "01-12-2026", "01.12.2026", "01-12-26", "1/12/26", "01.12.26", "01-Dec-26", "2026-12-01"];
  const res = await api("/api/admin/employees/import", { token: hr, body: { rows: formats.map((f, i) => row(String(7001 + i), f)) } });
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const { prisma } = await import("../src/db");
  for (const [i, f] of formats.entries()) {
    const e = await prisma.employee.findUniqueOrThrow({ where: { employeeCode: String(7001 + i) } });
    for (const [field, d] of [["valid_to", e.walletValidTo], ["DOJ", e.dateOfJoining], ["LWD", e.lastWorkingDay]] as const) {
      assert.equal(d?.toISOString().slice(0, 10), "2026-12-01", `${field} typed as ${f}`);
    }
  }
});

test("a date that only works month first is refused, never guessed", async () => {
  const { hr } = await staffTokens();
  const res = await api("/api/admin/employees/import", { token: hr, body: { rows: [row("7101", "12/31/2026")] } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "import_rejected");
  assert.match(JSON.stringify(res.body.problems), /not a date/);
});
