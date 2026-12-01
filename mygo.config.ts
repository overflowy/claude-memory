import { defineConfig } from "mygo-cli";
import pkg from "./package.json" with { type: "json" };
import { signingIdentity } from "./signing.ts";

export default defineConfig(({ command }) => {
  const identity = signingIdentity();
  if (command === "build" && process.platform === "darwin" && identity === undefined) {
    console.warn(
      'The "Claude Memory Signing" certificate is not in the keychain, so the app is signed ad hoc and macOS asks for its permissions again after every build. Run scripts/make-signing-cert.sh once to fix this.',
    );
  }
  return {
    name: "Claude Memory",
    slug: "claude-memory",
    identifier: "com.overflowy.claudememory",
    // The release workflow checks that the tag is v<version>.
    version: pkg.version,
    // `mygo dev` runs devCommand and loads devUrl; `mygo build` runs
    // buildCommand and embeds frontendDist into the app.
    devUrl: "http://localhost:5173",
    devCommand: "bun run dev:web",
    buildCommand: "bun run build:web",
    frontendDist: "dist",
    bindings: "src/mygo.ts",
    out: "build",
    macos: {
      // Go 1.27 binaries need macOS 13. MyGo's default, 12.0, would let
      // Finder try to open the app on macOS 12, where it can't run.
      minimumSystemVersion: "13.0",
      // `mygo dev` doesn't read this; scripts/dev.ts passes the identity to it.
      signingIdentity: identity ?? "-",
    },
  };
});
