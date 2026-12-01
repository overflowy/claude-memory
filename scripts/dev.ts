// Runs `mygo dev`, signing the development app with "Claude Memory Signing"
// when the keychain has it, so the development app keeps its macOS
// permissions across rebuilds too. Without the certificate, mygo dev picks
// an Apple Development identity, or signs ad hoc. Arguments go to mygo dev.
import { join } from "node:path";
import { signingIdentity } from "../signing.ts";

// `bun run` puts node_modules/.bin on PATH, but `bun scripts/dev.ts` doesn't.
const bin = join(import.meta.dir, "..", "node_modules", ".bin");
const mygo = Bun.which("mygo", { PATH: `${bin}:${process.env.PATH ?? ""}` });
if (mygo === null) {
  console.error("mygo was not found. Run `bun install` first.");
  process.exit(1);
}

const identity = signingIdentity();
const args = identity === undefined ? [] : ["-sign", identity];
const child = Bun.spawn([mygo, "dev", ...args, ...process.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
});
// Ctrl-C reaches mygo dev too. Wait for it to quit the app and exit, so the
// shell gets the terminal back after mygo dev is done with it.
process.on("SIGINT", () => {});
process.on("SIGTERM", () => child.kill("SIGTERM"));
process.exit(await child.exited);
