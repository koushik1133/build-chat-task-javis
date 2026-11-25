import { describe, expect, it } from "vitest";
import {
  attemptsRemaining,
  coerceOutline,
  completionFunnel,
  computeProgress,
  dripAnchor,
  dripSchedule,
  dropOff,
  gradeQuestion,
  gradeQuiz,
  lessonUnlockAt,
  moveInOrder,
  newlyUnlocked,
  parseVideoUrl,
  seededShuffle,
  slugifyCourse,
  validateQuestion,
  type GradableQuestion,
} from "../pure";

const DAY = 86_400_000;

describe("drip unlocking", () => {
  const enrolled = new Date("2026-03-01T10:00:00Z");
  const lessons = [
    { id: "a", drip_days: 0 },
    { id: "b", drip_days: 3 },
    { id: "c", drip_days: 7, is_preview: true },
    { id: "d", drip_days: 14 },
  ];

  it("unlocks drip_days after the enrolment", () => {
    expect(lessonUnlockAt(lessons[1], enrolled).toISOString()).toBe("2026-03-04T10:00:00.000Z");
    const s = dripSchedule(lessons, enrolled, new Date(enrolled.getTime() + 3 * DAY));
    expect(s.map((x) => x.unlocked)).toEqual([true, true, true, false]);
  });

  it("preview lessons are always open; negative / junk drip days count as zero", () => {
    const s = dripSchedule([{ id: "x", drip_days: -5 }, { id: "y", drip_days: Number.NaN }], enrolled, enrolled);
    expect(s.every((x) => x.unlocked)).toBe(true);
  });

  it("uses the cohort start (midnight UTC) as the anchor, so nothing opens before the cohort begins", () => {
    const anchor = dripAnchor(enrolled, "2026-03-10");
    expect(anchor.toISOString()).toBe("2026-03-10T00:00:00.000Z");
    const before = dripSchedule([{ id: "a", drip_days: 0 }], anchor, new Date("2026-03-09T23:59:00Z"));
    expect(before[0].unlocked).toBe(false);
    const after = dripSchedule([{ id: "a", drip_days: 0 }], anchor, new Date("2026-03-10T00:00:00Z"));
    expect(after[0].unlocked).toBe(true);
  });

  it("newlyUnlocked reports only drip lessons crossing the window, never previews", () => {
    const since = new Date(enrolled.getTime() + 2 * DAY);
    const now = new Date(enrolled.getTime() + 8 * DAY);
    expect(newlyUnlocked(lessons, enrolled, since, now)).toEqual(["b"]);
    expect(newlyUnlocked(lessons, enrolled, now, new Date(enrolled.getTime() + 20 * DAY))).toEqual(["d"]);
  });
});

describe("progress", () => {
  it("computes pct, next lesson and done over course order", () => {
    expect(computeProgress(["a", "b", "c"], ["a"])).toEqual({ total: 3, completed: 1, pct: 33, done: false, next_lesson_id: "b" });
    expect(computeProgress(["a", "b"], ["b", "a", "zombie"])).toEqual({ total: 2, completed: 2, pct: 100, done: true, next_lesson_id: null });
    expect(computeProgress([], []).done).toBe(false);
  });
});

