// A command's arguments, split into the values of its options and what is left.
import { usageError } from './config.mjs';

/** `spec`: { '--url': true (takes a value) | false (a switch) }. An option nobody knows is refused. */
export function parseArgs(args, spec) {
  const options = {}, rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!(a in spec)) { if (a.startsWith('--')) throw usageError(`no option ${a}`); rest.push(a); continue; }
    if (!spec[a]) { options[a.slice(2)] = true; continue; }
    if (args[i + 1] === undefined) throw usageError(`${a} needs a value`);
    options[a.slice(2)] = args[++i];
  }
  return { options, rest };
}

/** A whole number from an option, within bounds. */
export function wholeNumber(value, name, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw usageError(`${name} takes a whole number from ${min} to ${max}, not "${value}"`);
  return n;
}
