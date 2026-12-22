# Written and coding questions

How the marking works and the JSON format used by "Copy or paste as JSON" in the
admin page (Edit course > chapter > Add Written Question). Marking runs in the
student's browser: `frontend/grader.js` (rules), `code-runner*.js` (runs Python).

Do one course at a time. For each course, first fill in "Marking words" (same
meaning / must not be mixed up), then write questions, then test each question
with weak and wrong answers in "Try it as a student", not only the model answer.

```json
[
  {
    "prompt": "Shared text (Markdown, $LaTeX$, images)",
    "difficulty": "easy | medium | hard",
    "parts": [
      {
        "kind": "text",
        "prompt": "Explain ...",
        "ordered": false,
        "ideas": [
          { "label": "Shown to the student", "points": 2,
            "accept": "phrase for full marks\nanother phrase", "partial": "phrase for half marks" }
        ],
        "flaws": [{ "message": "What is wrong", "match": "phrase", "penalty": 0 }],
        "modelAnswer": "..."
      },
      {
        "kind": "code",
        "language": "python | java | cpp | c | javascript | matlab | sql | pseudocode",
        "prompt": "Write ...", "starter": "", "solution": "...",
        "tests": [
          { "name": "", "call": "f(2)", "expected": "4", "points": 1, "maxSteps": 0 },
          { "name": "", "stdin": "2\n3", "expected": "5", "points": 1 }
        ],
        "checkpoints": [{ "label": "Uses a loop", "rules": "uses while\nuses for", "hint": "", "points": 1 }],
        "flaws": [{ "message": "...", "match": "calls sorted", "penalty": 0 }]
      }
    ]
  }
]
```

**Phrases** (one per line, any line is enough): `water moves low high` words in
this order with up to 6 other meaningful words between them; `a|b` either;
`carbon_dioxide` side by side; `diffus*` prefix; `a ... b` any distance;
`a & b` both in any order; `"adsorption"` exact spelling; `#12.5~0.1` number.
Word endings, one-letter typos and "does not" are handled automatically.

**Code rules** (one per line, any line is enough, `&&` joins): `uses while`
(for, loop, nested loop, recursion, if, dict, set, list, slice, comprehension,
class, try, or any name), `calls name`, `defines name`, `order: while mid return`,
`regex: ...`, and `not` in front of any of them.

**Limits.** Only Python is run. Other languages are marked on method checks
alone, and their tests are not counted. `maxSteps` stops a method that is too
slow (count of Python lines executed). Expected results for calls are Python
values; for programs they are the printed text.

The answer key travels to the browser with the question, as it already does for
MCQs, so a determined student could read it. Do not use this for graded exams.
