import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs, cmdDeploy } from "../deploy.js";
import { watchJenkinsBuild } from "../deploy-jenkins.js";

const cfg = { url: "https://ci.example.test", username: "tester", token: "dummy", jobIos: "team/mobile" };
vi.mock("../jenkins-config.js", () => ({ loadJenkinsConfig: () => cfg }));
const watch = ["--local", "--platform", "ios", "--ci", "jenkins", "--watch-jenkins", "42"];
const status = (result: string | null) => Response.json({ building: result === null, result });

describe("Jenkins monitoring", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("waits past the former 30 minute cutoff and the 180 minute server budget", async () => {
    const start = Date.now();
    const get = vi.fn(async () => status(Date.now() - start >= 181 * 60_000 ? "SUCCESS" : null));
    vi.stubGlobal("fetch", get);
    const done = watchJenkinsBuild(cfg, "team/mobile", 42, "ios");
    await vi.advanceTimersByTimeAsync(181 * 60_000);
    expect(await done).toBe("SUCCESS");
  });
  it("reattaches to exactly one job without submitting or bumping a version", async () => {
    const get = vi.fn(async () => status("SUCCESS"));
    vi.stubGlobal("fetch", get);
    await cmdDeploy(watch);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("https://ci.example.test/job/team/job/mobile/42/api/json",
      expect.objectContaining({ redirect: "error" }));
  });
  it("reports a failed run without starting a replacement", async () => {
    const get = vi.fn(async () => status("FAILURE"));
    vi.stubGlobal("fetch", get);
    await expect(cmdDeploy(watch)).rejects.toThrow(/FAILURE/);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it("rejects ambiguous watch requests before any side effects", () => {
    expect(parseArgs(watch).watchJenkins).toBe(42);
    for (const value of ["0", "-1", "1.1", "1e2", "9007199254740992"]) {
      expect(() => parseArgs([...watch.slice(0, -1), value])).toThrow();
    }
    for (const extra of ["--yes", "--skip-build", "--dry-run", "--remote", "setup-jenkins"]) {
      expect(() => parseArgs([...watch, extra])).toThrow();
    }
    expect(() => parseArgs(watch.slice(1))).toThrow();
  });
});
