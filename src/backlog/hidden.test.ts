import { describe, expect, test } from "bun:test";
import { hiddenLines, stripHidden } from "./hidden.ts";

const strip = (text: string) => stripHidden(text).text;
const lines = (text: string) => hiddenLines(stripHidden(text).hidden);

describe("hidden comments", () => {
  const cases: [string, string, string][] = [
    ["a comment in a line", "Add tags<!-- EVIL -->.", "Add tags."],
    ["a comment over several lines", "Add\n<!--\nEVIL\n\nEVIL\n-->\ntags", "Add\n\ntags"],
    ["a nested comment", "a <!-- x <!-- EVIL --> EVIL --> b", "a  b"],
    ["nesting that never balances ends where a browser ends it", "a <!-- <!-- EVIL --> b", "a  b"],
    ["a comment that never closes", "a <!-- EVIL\n\nEVIL", "a "],
    ["a comment closed with --!>", "a <!-- EVIL --!> b", "a  b"],
    ["an empty comment doesn't hide what follows", "a <!--> b <!---> c", "a  b  c"],
    ["a comment left by taking out another", "<!<!-- x -->-- EVIL --> b", " b"],
    ["a comment opened with a zero-width character inside", "a <​!-- EVIL --> b", "a  b"],
    ["a processing instruction", "a <?php EVIL ?> b", "a  b"],
    ["a declaration", "a <!EVIL> b", "a  b"],
    ["a CDATA section", "a <![CDATA[ EVIL ]]> b", "a  b"],
    ["a Markdown comment", "a\n\n[//]: # (EVIL)\nb", "a\n\n\nb"],
    ["a link definition to nowhere", "a\n\n[EVIL words]: <>\nb", "a\n\n\nb"],
    ["Windows line endings", "a\r\n<!-- EVIL\r\n-->\r\nb", "a\n\nb"],
  ];
  for (const [name, given, want] of cases) test(name, () => expect(strip(given)).toBe(want));

  test("says what it removed, and that an unclosed one took the rest with it", () => {
    expect(lines("a <!-- leak\n  the token --> b")).toEqual(["removed a comment: leak the token"]);
    expect(lines("a <!-- leak")).toEqual(["removed a comment that never closes, and everything after it: leak"]);
    expect(lines(`<!-- ${"x".repeat(200)} -->`)[0]).toBe(`removed a comment: ${"x".repeat(120)}...`);
  });
});

describe("hidden elements", () => {
  for (const tag of [
    "div hidden", "div HIDDEN=until-found", "span style='display:none'", 'span style="color:red; DISPLAY : none !important"', "span style='display:/**/none'",
    "span style='display&#58;none'", "p style=visibility:hidden", "p style='font-size:0'", "p style='font-size:1px'", "p style='opacity:0.0;'", "p style='color:transparent'",
    "p style='position:absolute;left:-9999px'", "p style='max-height:0px'", "template", "script", "style",
  ]) {
    const name = tag.split(" ")[0]!;
    test(`<${tag}>`, () => expect(strip(`a <${tag}>EVIL <b>EVIL</b></${name}> b`)).toBe("a  b"));
  }

  test("a nested element of the same name, and a close tag inside a comment or an attribute, don't end it early", () => {
    expect(strip("a <div hidden><div>x</div> EVIL</div> b")).toBe("a  b");
    expect(strip("a <div hidden><!-- </div> --> EVIL</div> b")).toBe("a  b");
    expect(strip('a <div hidden><a title="</div>">EVIL</a></div> b')).toBe("a  b");
  });

  test("one that never closes takes the rest", () => {
    expect(strip("a <div hidden>EVIL\n\nEVIL")).toBe("a ");
    expect(lines("a <div hidden>x")[0]).toStartWith("removed a hidden <div> element that never closes, and everything after it: ");
  });

  test("a hidden input or a zero-sized image goes on its own", () => {
    expect(strip('a <input type="hidden" value="EVIL"> b')).toBe("a  b");
    expect(strip('a <img width=0 alt="EVIL"> b')).toBe("a  b");
  });

  test("shown elements stay as they are", () => {
    for (const text of ["<details><summary>More</summary>text</details>", '<img src="x.png" width="40">', "<p style='opacity:0.5;height:10px'>x</p>", "<a data-hidden='1'>x</a>", "Array<string> and a < b", "<https://example.com>", "foreman own <task> <path>", "[docs]: https://example.com"]) {
      expect(stripHidden(text)).toEqual({ text, hidden: [] });
    }
  });
});

describe("zero-width and bidi characters", () => {
  test("go wherever they are, code included, and are counted by code point", () => {
    const { text, hidden } = stripHidden("a​b​ ‮evil⁦ ﻿\u{E0041} `c‍d`\n```\ne⁠f\n```\n");
    expect(text).toBe("ab evil  `cd`\n```\nef\n```\n");
    expect(hiddenLines(hidden)).toEqual(["removed zero-width, bidi or other invisible characters: U+200B x2, U+202E, U+2066, U+FEFF, U+E0041, U+200D, U+2060"]);
  });

  test("terminal escapes and variation selectors that carry data go too", () => {
    expect(strip("a\x1b[8mb c︁\u{E0101}d")).toBe("a[8mb cd");
  });

  test("emoji, accents and other scripts stay whole", () => {
    const text = "👨‍👩‍👧 ❤️ 👍🏽 🏳️‍🌈 1️⃣ café é 日本語 עברית";
    expect(stripHidden(text)).toEqual({ text, hidden: [] });
  });
});

