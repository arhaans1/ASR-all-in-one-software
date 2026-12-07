import { describe, expect, it } from "vitest";
import { quizQuestionSchema, writeQuizQuestions, type AiClient } from "../src";

// docs/COURSES.md "Quizzes": "Write questions with AI".
const calls: { system: string; prompt: string }[] = [];
let answer: unknown = {};
const fakeAi: AiClient = {
  provider: "anthropic",
  model: "test-model",
  async generate({ system, prompt, schema }) {
    calls.push({ system, prompt });
    return { data: schema.parse(answer), inputTokens: 200, outputTokens: 400 };
  },
};

describe("Write quiz questions with AI", () => {
  it("writes questions from the lesson, checks each one and drops what doesn't fit", async () => {
    answer = {
      questions: [
        { prompt: " What does SIP stand for? ", options: ["Systematic Investment Plan", "Simple Interest Payment", " ", "Stock Index Price"], correct: [0] },
        { prompt: "Pick all that are equity funds", options: ["Large cap", "Liquid", "Mid cap"], correct: [2, 0, 2] },
        // A blank answer before the right one: the index follows the answer.
        { prompt: "Which is a debt fund?", options: ["Small cap", "", "Gilt fund"], correct: [2] },
        // The right answer itself is blank: dropped.
        { prompt: "Broken", options: ["A", "B", " "], correct: [2] },
        { prompt: "No right answer", options: ["A", "B"], correct: [5] },
        { prompt: "", options: ["A", "B"], correct: [0] },
      ],
    };
    const r = await writeQuizQuestions(fakeAi, { title: "Mutual funds 101", notes: "A SIP is a Systematic Investment Plan…", existing: ["What is NAV?"] });
    expect(r.usage).toEqual({ inputTokens: 200, outputTokens: 400 });
    expect(r.questions.map((q) => [q.prompt, q.options, q.correct])).toEqual([
      ["What does SIP stand for?", ["Systematic Investment Plan", "Simple Interest Payment", "Stock Index Price"], [0]],
      ["Pick all that are equity funds", ["Large cap", "Liquid", "Mid cap"], [0, 2]],
      ["Which is a debt fund?", ["Small cap", "Gilt fund"], [1]],
    ]);
    for (const q of r.questions) expect(quizQuestionSchema.safeParse(q).success).toBe(true);
    expect(new Set(r.questions.map((q) => q.id)).size).toBe(3);
    const c = calls.at(-1)!;
    expect(c.system).toContain("5 multiple-choice questions");
    expect(c.prompt).toContain("Lesson: Mutual funds 101");
    expect(c.prompt).toContain("A SIP is a Systematic Investment Plan");
    expect(c.prompt).toContain("don't repeat these):\n- What is NAV?");
  });

  it("needs a title or notes, and says so when nothing fits", async () => {
    await expect(writeQuizQuestions(fakeAi, { title: " ", notes: "" })).rejects.toThrow("Give the lesson a title or notes first.");
    answer = { questions: [{ prompt: "Only one answer", options: ["A"], correct: [0] }] };
    await expect(writeQuizQuestions(fakeAi, { title: "Lesson", notes: "", count: 3 })).rejects.toThrow("The AI's questions didn't fit the quiz.");
    expect(calls.at(-1)!.system).toContain("3 multiple-choice questions");
  });
});
