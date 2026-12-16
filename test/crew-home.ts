// A firstmate home with a crew at work: the stub scripts of fixtures/firstmate/home with the ledger and the
// fm-fleet-snapshot.sh rows recorded from firstmate's real scripts (fixtures/firstmate/crew: six tasks started, LDG-22
// merged and cleaned up, pick-db asking, flaky-ci failed; machine paths rewritten under /srv/fleet).
import fs from "node:fs";
import path from "node:path";

const FIXTURES = path.resolve(import.meta.dirname, "fixtures", "firstmate");

export function crewHome(dir: string): string {
  fs.cpSync(path.join(FIXTURES, "home"), dir, { recursive: true });
  fs.cpSync(path.join(FIXTURES, "crew"), dir, { recursive: true });
  return fs.realpathSync(dir);
}
