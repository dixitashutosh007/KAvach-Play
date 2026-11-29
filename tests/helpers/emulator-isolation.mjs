/**
 * Emulator test isolation (loaded with --import by scripts/run-emulator-tests.mjs).
 *
 * node --test runs every test FILE in its own process; the runner also passes
 * --test-concurrency=1, so files run one after another. Several files share the default emulator
 * project, so without a reset each file inherited the previous files' documents (fixed ids,
 * deterministic audit ids, extra players), which made five suites pass alone but fail in a full
 * run. Each process therefore starts from an empty Firestore emulator for that project.
 * Emulator only: it does nothing unless FIRESTORE_EMULATOR_HOST is set to a local address.
 */
const host = process.env.FIRESTORE_EMULATOR_HOST || "";
const project = process.env.GCLOUD_PROJECT || "demo-kavach-play";
if (process.env.KAVACH_EMULATOR_RESET_PER_FILE === "1" && /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) {
  const res = await fetch(`http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: "DELETE" });
  if (!res.ok) throw new Error(`Emulator reset failed (${res.status}) for project ${project}`);
}
