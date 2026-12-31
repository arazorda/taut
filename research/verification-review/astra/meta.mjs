// Only the old pilot runner uses Bun's directory alias. Leave the frozen files intact.
import { registerHooks } from "node:module";
registerHooks({
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (!url.endsWith("/phase0/0d-audit-pilot/repair_tasks.ts")) return r;
    return {
      ...r,
      source: Buffer.from(r.source)
        .toString()
        .replace("import.meta.dir;", "import.meta.dirname;"),
    };
  },
});
