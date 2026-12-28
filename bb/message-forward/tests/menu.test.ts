import assert from "node:assert/strict";
import test from "node:test";
import { menuColor, menuCss } from "../menu.ts";

test("first run uses a contrasting background, explicit reset restores BB", () => {
  assert.equal(menuColor(null), "#405675");
  assert.equal(menuCss(menuColor("")), "");
});

test("only full hex colors from storage can enter the stylesheet", () => {
  for (const value of ["#abc", "red", "#ffffff;}body{color:red", "#12345678"]) {
    assert.equal(menuColor(value), null);
  }
  assert.equal(menuColor("#aBcDEF"), "#aBcDEF");
});

test("selection actions use contrasting text including mid-tone colors", () => {
  for (const [bg, fg] of [["#405675", "#fff"], ["#777777", "#000"], ["#ffffff", "#000"]]) {
    const css = menuCss(menuColor(bg));
    assert.ok(css.includes('[role="group"][aria-label="Selection actions"]'));
    assert.ok(css.includes(bg));
    assert.ok(css.includes(`color: ${fg};`));
  }
});
