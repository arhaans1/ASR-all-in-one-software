# Courses

Courses live in each client account (**Courses** in the sidebar, module key `courses`). Students open them in the
student portal at `/learn/<account>` after signing in with an emailed link. Videos are links (unlisted YouTube, Vimeo,
Bunny, Loom, Google Drive or an .mp4); nothing is uploaded.

- **Content**: modules hold lessons. A module can unlock some days after the student enrols ("drip").
- **Access**: an enrolment comes from a payment for a product linked to the course, an automation's "Give course
  access" step, or the team adding a student by email. Revoking it closes the course.
- **Progress**: students mark lessons complete; the team sees each student's progress on the course's Students tab.

All portal reads and writes go through `app.student_*` functions (SECURITY DEFINER, callable only by `app_service`)
after the server checks the signed student session.

## Quizzes

Any lesson can have a quiz (lesson editor → **Quiz**):

- Up to 30 questions, each with 2–8 answers. Tick one right answer, or several for a "pick all that apply" question.
- **Pass mark** (default 70%).
- **Must pass to complete the lesson**: when on, the "Mark as complete" button is replaced by the quiz, and passing
  completes the lesson. Without it, passing also completes the lesson, but students can still mark it complete.

How it works:

- The quiz is stored on the lesson (`course_lessons.quiz`, checked by `quizSchema` in `@asr/core/course-quiz`).
- Students never receive the right answers: `app.student_quiz` (used by `app.student_lesson`) sends only the questions,
  answers, whether a question has several right answers, the pass mark, the number of tries and the best result.
- `app.student_submit_quiz` grades on the server. A question is right only when the chosen answers are exactly the right
  ones. It saves the attempt in `quiz_attempts` (score, passed, cleaned answers), marks the lesson complete on a pass,
  and returns the score and which questions were wrong (not the right answers). At most 20 tries per lesson a day.
- `app.student_set_progress` refuses to complete a lesson whose required quiz hasn't been passed.
- `quiz_attempts` is read by the team with the courses module (RLS) and written only by the grader; it is audited.
- The course page shows a **Quiz results** tab once a lesson has a quiz: each student's best score per quiz, the
  number of tries, whether they passed and when they last tried.

Changing a quiz later keeps past attempts and completions as they were.