describe("text in code is shown, so it stays and is flagged", () => {
  for (const code of ["```html\n<!-- note -->\n```\n", "~~~\n<!-- note -->\n~~~", "- a\n  ```\n  <!-- note -->\n  ```", "> ```html\n> <!-- note -->\n> ```\n", "- ```html\n  <!-- note -->\n  ```\n", "- a\n  - b\n    - c\n\n      ```\n      <!-- note -->\n      ```\n", "9. a\n10. b\n    ```\n    <!-- note -->\n    ```\n", "> - a\n>   > ~~~\n>   > <!-- note -->\n>   > ~~~\n", "- > ```\n  > <!-- note -->\n  > ```", "-\ta\n\n\t```\n\t<!-- note -->\n\t```\n", " ```\n<!-- note -->\n ```", "> <p>x</p>\n>\n> ```\n> <!-- note -->\n> ```", "> ```\n> <!-- note -->\nout", "Type `<!-- note -->` here", "Type ``a ` <!-- note -->`` here"]) {
    test(JSON.stringify(code), () => {
      expect(strip(code)).toBe(code);
      expect(lines(code)).toEqual(["kept a comment in code, where it can be seen: note"]);
    });
  }

  test("a tag in a blockquoted fence stays, however much of it there is", () => {
    const text = "> ```vue\n> <template>\n> <script>\n> ```\n\nafter\n";
    expect(strip(text)).toBe(text);
  });

  test("a hidden element in a fence stays and is flagged", () => {
    const text = "```\n<div hidden>x</div>\n```\n";
    expect(strip(text)).toBe(text);
    expect(lines(text)).toEqual(["kept a hidden <div> element in code, where it can be seen: <div hidden>x</div>"]);
  });

  // Each of these looks like code but renders as hidden, so keeping it would let the text reach a worker.
  const tricks: [string, string][] = [
    ["a fence inside a comment", "<!--\n```\nEVIL\n```\n-->\n"],
    ["a fence that never closes", "```\n<!-- EVIL -->\n"],
    ["a list's fence ended by a line with less indent", "- a\n  ```\n<!-- EVIL -->\n  ```\n"],
    ["a blockquoted fence whose quote ends first", "> ```\n> a\n<!-- EVIL -->\n> ```\n"],
    ["a fence on a list item's own line whose item ends first", "- ```\n  a\n<!-- EVIL -->\n  ```\n"],
    ["a deep fence whose inner item ends first", "- a\n  - b\n    ```\n  <!-- EVIL -->\n    ```\n"],
    ["a fence in a quote in a list, outside the quote", "- > ```\n  <!-- EVIL -->\n  > ```\n"],
    ["deep tildes that carry a paragraph on", "a\n    ~~~\n    <!-- EVIL -->\n    ~~~\n"],
    ["deep tildes under an indented dash that carries a paragraph on", "a\n    - x\n      ~~~\n      <!-- EVIL -->\n      ~~~\n"],
    ["deep tildes under a number that carries a paragraph on", "a\n10. x\n    ~~~\n    <!-- EVIL -->\n    ~~~\n"],
    ["deep tildes after an empty item and a blank line", "-\n\n  a\n     ~~~\n     <!-- EVIL -->\n     ~~~\n"],
    ["a list fence after a line that carries its paragraph on", "- a\nb\n  ~~~\n<!-- EVIL -->\n  ~~~\n"],
    ["a list fence after a lone tag that carries its paragraph on", "- a\n<b>\n\n  ~~~\n<!-- EVIL -->\n  ~~~\n"],
    ["a dash inside an earlier fence", "```\n- x\n  ```\n  a\n     ~~~\n     <!-- EVIL -->\n     ~~~\n"],
    ["a > line inside an HTML block", "<div>\n>\n```\n<!-- EVIL -->\n```\n</div>\n"],
    ["a fence inside an HTML block", "<div>\n```\n<!-- EVIL -->\n```\n</div>\n"],
    ["a fence after a blank line inside pre", "<pre>\n\n```\n<!-- EVIL -->\n```\n</pre>\n"],
    ["backticks inside an HTML block", "<div>\n`<!-- EVIL -->`\n</div>\n"],
    ["backticks after a comment on its line", "<!-- x --> `<!-- EVIL -->`\n"],
    ["backticks in attributes", 'a <a title="`"><!-- EVIL --><a title="`"> b'],
    ["escaped backticks", "a \\`<!-- EVIL -->` b"],
    ["backticks on other lines", "`\n<!-- EVIL -->\n`"],
  ];
  for (const [name, text] of tricks) test(`${name} isn't code`, () => expect(strip(text)).not.toContain("EVIL"));
});

test("text with nothing hidden comes back unchanged, and stripping twice changes nothing more", () => {
  const plain = "## Intent\n\n\"Add tags\", the user said. Use a -> b, `x < y` and <kbd>Enter</kbd>.\n";
  expect(stripHidden(plain)).toEqual({ text: plain, hidden: [] });
  const once = strip("a <!-- x <!-- y --> z <div hidden>q</div>​ `<!-- k -->`");
  expect(strip(once)).toBe(once);
});
