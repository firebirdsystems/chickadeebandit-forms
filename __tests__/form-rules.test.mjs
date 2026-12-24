// The rules in src/logic.js at their edges: what a form, a question and an
// answer may hold, who a form is for, and what a signature is given against.
import { createHash } from "crypto";
import { describe, it, expect, beforeEach } from "vitest";
import {
  formDraft, questionDraft, cleanAnswer, cleanAnswers, cleanSignature, answerText, attachedFile, answerFileIds, isFileId,
  parseObject, parseStrings, canManage, canReview, reviewersProblem, resolveCurrentMember,
  audienceIds, audienceLabel, completion, notifyAudience,
  termsCanonical, sha256Hex, submissionIntact, safeLink, submittedWhileClosed, endClosedSpell,
  todoForms, byDueThenNewest, formById, mySubmission, isOverdue, formatDay, formatWhen,
  outcomeUnknown, failureLine, uploadFailureLine, FORM_STATE_SQL,
  MAX_TITLE, MAX_DESCRIPTION, MAX_LABEL, MAX_HELP, MAX_BODY, MAX_SIGNATURE_TEXT, MAX_ANSWER, MAX_OPTIONS,
} from "../src/logic.js";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const x = (n) => "x".repeat(n);

describe("what a form's settings may hold", () => {
  it("takes each text up to its limit and refuses one character more", () => {
    const sign = { title: "T", requires_signature: 1 };
    expect(formDraft({ title: x(MAX_TITLE) }).value.title).toBe(x(MAX_TITLE));
    expect(formDraft({ title: x(MAX_TITLE + 1) })).toEqual({ error: "Keep the title to 120 characters." });
    expect(formDraft({ title: "T", description: x(MAX_DESCRIPTION) }).value.description).toBe(x(MAX_DESCRIPTION));
    expect(formDraft({ title: "T", description: x(MAX_DESCRIPTION + 1) })).toEqual({ error: "Keep the description to 2000 characters." });
    expect(formDraft({ ...sign, signature_text: x(MAX_SIGNATURE_TEXT) }).value.signature_text).toBe(x(MAX_SIGNATURE_TEXT));
    expect(formDraft({ ...sign, signature_text: x(MAX_SIGNATURE_TEXT + 1) })).toEqual({ error: "Keep the signature statement to 2000 characters." });
  });

  it("fills what is left out with nothing, for everyone", () => {
    const empty = { title: "T", description: "", audience_kind: "everyone", audience_group_id: null, audience_member_ids: "[]", requires_signature: 0, signature_text: "", due_date: null };
    expect(formDraft({ title: "T" })).toEqual({ value: empty });
    expect(formDraft()).toEqual({ error: "Give the form a title." });
  });

  it("keeps only the chosen audience: a group or members picked before it changed are dropped", () => {
    const picked = { title: "T", audience_group_id: " g1 ", audience_member_ids: ["m1"] };
    expect(formDraft({ ...picked, audience_kind: "everyone" }).value).toMatchObject({ audience_group_id: null, audience_member_ids: "[]" });
    expect(formDraft({ ...picked, audience_kind: "group" }).value).toMatchObject({ audience_kind: "group", audience_group_id: "g1", audience_member_ids: "[]" });
    expect(formDraft({ ...picked, audience_kind: "members" }).value).toMatchObject({ audience_kind: "members", audience_group_id: null, audience_member_ids: '["m1"]' });
    expect(formDraft({ title: "T", audience_kind: "group", audience_group_id: "  " }).error).toBe("Choose the group this form is for.");
  });

  it("needs a statement with words in it, and stores it trimmed", () => {
    expect(formDraft({ title: "T", requires_signature: 1 }).error).toBe("Write the statement the signature agrees to.");
    expect(formDraft({ title: "T", requires_signature: 1, signature_text: "   " }).error).toBe("Write the statement the signature agrees to.");
    expect(formDraft({ title: "T", requires_signature: 1, signature_text: " I agree. " }).value).toMatchObject({ requires_signature: 1, signature_text: "I agree." });
  });

  it("takes a due date only as a whole day", () => {
    expect(formDraft({ title: "T", due_date: " 2026-03-04 " }).value.due_date).toBe("2026-03-04");
    for (const due_date of ["2026-3-4", "2026-03-04T10:00", "on 2026-03-04", "2026-03", "March 4"]) {
      expect(formDraft({ title: "T", due_date }), due_date).toEqual({ error: "The due date is not a date." });
    }
  });
});

