// What the page writes, loads and says, decided in src/logic.js: the
// statements with their bound values, the submitted record, paging, and the
// words a builder sees before a form opens.
import { createHash } from "crypto";
import { describe, it, expect, beforeEach } from "vitest";
import {
  UPDATE_FORM_SQL, updateFormParams, INSERT_FORM_SQL, insertFormParams, signatureKept,
  UPDATE_QUESTION_SQL, INSERT_QUESTION_SQL, REWRITE_QUESTION_SQL, questionValues, nextPosition, swapQuestions,
  statementChanged, submitStatement, SUBMIT_SQL, SUBMIT_SIGNED_SQL, submissionIntact,
  audiencePhrase, openFormWarning, fillRequest,
  formsForTab, newestPageQuery, newestPage, mergeById, signedFormsMissing, byNewestSubmitted, appendIntake, refreshIntake,
} from "../src/logic.js";

const FILE_A = "11111111-1111-4111-8111-111111111111";
const FILE_B = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-03-01T10:00:00.000Z";

/** An INSERT's or UPDATE's columns paired with the value each `?` binds. */
function bound(sql, params) {
  const insert = /\(([^)]*)\) VALUES \((.*)\)$/.exec(sql);
  let i = 0;
  if (insert) {
    const columns = insert[1].split(", "), values = insert[2].split(", ");
    expect(columns).toHaveLength(values.length);
    const row = Object.fromEntries(columns.map((c, n) => [c, values[n] === "?" ? params[i++] : values[n]]));
    expect(i).toBe(params.length);
    return row;
  }
  const row = {};
  for (const [, column] of sql.matchAll(/(\w+) (?:=|IS) (?:CASE WHEN status = 'draft' THEN )?\?/g)) row[column] = params[i++];
  expect(sql.split("?").length - 1).toBe(params.length);
  expect(i).toBe(params.length);
  return row;
}

