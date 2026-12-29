// Where the bridge's current secrets come from, without the report code
// importing the bridge. The host controller registers the room id and the
// password of a running share; the guest page registers the password the
// person typed. buildReport asks for them when a report is built, so they are
// scrubbed from the log, the stack and the description.
const sources = new Set();

/** `read()` returns an array of strings (anything else in it is ignored). Returns the function that removes it. */
export function registerSecretSource(read) {
  sources.add(read);
  return () => sources.delete(read);
}

export function currentSecrets() {
  const out = [];
  for (const read of sources) {
    try {
      for (const value of read() ?? []) if (typeof value === 'string' && value) out.push(value);
    } catch {
      /* a source that fails must not stop a report */
    }
  }
  return out;
}
