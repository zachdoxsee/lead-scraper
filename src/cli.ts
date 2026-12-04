/**
 * npm run find -- searches/<name>.json [--source osm|google] [--dry-run]
 *
 * Reads .env if there is one. Problems the person can fix come out as one
 * plain message, never a stack trace. Ctrl-C once saves what is done; twice
 * quits at once.
 */
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadSearch } from "./config.ts";
import { UserError } from "./http.ts";
import { consoleReporter } from "./progress.ts";
import { run } from "./run.ts";

const USAGE = `Usage: npm run find -- searches/<name>.json [--source osm|google] [--dry-run]

  --source osm      use OpenStreetMap (free, no key) whatever the search file says
  --source google   use Google Maps (needs GOOGLE_MAPS_API_KEY in .env)
  --dry-run         look up the places and show the plan, without searching

Search files live in searches/. The README explains them, and Claude Code can write one for you.`;

type Args = { file: string | null; source?: "osm" | "google"; dryRun: boolean; help: boolean };

export function parseArgs(argv: string[]): Args {
  const out: Args = { file: null, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--source" || a.startsWith("--source=")) {
      const v = a.includes("=") ? a.split("=")[1] : argv[++i];
      if (v !== "osm" && v !== "google") throw new UserError(`--source must be "osm" or "google".`);
      out.source = v;
    } else if (a.startsWith("-")) throw new UserError(`Unknown option ${a}.\n\n${USAGE}`);
    else if (out.file) throw new UserError(`Give one search file at a time.\n\n${USAGE}`);
    else out.file = a;
  }
  return out;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.file) {
    console.log(USAGE);
    return args.help ? 0 : 1;
  }
  if (existsSync(".env")) {
    try {
      process.loadEnvFile(".env");
    } catch {
      throw new UserError(`.env couldn't be read. Each line should look like NAME=value.`);
    }
  }
  // An empty "KEY=" line in .env means not set (an empty Anthropic key would hide an "ant auth login" sign-in).
  for (const k of ["GOOGLE_MAPS_API_KEY", "ANTHROPIC_API_KEY"]) if (process.env[k]?.trim() === "") delete process.env[k];
  const search = loadSearch(args.file);
  const reporter = consoleReporter();
  const ctrl = new AbortController();
  process.on("SIGINT", () => {
    if (ctrl.signal.aborted) process.exit(130);
    reporter.line("\nStopping… saving what's done so far (press Ctrl-C again to quit now).");
    ctrl.abort();
  });
  const summary = await run(search, process.env, { source: args.source, dryRun: args.dryRun, signal: ctrl.signal, reporter });
  return summary.interrupted ? 130 : 0;
}

// Run only when started as a command, so tests can import parseArgs.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().then(
  // Exit now: requests still in flight after a Ctrl-C shouldn't hold the process open.
  (code) => process.exit(code),
  (err) => {
    if (err instanceof UserError) {
      console.error(`\n${err.message}`);
    } else {
      console.error(`\nSomething went wrong that the tool didn't expect:\n${(err as Error)?.stack ?? err}`);
    }
    process.exit(1);
  },
);
