import { describe, expect, test } from "bun:test";
import { binaryCheck, doctorFailed, doctorLines, type DoctorCheck } from "../src/doctor.ts";
import { COLOUR, PLAIN } from "../src/style.ts";

const pass = (group: string, name: string, detail = "found"): DoctorCheck => ({ group, name, ok: true, detail });

const healthy: DoctorCheck[] = [
  pass("Terminal and coding agent", "terminal", "Rex"),
  pass("Terminal and coding agent", "claude version", "2.1.90"),
  pass("Tools", "jq"),
  pass("Screenshots", "playwright", "Chromium installed, for web screenshots"),
];

describe("foreman doctor's output", () => {
  test("every passing check gets a tick under its group, and the run ends with Foreman ready", () => {
    expect(doctorLines(healthy, PLAIN)).toEqual([
      "Terminal and coding agent",
      "  ✓ terminal        Rex",
      "  ✓ claude version  2.1.90",
      "",
      "Tools",
      "  ✓ jq              found",
      "",
      "Screenshots",
      "  ✓ playwright      Chromium installed, for web screenshots",
      "",
      "Foreman is ready.",
    ]);
  });

  test("a failing check gets a cross and its fix indented under the detail, and the summary counts the issues", () => {
    const checks = [...healthy.slice(0, 2), { ...binaryCheck("jq", false), group: "Tools" }, { ...binaryCheck("nc", false), group: "Tools" }];
    expect(doctorLines(checks, PLAIN).slice(4)).toEqual([
      "Tools",
      "  ✗ jq              not found on your PATH",
      "                    brew install jq",
      "  ✗ nc              not found on your PATH",
      "                    brew install netcat",
      "",
      "2 issues to fix before Foreman can run.",
    ]);
  });

  test("a missing optional check gets a warning and doesn't fail the run", () => {
    const checks: DoctorCheck[] = [
      pass("Tools", "jq"),
      { group: "Screenshots", name: "playwright", ok: false, optional: true, detail: "Chromium not installed. Only web screenshots need it", fix: "bunx playwright install chromium" },
    ];
    expect(doctorLines(checks, PLAIN).slice(3)).toEqual([
      "Screenshots",
      "  ! playwright  Chromium not installed. Only web screenshots need it",
      "                bunx playwright install chromium",
      "",
      "Foreman is ready. 1 optional check isn't met, so some features won't work.",
    ]);
    expect(doctorFailed(checks)).toBe(false);
    expect(doctorFailed([...checks, { group: "Tools", name: "gh", ok: false, detail: "not found on your PATH" }])).toBe(true);
  });

  test("a failing check with no fix gets only its own line", () => {
    const checks: DoctorCheck[] = [{ group: "This repo's config", name: "config", ok: false, detail: 'workers.max is "two", but it must be a whole number above 0' }];
    expect(doctorLines(checks, PLAIN)).toEqual([
      "This repo's config",
      '  ✗ config  workers.max is "two", but it must be a whole number above 0',
      "",
      "1 issue to fix before Foreman can run.",
    ]);
  });

  test("in colour, the marks are green, red and yellow, and plain output has no colour codes", () => {
    const checks: DoctorCheck[] = [
      pass("Tools", "jq"),
      { ...binaryCheck("nc", false), group: "Tools" },
      { group: "Screenshots", name: "playwright", ok: false, optional: true, detail: "missing" },
    ];
    const coloured = doctorLines(checks, COLOUR).join("\n");
    expect(coloured).toContain(COLOUR.green("✓"));
    expect(coloured).toContain(COLOUR.red("✗"));
    expect(coloured).toContain(COLOUR.yellow("!"));
    expect(doctorLines(checks, PLAIN).join("\n")).not.toContain("\x1b[");
  });
});