describe("what a question may hold", () => {
  const read = { type: "read", label: "Rules", body: "text" };
  it("takes each text up to its limit and refuses one character more", () => {
    expect(questionDraft({ type: "text", label: x(MAX_LABEL) }).value.label).toBe(x(MAX_LABEL));
    expect(questionDraft({ type: "text", label: x(MAX_LABEL + 1) })).toEqual({ error: "Keep the label to 200 characters." });
    expect(questionDraft({ type: "text", label: "L", help: x(MAX_HELP) }).value.help).toBe(x(MAX_HELP));
    expect(questionDraft({ type: "text", label: "L", help: x(MAX_HELP + 1) })).toEqual({ error: "Keep the help text to 500 characters." });
    expect(questionDraft({ ...read, body: x(MAX_BODY) }).value.body).toBe(x(MAX_BODY));
    expect(questionDraft({ ...read, body: x(MAX_BODY + 1) })).toEqual({ error: "Keep the document text to 8000 characters." });
  });
  it("offers between two options and twenty", () => {
    const options = (n) => Array.from({ length: n }, (_, i) => `o${i}`);
    expect(questionDraft({ type: "choice", label: "L", options: options(MAX_OPTIONS) }).value.options).toBe(JSON.stringify(options(20)));
    expect(questionDraft({ type: "choice", label: "L", options: options(MAX_OPTIONS + 1) })).toEqual({ error: "Keep it to 20 options." });
    expect(questionDraft({ type: "multi", label: "L", options: "a\nb" }).value.options).toBe('["a","b"]');
    expect(questionDraft({ type: "multi", label: "L" }).error).toBe("Give at least two options, one per line.");
  });
  it("stores its text trimmed, and nothing for what is left out", () => {
    expect(questionDraft({ type: "text", label: "L" })).toEqual({
      value: { type: "text", label: "L", help: "", required: 0, options: "[]", body: "", link_url: "", file_id: null, file_name: "" },
    });
    expect(questionDraft({ ...read, help: " h ", body: " b ", link_url: " https://x.org " }).value).toMatchObject({ help: "h", body: "b", link_url: "https://x.org" });
    expect(questionDraft({ type: "text" }).error).toBe("Give the question a label.");
  });
  it("needs something to read in a read step, a blank text not counting", () => {
    expect(questionDraft({ type: "read", label: "Rules", body: "  " }).error).toBe("A document step needs a document, text or a link to read.");
  });
  it("takes a link only when it starts with https", () => {
    expect(questionDraft({ type: "read", label: "Rules", link_url: "javascript:x//https://" }).error).toBe("A link must start with https://.");
  });
  it("saves a link only as one the signer will see", () => {
    const link = link_url => questionDraft({ type: "read", label: "Rules", link_url });
    expect(link("https://example.org/Smith's rules.pdf").value.link_url).toBe("https://example.org/Smith%27s%20rules.pdf");
    for (const bad of ["https://", "https://exa mple.org"]) expect(link(bad).error, bad).toBe("That link doesn’t work. Copy it again from the page you want people to read.");
    expect(questionDraft({ type: "read", label: "Rules", body: "Read me", link_url: "" }).value.link_url).toBe("");
  });
  it("names an uploaded document by up to 200 characters, or not at all", () => {
    expect(questionDraft({ type: "read", label: "Rules", file_id: UUID, file_name: x(MAX_LABEL + 5) }).value.file_name).toBe(x(MAX_LABEL));
    expect(questionDraft({ type: "read", label: "Rules", file_id: UUID }).value).toMatchObject({ file_id: UUID, file_name: "" });
  });
});

