import { expect, test } from "bun:test";
import { RETRY_MS } from "../../limits.ts";
import { limitHit } from "./history.ts";
import { readReview } from "./index.ts";

process.env.TZ = "UTC";

const at = (hhmm: string, day = 25) => Date.parse(`2026-11-${day}T${hhmm}:00Z`);
const HIT = at("14:00");
const limit = (stdout: string, stderr: string, now: number) => readReview(stdout, stderr, now).limit;

test("reads the reset time from each way Claude Code words the limit", () => {
  const reset = (text: string) => limitHit(text, HIT);
  expect(reset("You've hit your session limit · resets 3:45pm")).toEqual({ at: HIT, resetsAt: at("15:45"), guessed: false });
  expect(reset("You've hit your session limit · resets 9am")?.resetsAt).toBe(at("09:00", 26));
  expect(reset("You've hit your weekly limit · resets Mon 12:00am")?.resetsAt).toBe(at("00:00", 30));
  expect(reset("5-hour limit reached ∙ resets 3pm (Europe/London)")?.resetsAt).toBe(at("15:00"));
  expect(reset("Usage limit reached · limit resets Dec 1 at 5pm")?.resetsAt).toBe(Date.parse("2026-12-01T17:00:00Z"));
  expect(reset(`Claude AI usage limit reached|${at("18:00") / 1000}`)?.resetsAt).toBe(at("18:00"));
});

test("a limit message with no readable time tries again in an hour, and throttling isn't the usage limit", () => {
  expect(limitHit("You've hit your session limit", HIT)).toEqual({ at: HIT, resetsAt: HIT + RETRY_MS, guessed: true });
  expect(limitHit("API Error: Rate limit reached", HIT)).toBeUndefined();
  expect(limitHit("API Error: Can't reach the API server", HIT)).toBeUndefined();
});

test("a reviewer's -p run that stops at the limit is told apart from a review that quotes the words", () => {
  expect(limit(JSON.stringify({ is_error: true, result: "You've hit your session limit · resets 3:45pm" }), "", HIT)?.resetsAt).toBe(at("15:45"));
  expect(limit("", "You've hit your weekly limit · resets Mon 12:00am", HIT)?.resetsAt).toBe(at("00:00", 30));
  expect(limit(JSON.stringify({ is_error: false, result: "Checks the usage limit resets 3pm wording." }), "", HIT)).toBeUndefined();
});

