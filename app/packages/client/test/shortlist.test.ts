import { strict as assert } from "node:assert";
import test from "node:test";
import { draftFields, parseShortlist } from "../src/lib/shortlist.ts";

const role = {
  title: "UX Researcher", employer: "Juniper Lab", jobUrl: "https://catalog.invalid/jobs/job-11",
  workMode: "HYBRID", location: "Montréal", postedPay: "CAD 86,129 – 103,004",
  interviewTime: "60 minutes listed · 2 rounds unknown",
  question: "Can the unpaid task be time-boxed or replaced with a portfolio review?",
};
const file = (roles: unknown[], version = 1) => JSON.stringify({ format: "jobber.shortlist", version, roles });

test("an editable draft omits pay, status, notes and any claim of having applied", () => {
  const first = parseShortlist(file([role]))[0];
  assert.deepEqual(draftFields(first), {
    title: role.title, employer: role.employer, jobUrl: role.jobUrl,
    remote: false, location: "Hybrid · Montréal", foundVia: "other",
  });
  assert.equal(draftFields({ ...first, workMode: "REMOTE" }).remote, true);
});

test("keep pin order and accept bounded local development links", () => {
  const local = { ...role, jobUrl: "http://localhost:3047/jobs/1-2", location: "" };
  const roles = parseShortlist(file([local, role]));
  assert.deepEqual(roles, [local, role]);
  assert.equal(draftFields(roles[0]).location, "Hybrid");
});

test("malformed files never become partial selections", () => {
  const invalid = ["", " ".repeat(32768) + file([role]), "null", "[]", file([]), file([role], 2),
    file([role, role]), file(Array(4).fill(role)), file([role, false]), file([{ ...role, status: "applied" }]),
    file([{ ...role, title: "  " }]), file([{ ...role, interviewTime: null }]), file([{ ...role, workMode: "unknown" }])];
  for (const data of invalid) assert.throws(() => parseShortlist(data));
});

test("only direct public job links are valid", () => {
  for (const jobUrl of ["/jobs", "https://catalog.invalid/", "file:///jobs/1",
    role.jobUrl + "#top", role.jobUrl + "?ref=1", role.jobUrl + "/apply",
    "https://catalog.invalid/a/../jobs/1", "https://catalog.invalid/jobs/a%2Fb"]) {
    assert.throws(() => parseShortlist(file([{ ...role, jobUrl }])));
  }
});
