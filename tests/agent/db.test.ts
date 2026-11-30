import { describe, it, expect, vi } from "vitest";

describe("database driver", () => {
  it("creates the schema and round-trips rows on the in-process database", async () => {
    const { q, resetDbForTests } = await import("@/lib/db");
    await resetDbForTests();
    await q(`INSERT INTO upload_log (created_at, filename, ok) VALUES ($1,$2,$3)`, [1, "a.xlsx", true]);
    const rows = await q<{ filename: string; ok: boolean }>(`SELECT filename, ok FROM upload_log`);
    expect(rows).toEqual([{ filename: "a.xlsx", ok: true }]);
  });

  it("resetDbForTests empties every table", async () => {
    const { q, resetDbForTests } = await import("@/lib/db");
    await q(`INSERT INTO upload_log (created_at, filename, ok) VALUES ($1,$2,$3)`, [2, "b.xlsx", false]);
    await resetDbForTests();
    for (const t of ["events", "guests", "messages", "alerts", "upload_log"]) {
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`);
      expect(n, t).toBe(0);
    }
  });

  it("without DB_DRIVER the Neon path is used and needs DATABASE_URL", async () => {
    const saved = process.env.DB_DRIVER;
    delete process.env.DB_DRIVER;
    vi.resetModules();
    try {
      const { q, resetDbForTests } = await import("@/lib/db");
      await expect(q(`SELECT 1`)).rejects.toThrow("DATABASE_URL is not set");
      await expect(resetDbForTests()).rejects.toThrow(/DB_DRIVER=pglite/);
    } finally {
      process.env.DB_DRIVER = saved;
      vi.resetModules();
    }
  });
});
