import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { cmdBuild, parseBuildArgs } from "../build.js";

const template = readFileSync(new URL("../../templates/godot.yml", import.meta.url), "utf8");
const android = "ANDROID_KEYSTORE_BASE64\nANDROID_KEYSTORE_PASSWORD\nANDROID_KEY_ALIAS";
const ios = "IOS_P12_BASE64\nIOS_P12_PASSWORD\nIOS_PROFILE_BASE64";
const upload = "PLAY_SERVICE_ACCOUNT_JSON\nASC_PRIVATE_KEY_BASE64\nASC_KEY_ID\nASC_ISSUER_ID";
const all = [android, ios, upload].join("\n");

function fixture(names = all, remote = template) {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "example/game", defaultBranchRef: { name: "trunk" } });
    if (args[0] === "workflow") return "https://github.com/example/game/actions/runs/123";
    if (args.includes("--paginate")) return names;
    return Buffer.from(remote).toString("base64");
  };
  return { calls, run, dispatches: () => calls.filter(args => args[0] === "workflow") };
}

describe("mobile build dispatch", () => {
  it("requires an explicit platform and rejects invalid or duplicate flags", () => {
    for (const args of [[], ["--upload"], ["--platform", "production"], ["--platform", "ios", "--upload", "--upload"],
      ["doctor", "--workflow", "../outside.yml"], ["--platform", "ios", "--platform", "android"], ["doctor", "--unknown"]]) {
      expect(() => parseBuildArgs(args)).toThrow();
    }
  });

  it("checks both platforms without dispatching, even with upload checks enabled", () => {
    const f = fixture();
    cmdBuild(["doctor", "--upload"], f.run, () => template);
    expect(f.dispatches()).toEqual([]);
    expect(f.calls.some(call => call.includes("--paginate"))).toBe(true);
  });

  it("builds without store credentials by default and never infers upload", () => {
    const f = fixture(android);
    cmdBuild(["--platform", "android"], f.run, () => template);
    expect(f.dispatches()).toEqual([["workflow", "run", "mimi-seed-godot.yml", "--repo", "example/game",
      "--ref", "trunk", "-f", "PLATFORM=android", "-f", "UPLOAD=false"]]);
  });

  it("dispatches both only once and returns the run link", () => {
    const f = fixture();
    expect(cmdBuild(["--platform", "all", "--upload"], f.run, () => template)).toContain("/runs/123");
    expect(f.dispatches()).toHaveLength(1);
    expect(f.dispatches()[0]).toContain("PLATFORM=both");
    expect(f.dispatches()[0]).toContain("UPLOAD=true");
  });

  it("checks project-specific dependencies without storing credentials", () => {
    const custom = "# mimi-seed: ios build SIGNING_KEY\n# mimi-seed: ios upload TEST_KEY\n";
    const f = fixture("SIGNING_KEY", custom);
    expect(() => cmdBuild(["--platform", "ios", "--workflow", "game.yml", "--upload"], f.run, () => custom))
      .toThrow(/TEST_KEY/);
    expect(f.dispatches()).toEqual([]);
  });

  it("blocks missing secrets, stale workflows and ambiguous dispatch retries", () => {
    for (const f of [fixture(ios), fixture(all, "different")]) {
      expect(() => cmdBuild(["--platform", "ios", "--upload"], f.run, () => template)).toThrow();
      expect(f.dispatches()).toEqual([]);
    }
    const f = fixture();
    expect(() => cmdBuild(["--platform", "ios"], args => {
      const result = f.run(args);
      if (args[0] === "workflow") throw new Error("timeout");
      return result;
    }, () => template)).toThrow();
    expect(f.dispatches()).toHaveLength(1);
  });

  it("keeps store uploads opt-in and limited to test destinations", () => {
    expect(template).toMatch(/UPLOAD:\s+description: .+\s+type: boolean\s+default: false/);
    expect(template.match(/&& inputs\.UPLOAD/g)).toHaveLength(2);
    expect(template).toContain("track: internal");
    expect(template).not.toContain("track: production");
    expect(template).toContain("xcrun altool --upload-app");
    expect(template).toContain("UPLOAD FAILED|Failed to upload package");
  });
});