describe("saving a form's settings", () => {
  let values;
  beforeEach(() => {
    values = {
      title: "Pool waiver", description: "Rules", audience_kind: "group", audience_group_id: "g1", audience_member_ids: "[]",
      requires_signature: 1, signature_text: "I agree.", due_date: "2026-04-01",
    };
  });

  it("creates a draft with every setting in its own column and no intake cutoff", () => {
    expect(INSERT_FORM_SQL).toMatch(/^INSERT INTO app_forms__forms \(/);
    expect(bound(INSERT_FORM_SQL, insertFormParams(values, NOW, "f1", "m1"))).toEqual({
      id: "f1", ...values, status: "'draft'", closes_at: "NULL", created_by: "m1", created_at: NOW, updated_at: NOW,
    });
  });

  it("updates one form, every setting in its own column", () => {
    expect(UPDATE_FORM_SQL).toMatch(/^UPDATE app_forms__forms SET .* WHERE id = \?$/);
    expect(bound(UPDATE_FORM_SQL, updateFormParams(values, NOW, "f1"))).toEqual({ ...values, updated_at: NOW, id: "f1" });
  });

  it("changes the signature and its statement only while the stored form is a draft", () => {
    expect(UPDATE_FORM_SQL).toContain("requires_signature = CASE WHEN status = 'draft' THEN ? ELSE requires_signature END,");
    expect(UPDATE_FORM_SQL).toContain("signature_text = CASE WHEN status = 'draft' THEN ? ELSE signature_text END,");
  });

  it("notices a save that left an opened form's signature as it was", () => {
    const stored = { status: "open", requires_signature: 1, signature_text: "I agree." };
    expect(signatureKept(stored, values)).toBe(false);
    expect(signatureKept(stored, { ...values, signature_text: "New wording" })).toBe(true);
    expect(signatureKept(stored, { ...values, requires_signature: 0 })).toBe(true);
    // A draft took the change; and without the stored row nothing is claimed.
    expect(signatureKept({ ...stored, status: "draft" }, { ...values, signature_text: "New wording" })).toBe(false);
    expect(signatureKept(null, values)).toBe(false);
    // No statement is the same as an empty one, and a stored "1" is a 1.
    expect(signatureKept({ status: "open", requires_signature: "0", signature_text: null }, { requires_signature: 0, signature_text: "" })).toBe(false);
    expect(signatureKept({ status: "open", requires_signature: 0, signature_text: "" }, { requires_signature: 0 })).toBe(false);
  });
});

describe("saving a question", () => {
  let values;
  beforeEach(() => {
    values = { type: "read", label: "Handbook", help: "Page 2", required: 1, options: "[]", body: "Text", link_url: "https://x.org", file_id: FILE_A, file_name: "h.pdf" };
  });

  it("adds it to its form with every field in its own column", () => {
    expect(INSERT_QUESTION_SQL).toMatch(/^INSERT INTO app_forms__questions \(/);
    expect(bound(INSERT_QUESTION_SQL, ["q1", "f1", 3, ...questionValues(values)])).toEqual({ id: "q1", form_id: "f1", position: 3, ...values });
  });

  it("edits it only while it names the document the dialog opened with", () => {
    expect(UPDATE_QUESTION_SQL).toMatch(/^UPDATE app_forms__questions SET /);
    expect(UPDATE_QUESTION_SQL).toMatch(/ file_id = \?, file_name = \? WHERE id = \? AND file_id IS \?$/);
    // The guard's document is the last value bound, after the new one.
    expect([...questionValues(values), "q1", FILE_B]).toEqual(["read", "Handbook", "Page 2", 1, "[]", "Text", "https://x.org", FILE_A, "h.pdf", "q1", FILE_B]);
  });

  it("puts a retried add's fields on the row the first try made", () => {
    expect(REWRITE_QUESTION_SQL).toMatch(/^UPDATE app_forms__questions SET .* WHERE id = \?$/);
    expect(bound(REWRITE_QUESTION_SQL, [...questionValues(values), "q1"])).toEqual({ ...values, id: "q1" });
  });

  it("takes the place after the last question, counting gaps left by removed ones", () => {
    expect(nextPosition([])).toBe(0);
    expect(nextPosition([{ position: 0 }])).toBe(1);
    expect(nextPosition([{ position: 7 }, { position: 2 }])).toBe(8);
    expect(nextPosition([{ position: "4" }, { position: null }])).toBe(5);
  });

  it("swaps two questions through a free place, each step only from the place this tab saw", () => {
    const sql = "UPDATE app_forms__questions SET position = ? WHERE id = ? AND position = ?";
    expect(swapQuestions({ id: "a", position: 1 }, { id: "b", position: 4 }, -99)).toEqual([
      { sql, params: [-99, "a", 1], requireChanges: true },
      { sql, params: [1, "b", 4], requireChanges: true },
      { sql, params: [4, "a", -99], requireChanges: true },
    ]);
  });
});

describe("submitting", () => {
  let questions, answers, form;
  beforeEach(() => {
    questions = [
      { id: "q2", position: 1, type: "file", label: "ID", help: null, required: 0, options: "[]", body: "", link_url: "", file_id: null },
      { id: "q1", position: 0, type: "choice", label: "Size", help: "Shirt", required: 1, options: '["S", "M"]', body: "", link_url: "", file_id: null },
    ];
    answers = { q1: "M", q2: { file_id: FILE_A, name: "id.pdf" } };
    form = { id: "f1", requires_signature: 1, signature_text: "I agree." };
  });
  // The signed terms, written out by hand: the questions in order, each
  // field as the member saw it.
  const terms = (signature) => createHash("sha256").update(
    `{"v":1,"signature":"${signature}","questions":[`
    + `{"id":"q1","type":"choice","label":"Size","help":"Shirt","required":1,"options":["S","M"],"body":"","link_url":"","file_id":null},`
    + `{"id":"q2","type":"file","label":"ID","help":"","required":0,"options":[],"body":"","link_url":"","file_id":null}]}`,
  ).digest("hex");

  it("a signed copy records the answers, their files, the name, the statement and the terms", () => {
    expect(submitStatement(form, true, questions, answers, "Alex Doe", "s1", "r7")).toEqual({
      sql: SUBMIT_SIGNED_SQL,
      params: [`{"q1":"M","q2":{"file_id":"${FILE_A}","name":"id.pdf"}}`, `["${FILE_A}"]`, "Alex Doe", "I agree.", terms("I agree."), "s1", "r7"],
      signedText: "I agree.", hash: terms("I agree."), fileIds: `["${FILE_A}"]`,
    });
  });

  it("a copy with no signature records no statement, and carries no signing time", () => {
    expect(submitStatement({ ...form, requires_signature: 0 }, false, questions, answers, "", "s1", "r7")).toEqual({
      sql: SUBMIT_SQL,
      params: [`{"q1":"M","q2":{"file_id":"${FILE_A}","name":"id.pdf"}}`, `["${FILE_A}"]`, "", "", terms(""), "s1", "r7"],
      signedText: "", hash: terms(""), fileIds: `["${FILE_A}"]`,
    });
    expect(SUBMIT_SQL).toContain("signed_at = NULL");
  });

  it("reads back as intact, and as altered once the statement or a question is", () => {
    const { signedText, hash } = submitStatement(form, true, questions, answers, "Alex Doe", "s1", "r7");
    const copy = { signed_text: signedText, terms_hash: hash };
    expect(submissionIntact(questions, copy)).toBe(true);
    expect(submissionIntact(questions, { ...copy, signed_text: "I agree!" })).toBe(false);
    expect(submissionIntact([{ ...questions[0], label: "Passport" }, questions[1]], copy)).toBe(false);
  });

  it("stops when the stored form asks for another signature or statement than the one on screen", () => {
    expect(statementChanged(form, { requires_signature: 1, signature_text: "I agree." }, true)).toBe(false);
    expect(statementChanged(form, { requires_signature: "1", signature_text: "I agree." }, true)).toBe(false);
    expect(statementChanged(form, { requires_signature: 1, signature_text: "I agree to pay." }, true)).toBe(true);
    expect(statementChanged(form, { requires_signature: 1, signature_text: null }, true)).toBe(true);
    expect(statementChanged(form, { requires_signature: 0, signature_text: "I agree." }, true)).toBe(true);
    // A form nobody signs shows no statement, so its wording is not a change.
    const unsigned = { requires_signature: 0, signature_text: "" };
    expect(statementChanged(unsigned, { requires_signature: 0, signature_text: "left over" }, false)).toBe(false);
    expect(statementChanged(unsigned, { requires_signature: 1, signature_text: "Now sign" }, false)).toBe(true);
    expect(statementChanged({ requires_signature: 1, signature_text: null }, { requires_signature: 1, signature_text: "" }, true)).toBe(false);
  });
});

describe("what a builder is told", () => {
  it("names who hears that a form is open, and what freezes", () => {
    expect(openFormWarning({ requires_signature: 1 }, ["m1", "m2"])).toBe("2 people will be told. The questions and the signature statement can no longer be changed.");
    expect(openFormWarning({ requires_signature: 0 }, ["m1"])).toBe("1 person will be told. The questions can no longer be changed.");
    expect(openFormWarning({ requires_signature: 0 }, [])).toBe("Nobody is in its audience, so nobody will be told. The questions can no longer be changed.");
  });
  it("puts the audience in a sentence, keeping a name's capitals", () => {
    const ctx = { groups: [{ id: "g1", name: "Board", memberIds: [] }], members: [{ id: "m1", name: "Alex" }] };
    expect(audiencePhrase({ audience_kind: "everyone" }, ctx)).toBe("everyone");
    expect(audiencePhrase({}, ctx)).toBe("everyone");
    expect(audiencePhrase(null, ctx)).toBe("everyone");
    expect(audiencePhrase({ audience_kind: "group", audience_group_id: "g1" }, ctx)).toBe("Group: Board");
    expect(audiencePhrase({ audience_kind: "members", audience_member_ids: '["m1"]' }, ctx)).toBe("Alex");
  });
  it("asks for a form by its due date when it has one", () => {
    expect(fillRequest({ due_date: "2026-04-01" })).toBe("Please fill it in by Apr 1, 2026.");
    expect(fillRequest({ due_date: null })).toBe("Please fill it in when you can.");
  });
});

describe("each tab's forms", () => {
  let forms;
  beforeEach(() => {
    const f = (id, status, due_date, created_at) => ({ id, status, due_date, created_at, audience_kind: "everyone" });
    forms = [
      f("open-late", "open", "2026-05-01", "2026-01-01"), f("open-soon", "open", "2026-04-01", "2026-01-02"),
      f("closed", "closed", null, "2026-01-03"),
      f("draft-old", "draft", null, "2026-01-01"), f("draft-new", "draft", null, "2026-01-09"),
      f("gone-old", "archived", null, "2026-01-01"), f("gone-new", "archived", null, "2026-01-08"),
    ];
  });
  const ids = (tab, forms, subs = [], me = "m1") => formsForTab(tab, forms, subs, me, { members: [{ id: "m1" }] }).map(f => f.id);

  it("lists open and closed forms under All, and each other status under its own tab", () => {
    expect(ids("all", forms)).toEqual(["open-soon", "open-late", "closed"]);
    expect(ids("drafts", forms)).toEqual(["draft-new", "draft-old"]);
    expect(ids("archived", forms)).toEqual(["gone-new", "gone-old"]);
    expect(ids("elsewhere", forms)).toEqual([]);
  });
  it("lists under To do what this member still has to fill in, and nothing for nobody", () => {
    expect(ids("todo", forms, [{ form_id: "open-soon", member_id: "m1", status: "submitted" }])).toEqual(["open-late"]);
    expect(ids("todo", forms, [], "")).toEqual([]);
  });
});

describe("reading newest first, a page at a time", () => {
  const row = (id, created_at) => ({ id, created_at });

  it("starts at the newest, and goes on from the last row of the page before", () => {
    expect(newestPageQuery("app_forms__intake", "form_id = ?", ["f1"], null, 200)).toEqual({
      sql: "SELECT * FROM app_forms__intake WHERE form_id = ? ORDER BY created_at DESC, id DESC LIMIT 200",
      params: ["f1"],
    });
    expect(newestPageQuery("app_forms__intake", "form_id = ?", ["f1"], { created_at: "2026-02-01", id: "r9" }, 200)).toEqual({
      sql: "SELECT * FROM app_forms__intake WHERE form_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT 200",
      params: ["f1", "2026-02-01", "2026-02-01", "r9"],
    });
  });
  it("has another page only after a full one", () => {
    const rows = [{ ...row("b", "2026-02-02"), guest_name: "B" }, { ...row("a", "2026-02-01"), guest_name: "A" }];
    expect(newestPage(rows, 2)).toEqual({ rows, cursor: { created_at: "2026-02-01", id: "a" } });
    expect(newestPage(rows, 3)).toEqual({ rows, cursor: null });
    expect(newestPage([], 0)).toEqual({ rows: [], cursor: null });
    expect(newestPage(undefined, 2)).toEqual({ rows: [], cursor: null });
  });

  it("adds an older page after the held rows, once each", () => {
    const next = { rows: [row("b", "2"), row("a", "1")], cursor: { created_at: "1", id: "a" } };
    expect(appendIntake([row("c", "3"), row("b", "2")], next)).toEqual({ list: [row("c", "3"), row("b", "2"), row("a", "1")], cursor: next.cursor });
    expect(appendIntake([], { rows: [], cursor: null })).toEqual({ list: [], cursor: null });
  });

  describe("a refresh", () => {
    // Pages of two. Held: two pages, r4 r3 | r2 r1, with the cursor at r1.
    let held, heldCursor;
    beforeEach(() => {
      held = [row("r4", "2026-02-04"), row("r3", "2026-02-03"), row("r2", "2026-02-02"), row("r1", "2026-02-01")];
      heldCursor = { created_at: "2026-02-01", id: "r1" };
    });
    const full = (...rows) => newestPage(rows, 2);

    it("keeps the older pages already opened, and where they ended", () => {
      const fresh = full(row("r5", "2026-02-05"), row("r4", "2026-02-04"));
      expect(refreshIntake(held, fresh, heldCursor)).toEqual({ list: [...fresh.rows, held[1], held[2], held[3]], cursor: heldCursor });
    });
    it("drops a row the fresh page shows was removed", () => {
      const fresh = full(row("r4", "2026-02-04"), row("r2", "2026-02-02"));
      expect(refreshIntake(held, fresh, heldCursor).list.map(r => r.id)).toEqual(["r4", "r2", "r1"]);
    });
    it("lets the held rows go when more than a page arrived, so none between is skipped", () => {
      const fresh = full(row("r9", "2026-02-09"), row("r8", "2026-02-08"));
      expect(refreshIntake(held, fresh, heldCursor)).toEqual({ list: fresh.rows, cursor: { created_at: "2026-02-08", id: "r8" } });
    });
    it("takes a page that was not full as the whole list", () => {
      const fresh = full(row("r4", "2026-02-04"));
      expect(refreshIntake(held, fresh, heldCursor)).toEqual({ list: fresh.rows, cursor: null });
      expect(refreshIntake(held, full(), heldCursor)).toEqual({ list: [], cursor: null });
    });
    it("orders rows that arrived in the same instant by id", () => {
      const same = "2026-02-04";
      const fresh = full(row("d", same), row("c", same));
      expect(refreshIntake([row("d", same), row("c", same), row("b", same)], fresh, null)).toEqual({ list: [row("d", same), row("c", same), row("b", same)], cursor: null });
    });
    it("goes by time before id: ids are random, so a newer row's may sort first", () => {
      const rows = [row("a", "2026-02-04"), row("b", "2026-02-03"), row("c", "2026-02-02")];
      expect(refreshIntake(rows, full(rows[0], rows[1]), heldCursor)).toEqual({ list: rows, cursor: heldCursor });
    });
    it("holds only the fresh page on a first load", () => {
      const fresh = full(row("r4", "2026-02-04"), row("r3", "2026-02-03"));
      expect(refreshIntake([], fresh, null)).toEqual({ list: fresh.rows, cursor: { created_at: "2026-02-03", id: "r3" } });
    });
  });
});

describe("the lists the page holds", () => {
  it("merges loaded forms in by id, the loaded copy winning", () => {
    expect(mergeById([{ id: "a", v: 1 }, { id: "b", v: 1 }], [{ id: "b", v: 2 }, { id: "c", v: 2 }]))
      .toEqual([{ id: "a", v: 1 }, { id: "b", v: 2 }, { id: "c", v: 2 }]);
  });
  it("finds the forms behind a member's submitted copies that are not loaded, once each", () => {
    const subs = [
      { form_id: "held", status: "submitted" }, { form_id: "old", status: "submitted" },
      { form_id: "old", status: "submitted" }, { form_id: "old-draft", status: "draft" },
    ];
    expect(signedFormsMissing(subs, [{ id: "held" }])).toEqual(["old"]);
  });
  it("sorts copies newest submitted first, then by last change, unsubmitted last", () => {
    const s = (id, submitted_at, updated_at) => ({ id, submitted_at, updated_at });
    const rows = [s("none-old", null, "2026-01-01"), s("early", "2026-02-01", "2026-02-01"), s("none-new", null, "2026-03-09"),
      s("late", "2026-02-02", "2026-02-02"), s("early-touched", "2026-02-01", "2026-02-05"), s("none-blank", null, null)];
    expect(rows.sort(byNewestSubmitted).map(r => r.id)).toEqual(["late", "early-touched", "early", "none-new", "none-old", "none-blank"]);
  });
});
