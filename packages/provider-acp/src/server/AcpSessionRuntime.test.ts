import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { describe, expect, it } from "vite-plus/test";

import { wrapCommandForMacCredentialSandbox } from "./AcpSessionRuntime.ts";

describe("wrapCommandForMacCredentialSandbox", () => {
  const home = NodeFS.realpathSync.native(NodeOS.homedir());

  it("wraps darwin spawns with a credential-write denial profile", () => {
    const wrapped = wrapCommandForMacCredentialSandbox("agy", ["acp"], "darwin", { HOME: home });
    expect(wrapped.command).toBe("/usr/bin/sandbox-exec");
    expect(wrapped.args[0]).toBe("-p");
    expect(wrapped.args[1]).toContain("(allow default)");
    expect(wrapped.args[1]).toContain(`(subpath "${home}/.ssh")`);
    expect(wrapped.args[1]).toContain(`(subpath "${home}/.aws")`);
    expect(wrapped.args[1]).toContain(`(literal "${home}/.prismux/credentials-master.key")`);
    expect(wrapped.args.slice(2)).toEqual(["agy", "acp"]);
  });

  it("leaves non-darwin, disabled, and already-wrapped spawns unchanged", () => {
    const env = { HOME: home };
    expect(wrapCommandForMacCredentialSandbox("agy", ["acp"], "linux", env)).toEqual({
      command: "agy",
      args: ["acp"],
    });
    expect(
      wrapCommandForMacCredentialSandbox("agy", ["acp"], "darwin", {
        ...env,
        PRISMUX_DISABLE_ACP_SANDBOX_WRAP: "1",
      }),
    ).toEqual({ command: "agy", args: ["acp"] });
    expect(
      wrapCommandForMacCredentialSandbox("/usr/bin/sandbox-exec", ["-p", "x"], "darwin", env),
    ).toEqual({ command: "/usr/bin/sandbox-exec", args: ["-p", "x"] });
    expect(wrapCommandForMacCredentialSandbox("agy", ["acp"], "darwin", {})).toEqual({
      command: "agy",
      args: ["acp"],
    });
  });
});
