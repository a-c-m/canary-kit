// Random names for decoy paths, and the check that spots guessable ones. Pure, no dependencies.
// Why: internet scanners try wordlists of tempting paths (/portal/login, /admin, /backup...) and read
// certificate-transparency logs to learn your Worker hostname. A decoy fires on any request to its exact path, so a
// guessable path fires for strangers. A random path segment cannot be guessed or enumerated; only a file that holds
// the full URL reveals it.
//   node scripts/names.ts      prints a few random segments to paste into household/worker.json
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const LOWER = 'abcdefghijklmnopqrstuvwxyz', DIGITS = '0123456789', ALNUM = LOWER + DIGITS;
const pick = (set: string) => set[randomInt(set.length)];

/** Random string of lowercase letters and digits that always contains at least one of each; starts with a letter. */
export function randomId(len: number): string {
  if (len < 3) throw new Error('length must be at least 3');
  for (;;) {
    let s = pick(LOWER);
    while (s.length < len) s += pick(ALNUM);
    if (/\d/.test(s)) return s;
  }
}
/** A path segment, 14 characters by default (12 minimum). */
export const randomSegment = (len = 14) => randomId(Math.max(12, len));
/** A private ntfy topic name (the topic is the only thing that keeps strangers from reading your alerts). */
export const randomTopic = () => `canary-${randomId(24)}`;

/** Looks like a generated path segment: 12+ characters of letters and digits (- _ allowed), at least one digit and one letter. */
export const isRandomSegment = (s: string) => /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_-]{12,}$/.test(s);

/** True if some segment of the path looks randomly generated. */
export const pathHasRandomSegment = (path: string) => path.split('/').some(isRandomSegment);

/** Shown wherever DNS decoys are mentioned: they are opt-in because they are noisier than a Worker path. */
export const DNS_CAVEAT = 'A DNS decoy fires on ANY lookup of its name by anyone, including scanners and security tools that merely read the file, so it can give false alarms. A Worker path fires only on an exact request.';

/** Warning for a web decoy path without a random segment, or undefined. */
export function webPathWarning(path: string): string | undefined {
  if (pathHasRandomSegment(path)) return undefined;
  return `path "${path}" has no random segment; scanners try common paths and will fire it. Use e.g. ${path.replace(/\/$/, '')}/${randomSegment()}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log('Random path segments (use one per decoy, e.g. /nas/<segment>/login):');
  for (let i = 0; i < 4; i++) console.log('  ' + randomSegment());
}
