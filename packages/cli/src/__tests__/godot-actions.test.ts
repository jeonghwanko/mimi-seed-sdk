import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupGodotActions } from "../godot-actions.js";

const args = ["--local", "--godot-actions", "4.5.1"];
let root: string;
let workflow: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mimi-godot-"));
  workflow = path.join(root, ".github/workflows/mimi-seed-godot.yml");
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n[application]\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("opt-in Godot Actions", () => {
  it("leaves Godot projects alone by default", () => {
    expect(setupGodotActions(root, ["--local"])).toBeUndefined();
    expect(fs.readdirSync(root)).toEqual(["project.godot"]);
  });

  it.each([[], ["4.4"], ["4.5.1\nrun: bad"], ["4.6", "--godot-actions", "4.7"]].map(values => ({ values })))(
    "rejects invalid or repeated versions (%s)", ({ values }) => {
      expect(() => setupGodotActions(root, ["--godot-actions", ...values])).toThrow();
      expect(fs.existsSync(path.join(root, ".github"))).toBe(false);
    },
  );

  it("rejects missing and unsupported projects before scaffolding", () => {
    const file = path.join(root, "project.godot");
    fs.unlinkSync(file);
    expect(() => setupGodotActions(root, args)).toThrow();
    fs.writeFileSync(file, '[application]\nconfig/features=PackedStringArray("4.5", "C#")');
    expect(() => setupGodotActions(root, args)).toThrow();
    expect(fs.existsSync(workflow)).toBe(false);
  });

  it("creates a manual build only, preserving local presets and other workflows", () => {
    const presets = path.join(root, "export_presets.cfg");
    fs.writeFileSync(presets, "custom");
    fs.mkdirSync(path.dirname(workflow), { recursive: true });
    const other = path.join(path.dirname(workflow), "ci.yml");
    fs.writeFileSync(other, "other");
    setupGodotActions(root, args);
    const yaml = fs.readFileSync(workflow, "utf8");
    expect(yaml).toContain('VERSION: "4.5.1"');
    expect(yaml).toContain("workflow_dispatch:");
    expect(yaml).not.toMatch(/^\s+(push|pull_request|schedule|workflow_run):/m);
    expect(yaml).toContain("options: [android, ios, both]");
    expect(yaml).toContain("MIMI_APP_ID:");
    expect(yaml).toContain("--export-release MimiSeed-Android");
    expect(yaml).toContain("--export-release MimiSeed-iOS");
    expect(yaml).toContain("if-no-files-found: error");
    expect(yaml).toContain("persist-credentials: false");
    expect(fs.readFileSync(presets, "utf8")).toBe("custom");
    expect(fs.readFileSync(other, "utf8")).toBe("other");
    const modified = fs.statSync(workflow).mtimeMs;
    setupGodotActions(root, args);
    expect(fs.statSync(workflow).mtimeMs).toBe(modified);
    fs.writeFileSync(workflow, "custom");
    expect(() => setupGodotActions(root, args)).toThrow();
    expect(fs.readFileSync(workflow, "utf8")).toBe("custom");
  });

  it("does not write through a redirected workflow directory", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, ".github"), "junction");
    expect(() => setupGodotActions(root, args)).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
