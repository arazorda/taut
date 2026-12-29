// Scope each gate to its own process tree. A gate can start several suites
// through nested Node/Bun processes. Give Chrome a durable marker too, since
// renderers can outlive the browser process and get reparented to init.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const run = process.env.TAUT_TEST_PROFILE_ID ??= randomUUID();
export const profilePrefix = "taut_cdp_profile_" + run + "_";

function processes(columns: string): string {
  const ps = spawnSync("ps", ["-axww", "-o", columns], { encoding: "utf8", maxBuffer: 16 << 20 });
  if (ps.status !== 0) throw ps.error ?? Error("Cannot inspect test processes: " + ps.stderr);
  return ps.stdout;
}

export function countSolvers(table: string, owner: number): number {
  const children = new Map<number, number[]>();
  const solvers = new Set<number>();
  for (const line of table.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const [, id, parent, group, name] = m;
    if (/(^|\/)\(?z3\)?(?: <defunct>)?$/.test(name.trim())) solvers.add(+id);
    // Include reparented processes only in a group led by this runner.
    const ppid = +parent === 1 && +group === owner ? owner : +parent;
    const kids = children.get(ppid) ?? [];
    kids.push(+id);
    children.set(ppid, kids);
  }
  const seen = new Set([owner]);
  let count = 0;
  for (const pid of seen) {
    for (const id of children.get(pid) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (solvers.has(id)) count++;
    }
  }
  return count;
}

export function countTestZ3(): number {
  return countSolvers(processes("pid=,ppid=,pgid=,comm="), process.pid);
}

export function countOrphanTestChromium(): number {
  return processes("args=").split("\n").filter(line =>
    line.includes("--user-data-dir=") && line.includes(profilePrefix)).length;
}