describe("what each kind of question takes as an answer", () => {
  const q = (type, over = {}) => ({ id: "q1", type, label: "Q", required: 0, options: '["a","b"]', position: 0, ...over });
  const NEEDED = { error: '"Q" needs an answer.' };

  it("leaves an optional question blank, and asks for a required one", () => {
    for (const type of ["text", "multiline", "choice", "multi", "yesno", "number", "date"]) {
      for (const raw of [undefined, null, ""]) {
        expect(cleanAnswer(q(type), raw), `${type} ${raw}`).toEqual({ value: null });
        expect(cleanAnswer(q(type, { required: 1 }), raw), `${type} ${raw}`).toEqual(NEEDED);
      }
    }
  });
  it("takes text up to 4000 characters, short or long", () => {
    for (const type of ["text", "multiline"]) {
      expect(cleanAnswer(q(type), x(MAX_ANSWER))).toEqual({ value: x(MAX_ANSWER) });
      expect(cleanAnswer(q(type), x(MAX_ANSWER + 1))).toEqual({ error: 'Keep "Q" to 4000 characters.' });
    }
  });
  it("takes yes and no, and nothing else", () => {
    expect(cleanAnswer(q("yesno"), "yes")).toEqual({ value: "yes" });
    expect(cleanAnswer(q("yesno"), "no")).toEqual({ value: "no" });
    expect(cleanAnswer(q("yesno", { required: 1 }), "maybe")).toEqual(NEEDED);
  });
  it("takes zero as a number, not as a blank", () => {
    expect(cleanAnswer(q("number", { required: 1 }), "0")).toEqual({ value: 0 });
    expect(cleanAnswer(q("number"), "-2.5")).toEqual({ value: -2.5 });
    expect(cleanAnswer(q("number"), "Infinity")).toEqual({ error: '"Q" needs a number.' });
  });
  it("takes a whole day for a date", () => {
    expect(cleanAnswer(q("date"), " 2026-03-04 ")).toEqual({ value: "2026-03-04" });
    for (const raw of ["x2026-03-04", "2026-03-04x", "2026-3-4"]) expect(cleanAnswer(q("date"), raw)).toEqual({ error: '"Q" needs a date.' });
  });
  it("records a read step as read only when it was ticked", () => {
    for (const raw of [true, "yes", 1]) expect(cleanAnswer(q("read", { required: 1 }), raw)).toEqual({ value: true });
    expect(cleanAnswer(q("read", { required: 1 }), undefined)).toEqual({ error: 'Confirm you have read "Q".' });
    expect(cleanAnswer(q("read"), undefined)).toEqual({ value: null });
  });
  it("reports the first problem in the order the member sees the questions", () => {
    const questions = [q("text", { id: "c", label: "Third", position: 9, required: 1 }), q("text", { id: "a", label: "First", position: 1, required: 1 }), q("text", { id: "b", label: "Second", position: 4, required: 1 })];
    expect(cleanAnswers(questions, null)).toEqual({ error: '"First" needs an answer.' });
    expect(cleanAnswers(questions, { a: "1" })).toEqual({ error: '"Second" needs an answer.' });
    expect(cleanAnswers(null, null)).toEqual({ value: { answers: {} } });
  });

  it("takes a typed name of up to 200 characters as a signature, with the tick", () => {
    const form = { requires_signature: 1 };
    expect(cleanSignature(form, { name: x(MAX_LABEL), agreed: true })).toEqual({ value: { signed_name: x(MAX_LABEL), agreed: true } });
    expect(cleanSignature(form, { name: x(MAX_LABEL + 1), agreed: true })).toEqual({ error: "Keep the signature to 200 characters." });
    expect(cleanSignature(form)).toEqual({ error: "Type your full name to sign." });
    expect(cleanSignature(form, { name: null, agreed: true })).toEqual({ error: "Type your full name to sign." });
  });

  it("shows each stored answer in words", () => {
    expect(answerText(q("yesno"), "no")).toBe("No");
    expect(answerText(q("yesno"), "other")).toBe("");
    expect(answerText(q("number"), 0)).toBe("0");
    expect(answerText(q("text"), "Hello")).toBe("Hello");
    expect(answerText(q("date"), "2026-03-04")).toBe("2026-03-04");
    expect(answerText(q("read"), false)).toBe("");
    expect(answerText(q("multi"), "not a list")).toBe("");
    expect(answerText(q("text"), undefined)).toBe("");
  });
});

describe("attached files", () => {
  it("is an answer only with a whole file id, whatever surrounds it", () => {
    expect(isFileId(`x${UUID}`)).toBe(false);
    expect(isFileId([UUID])).toBe(false);
    expect(attachedFile({ file_id: UUID })).toEqual({ file_id: UUID, name: "" });
    expect(attachedFile({ file_id: UUID, name: x(MAX_LABEL + 1) })).toEqual({ file_id: UUID, name: x(MAX_LABEL) });
  });
  it("lists only files that answer a file question, and none without answers", () => {
    const file = { file_id: UUID, name: "a" };
    expect(answerFileIds([{ id: "q", type: "text", position: 0 }], { q: file })).toEqual([]);
    expect(answerFileIds([{ id: "q", type: "file", position: 0 }], null)).toEqual([]);
  });
});

