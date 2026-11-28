import { expect, test } from "bun:test";
import { tryNameTab } from "../src/terminal.ts";
import { fakeTerminal } from "./helpers.ts";

test("names the tab Foreman", () => {
  const named: string[] = [];
  const lines: string[] = [];
  tryNameTab({ ...fakeTerminal(), nameTab: (label) => void named.push(label) }, undefined, (l) => lines.push(l));
  expect(named).toEqual(["Foreman"]);
  expect(lines).toEqual([]);
});

test("a failed rename prints one line and carries on", () => {
  const lines: string[] = [];
  const nameTab = () => {
    throw new Error("sh rex.sh name-tab Foreman failed (1): rex whoami found no window for this block\nmore detail");
  };
  tryNameTab({ ...fakeTerminal(), nameTab }, "Foreman", (l) => lines.push(l));
  expect(lines).toEqual(['Couldn\'t name this Fake tab "Foreman": sh rex.sh name-tab Foreman failed (1): rex whoami found no window for this block']);
});

test("a terminal that can't name tabs is left alone", () => {
  const lines: string[] = [];
  tryNameTab(fakeTerminal(), "Foreman", (l) => lines.push(l));
  expect(lines).toEqual([]);
});
