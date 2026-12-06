import fs from "node:fs";
import path from "node:path";

export function createActivityStore(photoDirectory, { timezone = "America/New_York", now = () => new Date() } = {}) {
  const file = path.join(photoDirectory, ".activity.json");
  const counterFile = path.join(photoDirectory, ".activity-counter.json");
  let counter = fs.existsSync(counterFile) ? JSON.parse(fs.readFileSync(counterFile, "utf8")) : { completedOffset: 0, resetAt: null };
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const jobs = new Map(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).map((job) => [job.id, job]) : []);
  const persist = () => {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify([...jobs.values()]));
    fs.renameSync(`${file}.tmp`, file);
  };
  for (const job of jobs.values()) {
    if (job.status === "processing") {
      job.status = "interrupted";
      job.finishedAt = now().toISOString();
    }
  }
  // Import existing app-generated outputs once; source and print copies are excluded.
  for (const name of fs.readdirSync(photoDirectory)) {
    const match = /^(\d{13})-([a-f0-9]+)\.jpg$/.exec(name);
    if (!match) continue;
    const id = name.slice(0, -4);
    if (jobs.has(id)) continue;
    const finishedAt = fs.statSync(path.join(photoDirectory, name)).mtime.toISOString();
    jobs.set(id, { id, status: "completed", finishedAt, imported: true });
  }
  persist();

  return {
    start(id, style) {
      jobs.set(id, { id, style, status: "processing", startedAt: now().toISOString() });
      persist();
    },
    finish(id, status, details = {}) {
      Object.assign(jobs.get(id), { ...details, status, finishedAt: now().toISOString() });
      persist();
    },
    resetCompletedTotal() {
      const next = { completedOffset: [...jobs.values()].filter((job) => job.status === "completed").length, resetAt: now().toISOString() };
      fs.writeFileSync(`${counterFile}.tmp`, JSON.stringify(next));
      fs.renameSync(`${counterFile}.tmp`, counterFile);
      counter = next;
      return this.snapshot();
    },
    snapshot(requestedPage = 1, requestedPageSize = 12) {
      const current = now();
      const today = day.format(current);
      const all = [...jobs.values()];
      const count = (status, daily = false) => all.filter((job) => job.status === status && (!daily || day.format(new Date(job.finishedAt)) === today)).length;
      const ordered = [...all].sort((a, b) => (b.startedAt || b.finishedAt).localeCompare(a.startedAt || a.finishedAt) || b.id.localeCompare(a.id));
      const pageSize = [20, 40, 80].includes(requestedPageSize) ? requestedPageSize : 12;
      const pages = Math.max(1, Math.ceil(ordered.length / pageSize));
      const page = Number.isSafeInteger(requestedPage) ? Math.max(1, Math.min(requestedPage, pages)) : 1;
      const offset = (page - 1) * pageSize;
      return {
        activityPagination: { page, pages, pageSize, total: ordered.length },
        updatedAt: current.toISOString(), timezone, today,
        completedResetAt: counter.resetAt,
        completed: { total: Math.max(0, count("completed") - counter.completedOffset), today: count("completed", true) },
        failed: { total: count("failed"), today: count("failed", true) },
        interrupted: count("interrupted"),
        processing: all.filter((job) => job.status === "processing"),
        recent: ordered.slice(offset, offset + pageSize),
      };
    },
  };
}