describe("stored lists and objects", () => {
  it("reads an empty, damaged or already parsed column", () => {
    for (const raw of ["", "{", "3", null]) expect(parseObject(raw)).toEqual({});
    expect(parseObject({ a: 1 })).toEqual({ a: 1 });
    for (const raw of ["", "[", null]) expect(parseStrings(raw)).toEqual([]);
    expect(parseStrings(["a", 2])).toEqual(["a"]);
  });
});

describe("who may do what", () => {
  it("gives a roster's build and review rights only to a known steward", () => {
    expect(canManage(true, { spaceKind: "roster" })).toBe(false);
    expect(canManage(true)).toBe(true);
    expect(canReview({ id: "m1" }, [{ id: "g1", memberIds: ["m1"] }], "g1", { spaceKind: "roster" })).toBe(false);
  });
  it("gives nobody review rights while groups or their members are unknown", () => {
    expect(canReview({ id: "m1" }, null, "g1")).toBe(false);
    expect(canReview({ id: "m1" }, [{ id: "g1" }], "g1")).toBe(false);
    expect(reviewersProblem(null, "g1")).toBe("missing");
    expect(reviewersProblem([{ id: "g1" }], "g1")).toBe("empty");
  });
  it("stands a guest in when the demo has no members", () => {
    expect(resolveCurrentMember(null, [], false)).toEqual({ id: "guest", name: "Guest", role: "adult" });
  });
});

describe("who a form is for", () => {
  const members = [{ id: "m1", name: "Alex" }, { id: "m2", name: "Jamie" }, { id: "m3", name: "Casey" }, { id: "m4", name: "Robin" }];
  const chosen = (...ids) => ({ id: "f1", audience_kind: "members", audience_member_ids: JSON.stringify(ids) });

  it("is nobody for an unknown kind, even with members named", () => {
    expect(audienceIds({ ...chosen("m1"), audience_kind: "adults" }, { members })).toEqual([]);
    expect(audienceIds(null, { members })).toEqual([]);
    expect(audienceIds({ audience_kind: "everyone" })).toEqual([]);
    expect(audienceIds({ audience_kind: "group", audience_group_id: "g1" }, { members })).toEqual([]);
    expect(audienceIds({ audience_kind: "group", audience_group_id: "g1" }, { members, groups: [{ id: "g1" }] })).toEqual([]);
  });
  it("names up to three members, then counts the rest", () => {
    expect(audienceLabel(chosen("m1"), { members })).toBe("Alex");
    expect(audienceLabel(chosen("m1", "m2", "m3"), { members })).toBe("Alex, Jamie, Casey");
    expect(audienceLabel(chosen("m1", "m2", "m3", "m4"), { members })).toBe("Alex, Jamie, Casey and 1 more");
  });
  it("says 'and others' only when this viewer cannot see someone", () => {
    expect(audienceLabel(chosen("m1", "m2"), { members, complete: false })).toBe("Alex, Jamie");
    // A member who left is not hidden from someone who sees the whole roster.
    expect(audienceLabel(chosen("m1", "left"), { members })).toBe("Alex");
  });
  it("is everyone with no form or members known", () => {
    expect(audienceLabel(null)).toBe("Everyone");
    expect(audienceLabel(chosen("m1"))).toBe("Chosen members (none left)");
    expect(audienceLabel({ audience_kind: "group", audience_group_id: "g1" })).toBe("A group that no longer exists");
  });
  it("tells everyone when a form has no audience recorded", () => {
    expect(notifyAudience(null, { members })).toBe("all");
    expect(notifyAudience({}, { members })).toBe("all");
  });
  it("hands each row of the completion list its copy, and says who sent one from outside the audience", () => {
    const form = chosen("m1", "m2");
    const inside = { id: "s1", form_id: "f1", member_id: "m1", status: "submitted" };
    const outside = { id: "s4", form_id: "f1", member_id: "m4", status: "submitted" };
    expect(completion(form, [inside, outside], { members })).toEqual({
      rows: [{ member_id: "m1", state: "submitted", submission: inside }, { member_id: "m2", state: "none", submission: null }],
      extra: [{ member_id: "m4", state: "submitted", submission: outside }],
      done: 1, total: 2, outstanding: ["m2"],
    });
    expect(completion(form, null, { members })).toMatchObject({ extra: [], done: 0, total: 2 });
  });
});

