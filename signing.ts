// The identity that signs Claude Memory on macOS. See "Signing" in README.md.
//
// macOS keeps the permissions a user grants an app, such as access to the
// Documents folder, under the signature's designated requirement. An ad hoc
// signature's requirement is the hash of the exact build, so every rebuild
// asks again. Signed with this certificate, the requirement is "this bundle
// identifier, signed by this certificate", which every build meets.
import { spawnSync } from "node:child_process";

/** The SHA-1 of "Claude Memory Signing", from scripts/make-signing-cert.sh. */
export const SIGNING_CERT: string = "FFBB2136F82234FBE1AC1645B04E08BA10468D46";

/**
 * Returns SIGNING_CERT when the keychains hold it with its private key, and
 * undefined otherwise, as on a Mac without the certificate.
 */
export function signingIdentity(): string | undefined {
  if (process.platform !== "darwin" || SIGNING_CERT === "") return undefined;
  // Without -v, find-identity also lists identities that macOS doesn't
  // trust, which a self-signed certificate is.
  const result = spawnSync("security", ["find-identity", "-p", "codesigning"], { encoding: "utf8" });
  return result.stdout?.toUpperCase().includes(SIGNING_CERT) ? SIGNING_CERT : undefined;
}
