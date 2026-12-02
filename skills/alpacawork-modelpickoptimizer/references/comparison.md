# The comparison, as files the user can open

Opening it is optional for the user. Write it in the user's language, in the task folder. Start with Markdown; make it one HTML page only when the user finds Markdown hard to compare in.

**Overview** (`comparison.md`): the overview, task, criteria and reference tables of the report (the Report section of run.md).

**One sheet per case** (`case-<n>.md`), in this order:

1. A table of what was tried (one line), baseline, candidate and evaluator settings listed without saying which of A and B is which, and the verdict; then the instruction, verbatim.
2. A and B side by side, in one table: the result as the user would meet it. Do not say which is which.
   - A screen: the same scene, size and data from both, as images made from the clones; say when two images are identical to the byte.
   - A document: the text of both, or its differences when long.
   - Code: the behavior in each situation, then the diffs as links.
   - A review: one row per finding, with whether each side raised it and how heavily.
3. Each AI's own reply, as links or collapsed text.
4. What the judge found, and why it gave its verdict.
5. Space for the user's impression: which is better, and why.
6. At the end, collapsed (`<details>`): which is A, models and efforts, tokens and time. The user opens it after writing.

The tokens of an original Run include what a replay does not do (placing members, the pull request). Put that beside the figure.