describe("what a signature is given against", () => {
  let base;
  beforeEach(() => { base = { id: "b", position: 0, type: "read", label: "L", required: 1 }; });

  it("holds every part of a question the member saw", () => {
    const full = { ...base, help: "h", options: '["o"]', body: "b", link_url: "https://x.org", file_id: UUID };
    expect(JSON.parse(termsCanonical([full], "S"))).toEqual({
      v: 1, signature: "S",
      questions: [{ id: "b", type: "read", label: "L", help: "h", required: 1, options: ["o"], body: "b", link_url: "https://x.org", file_id: UUID }],
    });
  });
  it("reads a missing part as empty, so a stored null and a blank agree", () => {
    expect(JSON.parse(termsCanonical([base], null))).toEqual({
      v: 1, signature: "",
      questions: [{ id: "b", type: "read", label: "L", help: "", required: 1, options: [], body: "", link_url: "", file_id: null }],
    });
    expect(JSON.parse(termsCanonical(null, "S"))).toEqual({ v: 1, signature: "S", questions: [] });
  });
  it("orders by position, then by id, whatever order the rows came in", () => {
    const rows = [{ ...base, id: "a", position: 2 }, { ...base, id: "d", position: 1 }, { ...base, id: "c", position: 1 }];
    const order = (list) => JSON.parse(termsCanonical(list, "")).questions.map(q => q.id);
    expect(order(rows)).toEqual(["c", "d", "a"]);
    expect(order([...rows].reverse())).toEqual(["c", "d", "a"]);
  });
  it("hashes like SHA-256 at every padding length and beyond ASCII", () => {
    for (const text of [...[55, 56, 63, 64, 65, 119, 120, 128].map(x), "Signé — 名前 🖊"]) {
      expect(sha256Hex(text), `${text.length}`).toBe(createHash("sha256").update(text).digest("hex"));
    }
  });
  it("is never intact without a recorded hash", () => {
    expect(submissionIntact([base], null)).toBe(false);
    expect(submissionIntact([base], { signed_text: "S" })).toBe(false);
  });
});

describe("a link a member can press", () => {
  it("is a whole https address and nothing around it", () => {
    for (const url of ["x https://example.org", "https://", "https://exa mple.org", "http://example.org", ["https://example.org"], null]) {
      expect(safeLink(url), String(url)).toBe("");
    }
  });
  it("has its spaces, quotes and brackets written as codes, so it still opens and stays inside its attribute", () => {
    expect(safeLink("https://example.org/Smith's rules.pdf")).toBe("https://example.org/Smith%27s%20rules.pdf");
    expect(safeLink('https://example.org/"onclick="x<b>')).toBe("https://example.org/%22onclick=%22x%3Cb%3E");
    expect(safeLink("https://example.org/a%20b?c=1&d=2")).toBe("https://example.org/a%20b?c=1&d=2");
  });
});

describe("copies that arrived while the form was closed", () => {
  const at = (submitted_at) => ({ submitted_at });
  const CLOSED = "2026-03-01T10:00:00.000Z", REOPENED = "2026-03-02T10:00:00.000Z";
  it("is on time at the very moment of the close or the reopen", () => {
    expect(submittedWhileClosed({ closed_at: CLOSED }, at(CLOSED))).toBe(false);
    const reopened = { closed_at: null, closed_windows: JSON.stringify([[CLOSED, REOPENED]]) };
    expect(submittedWhileClosed(reopened, at(CLOSED))).toBe(false);
    expect(submittedWhileClosed(reopened, at(REOPENED))).toBe(false);
  });
  it("says nothing without a form or a copy", () => {
    expect(submittedWhileClosed(null, at(CLOSED))).toBe(false);
    expect(submittedWhileClosed({ closed_at: CLOSED }, null)).toBe(false);
  });
  it("reads a zone written without a colon", () => {
    // 12:00 at +0200 is 10:00 UTC, half an hour before the copy.
    expect(submittedWhileClosed({ closed_at: "2026-03-01T12:00:00+0200" }, at("2026-03-01T10:30:00Z"))).toBe(true);
  });
  it("ends no spell for a form it does not have", () => {
    expect(endClosedSpell(null, REOPENED)).toBe("[]");
    expect(endClosedSpell({ closed_at: CLOSED, closed_windows: null }, REOPENED)).toBe(`[["${CLOSED}","${REOPENED}"]]`);
  });
});