describe("quiz grading", () => {
  const qs: GradableQuestion[] = [
    { id: "q1", kind: "single", points: 2, options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["b"] },
    { id: "q2", kind: "multi", points: 3, options: [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }], correct: ["a", "c"] },
    { id: "q3", kind: "true_false", points: 1, options: [], correct: ["false"] },
    { id: "q4", kind: "short", points: 4, options: [], correct: ["Photosynthesis", "photo synthesis"] },
  ];

  it("full marks", () => {
    const g = gradeQuiz(qs, { q1: ["b"], q2: ["c", "a"], q3: false, q4: "  photosynthesis. " }, 70);
    expect(g).toMatchObject({ score_points: 10, max_points: 10, score_pct: 100, passed: true });
  });

  it("multi needs the exact set; partial sets earn nothing", () => {
    expect(gradeQuestion(qs[1], ["a"]).earned).toBe(0);
    expect(gradeQuestion(qs[1], ["a", "b", "c"]).earned).toBe(0);
  });

  it("single rejects several answers; missing answers score zero", () => {
    expect(gradeQuestion(qs[0], ["a", "b"]).correct).toBe(false);
    expect(gradeQuestion(qs[0], undefined).correct).toBe(false);
    expect(gradeQuestion(qs[3], "").correct).toBe(false);
  });

  it("pass mark is inclusive and floors the percentage", () => {
    // 2 + 3 + 1 = 6 of 10 → 60%
    const g = gradeQuiz(qs, { q1: "b", q2: ["a", "c"], q3: "false" }, 60);
    expect(g.score_pct).toBe(60);
    expect(g.passed).toBe(true);
    expect(gradeQuiz(qs, { q1: "b", q2: ["a", "c"], q3: "false" }, 61).passed).toBe(false);
  });

  it("an empty quiz never passes", () => {
    expect(gradeQuiz([], {}, 0).passed).toBe(false);
  });

  it("attempt limits", () => {
    expect(attemptsRemaining(2, 3)).toBe(1);
    expect(attemptsRemaining(5, 3)).toBe(0);
    expect(attemptsRemaining(5, null)).toBeNull();
  });

  it("validates authored questions", () => {
    expect(validateQuestion({ kind: "single", options: [{ id: "a", text: "A" }], correct: ["a"] })).toMatch(/two options/);
    expect(validateQuestion({ kind: "single", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["a", "b"] })).toMatch(/exactly one/);
    expect(validateQuestion({ kind: "multi", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["z"] })).toMatch(/one of the options/);
    expect(validateQuestion({ kind: "true_false", options: [], correct: ["maybe"] })).toMatch(/true or false/);
    expect(validateQuestion({ kind: "short", options: [], correct: [" "] })).toMatch(/accepted answer/);
    expect(validateQuestion({ kind: "true_false", options: [], correct: ["true"] })).toBeNull();
  });

  it("seeded shuffle is deterministic per seed and a permutation", () => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    const a = seededShuffle(items, "enrol-1:1");
    expect(seededShuffle(items, "enrol-1:1")).toEqual(a);
    expect([...a].sort((x, y) => x - y)).toEqual(items);
    expect(seededShuffle(items, "enrol-1:2")).not.toEqual(a);
  });
});

describe("video allowlist", () => {
  it("accepts YouTube, Vimeo, Loom and https mp4", () => {
    expect(parseVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toEqual({ provider: "youtube", src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" });
    expect(parseVideoUrl("https://youtu.be/dQw4w9WgXcQ?t=3")?.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(parseVideoUrl("https://vimeo.com/123456789")?.src).toBe("https://player.vimeo.com/video/123456789");
    expect(parseVideoUrl("https://www.loom.com/share/0123456789abcdef0123456789abcdef")?.src).toBe("https://www.loom.com/embed/0123456789abcdef0123456789abcdef");
    expect(parseVideoUrl("https://cdn.example.com/v/intro.mp4")?.provider).toBe("mp4");
  });
  it("rejects http, other hosts, credentials and script URLs", () => {
    expect(parseVideoUrl("http://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseVideoUrl("javascript:alert(1)")).toBeNull();
    expect(parseVideoUrl("https://evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseVideoUrl("https://user:pw@youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseVideoUrl("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseVideoUrl("https://www.youtube.com/watch?v=<script>")).toBeNull();
  });
});

describe("analytics + helpers", () => {
  it("funnel counts are monotonic", () => {
    const f = completionFunnel([
      { started: false, progress_pct: 0, completed: false },
      { started: true, progress_pct: 20, completed: false },
      { started: true, progress_pct: 60, completed: false },
      { started: true, progress_pct: 100, completed: true },
    ]);
    expect(f).toEqual({ enrolled: 4, started: 3, halfway: 2, completed: 1 });
  });
  it("drop-off finds the first incomplete lesson per learner", () => {
    const d = dropOff(["a", "b", "c"], [new Set(["a"]), new Set(["a"]), new Set<string>(), new Set(["a", "b", "c"])]);
    expect(d).toEqual([{ lesson_id: "b", learners: 2 }, { lesson_id: "a", learners: 1 }]);
  });
  it("moveInOrder swaps neighbours and stops at the edges", () => {
    expect(moveInOrder(["a", "b", "c"], "b", "up")).toEqual(["b", "a", "c"]);
    expect(moveInOrder(["a", "b", "c"], "c", "down")).toEqual(["a", "b", "c"]);
  });
  it("slugify + outline coercion", () => {
    expect(slugifyCourse("Café Barista 101!")).toBe("cafe-barista-101");
    expect(coerceOutline({ title: "X", sections: [{ title: "S", lessons: [{ title: "L", kind: "weird" }] }] })?.sections[0].lessons[0].kind).toBe("text");
    expect(coerceOutline({ title: "X", sections: [] })).toBeNull();
    expect(coerceOutline("nope")).toBeNull();
  });
});