describe("lists", () => {
  const f = (id, due_date, created_at) => ({ id, due_date, created_at, status: "open", audience_kind: "everyone" });
  it("puts dated forms first, soonest due first, then the newest", () => {
    const forms = [f("undated-old", null, "2026-01-01"), f("late", "2026-05-01", "2026-01-09"), f("undated-new", null, "2026-01-05"),
      f("soon-old", "2026-04-01", "2026-01-01"), f("soon-new", "2026-04-01", "2026-01-02")];
    const want = ["soon-new", "soon-old", "late", "undated-new", "undated-old"];
    expect([...forms].sort(byDueThenNewest).map(r => r.id)).toEqual(want);
    expect([...forms].reverse().sort(byDueThenNewest).map(r => r.id)).toEqual(want);
    expect(todoForms(forms, null, "m1", { members: [{ id: "m1" }] }).map(r => r.id)).toEqual(want);
    expect(todoForms(null, [], "m1", {})).toEqual([]);
  });
  it("another member's copy leaves a form on this member's list", () => {
    const subs = [{ form_id: "a", member_id: "m2", status: "submitted" }];
    expect(todoForms([f("a", null, "2026-01-01")], subs, "m1", { members: [{ id: "m1" }] }).map(r => r.id)).toEqual(["a"]);
  });
  it("finds one form, and one member's copy of it", () => {
    expect(formById([{ id: "a" }, { id: "b" }], "b")).toEqual({ id: "b" });
    expect(formById([{ id: "a" }], "z")).toBe(null);
    expect(formById(null, "a")).toBe(null);
    const subs = [{ id: "1", form_id: "a", member_id: "m2" }, { id: "2", form_id: "b", member_id: "m1" }, { id: "3", form_id: "a", member_id: "m1" }];
    expect(mySubmission(subs, "a", "m1").id).toBe("3");
    expect(mySubmission(null, "a", "m1")).toBe(null);
  });
  it("shows a day as that day, from a date or a time, and nothing for what is neither", () => {
    expect(formatDay("2026-03-04T23:30:00.000Z")).toBe("Mar 4, 2026");
    expect(formatDay("soon")).toBe("");
    expect(formatWhen("soon")).toBe("");
    expect(formatWhen("2026-03-04T12:00:00.000Z")).toMatch(/2026/);
    expect(isOverdue(null, "2026-01-02")).toBe(false);
  });
});

describe("failures", () => {
  const err = (status, code, message = "hub text") => Object.assign(new Error(message), { status, code });
  it("reads back after any duplicate answer, by its code or by its text", () => {
    expect(outcomeUnknown(err(409, "UNIQUE_CONSTRAINT"))).toBe(true);
    expect(outcomeUnknown(err(409, undefined, "UNIQUE constraint failed: app_forms__forms.id"))).toBe(true);
    expect(outcomeUnknown(err(409))).toBe(false);
    expect(outcomeUnknown(undefined)).toBe(true);
  });
  it("says what a missing or changed row means when nothing was read back", () => {
    const w = { action: "save the form", thing: "form" };
    expect(failureLine(err(404), w)).toBe("This form has been removed.");
    expect(failureLine(err(409), w)).toBe("This form was changed by someone else — check it first.");
    expect(failureLine(err(404), { ...w, found: null })).toBe("Couldn’t save the form — try again.");
    expect(failureLine(err(500, undefined, "UNIQUE constraint failed: x"), w)).toBe("That form already exists.");
    expect(failureLine(undefined, w)).toBe("Couldn’t save the form — try again.");
  });
  it("says when a kind of file is refused", () => {
    expect(uploadFailureLine(err(415))).toBe("That kind of file can’t be uploaded.");
    expect(uploadFailureLine(undefined)).toBe("Couldn’t attach that document — try again.");
    expect(uploadFailureLine(err(404))).toBe("This document has been removed.");
  });
});

it("re-reads a form's state and statement by its id before a submit", () => {
  expect(FORM_STATE_SQL).toBe("SELECT status, requires_signature, signature_text FROM app_forms__forms WHERE id = ?");
});
